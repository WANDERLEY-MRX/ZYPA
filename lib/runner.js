'use strict';

const { spawn, execFile } = require('child_process');
const os = require('os');
const path = require('path');
const { AppError } = require('./errors');

// Filhos vivos rastreados para matar todos no fechamento do app.
const liveChildren = new Set();
function track(child) {
  liveChildren.add(child);
  child.on('close', () => liveChildren.delete(child));
  child.on('error', () => liveChildren.delete(child));
  return child;
}
function killAllChildren() {
  for (const child of [...liveChildren]) killTree(child);
}

// 🔒 SEGURANÇA: ambiente enxuto para processos filhos — sem proxy herdado,
// sem variáveis do yt-dlp, sem segredos do processo pai. ComSpec fora
// (shell:false não precisa dele; herdado plantável não entra).
const ENV_ALLOW = [
  'SystemRoot', 'windir', 'TEMP', 'TMP', 'PATH', 'USERPROFILE', 'APPDATA',
  'LOCALAPPDATA', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE',
  'HOME', 'LANG', 'LC_ALL'
];

/**
 * PATH do filho no Windows reduzido às pastas do sistema (sc-14): yt-dlp/
 * ffmpeg não resolvem executável/DLL auxiliar de pasta plantável do PATH
 * herdado. Fora do Windows mantém o PATH (dev/testes).
 */
function sanitizeChildPath(env, platform = process.platform) {
  if (platform !== 'win32') return env.PATH;
  const root = validSystemRoot(env) || 'C:\\Windows';
  return [
    path.win32.join(root, 'System32'),
    root,
    path.win32.join(root, 'System32', 'Wbem')
  ].join(';');
}

function childEnv(extra) {
  const env = {};
  for (const k of ENV_ALLOW) {
    if (process.env[k] !== undefined) env[k] = process.env[k];
  }
  const cleanPath = sanitizeChildPath(env);
  if (cleanPath !== undefined) env.PATH = cleanPath;
  return { ...env, ...(extra || {}) };
}

/**
 * SystemRoot só é aceito no formato <unidade>:\<pasta> local (core-15):
 * UNC, caminho relativo ou com subpastas estranhas cai para C:\Windows.
 * Variável de ambiente plantada não aponta taskkill/tar para pasta do
 * atacante.
 */
function validSystemRoot(env) {
  const raw = String((env && (env.SystemRoot || env.windir)) || '').trim();
  if (/^[A-Za-z]:\\[^\\/:*?"<>|]+$/.test(raw)) return raw;
  return '';
}

function resolveSystemExe(name, env = process.env) {
  // 🔒 SEGURANÇA: caminho absoluto do System32 — nunca resolver taskkill/tar
  // pelo cwd/PATH (exe plantado na pasta de lançamento). Nome sem separador.
  const base = String(name || '');
  if (!/^[A-Za-z0-9._-]+$/.test(base)) {
    throw new AppError('INVALID_EXE', 'Componente do sistema inválido.');
  }
  const root = validSystemRoot(env) || 'C:\\Windows';
  return path.win32.join(root, 'System32', base);
}

function systemExe(name) {
  return resolveSystemExe(name, process.env);
}

// killTree em andamento por filho/PID: chamadas repetidas (overflow por
// chunk, killAllChildren + timeout) compartilham a MESMA operação em vez
// de disparar um taskkill por chunk (core-09).
const killInFlight = new Map();

function killTree(childOrPid) {
  const child = childOrPid && typeof childOrPid === 'object' ? childOrPid : null;
  const pid = child ? child.pid : childOrPid;
  if (!pid) return Promise.resolve(false);
  if (child && (child.exitCode !== null || child.signalCode !== null)) {
    return Promise.resolve(false); // já saiu; não matar PID reciclado
  }
  // NOTA (core-15): PID cru (número) não permite distinguir processo nosso
  // de PID reciclado — quem chama deve passar o objeto ChildProcess, como
  // main.js já faz. Número continua aceito por compatibilidade.
  const key = child || pid;
  if (killInFlight.has(key)) return killInFlight.get(key);
  let promise;
  if (process.platform === 'win32') {
    promise = new Promise((resolve) => {
      execFile(systemExe('taskkill.exe'), ['/pid', String(pid), '/T', '/F'],
        { windowsHide: true, timeout: 5000 }, (err) => resolve(!err));
    });
  } else {
    promise = new Promise((resolve) => {
      try { process.kill(pid, 'SIGKILL'); resolve(true); } catch { resolve(false); }
    });
  }
  killInFlight.set(key, promise);
  promise.then(() => { if (killInFlight.get(key) === promise) killInFlight.delete(key); });
  return promise;
}

/**
 * Truncador de linhas em streaming (core-09): cada linha entregue tem no
 * máximo maxLineChars; o excedente da linha é descartado até o próximo \n.
 * Linha gigante de stderr não entra inteira na memória/log. O \n é mantido.
 */
function createLineTruncator(maxLineChars = 4096) {
  let lineLen = 0;
  return function push(chunk) {
    const s = String(chunk == null ? '' : chunk);
    let out = '';
    let start = 0;
    for (let i = 0; i < s.length; i++) {
      if (s[i] === '\n') {
        const room = Math.max(0, maxLineChars - lineLen);
        out += s.slice(start, Math.min(i, start + room)) + '\n';
        lineLen = 0;
        start = i + 1;
      }
    }
    if (start < s.length) {
      const room = Math.max(0, maxLineChars - lineLen);
      const piece = s.slice(start, start + room);
      out += piece;
      lineLen += piece.length;
    }
    return out;
  };
}

/**
 * Executa um processo e captura stdout/stderr com limite de memória e tempo.
 * Sem shell; argumentos vão como array (sem injeção de comando).
 * cwd neutro por padrão (nunca a pasta de lançamento).
 * stdout NÃO é truncado por linha (JSON de análise é uma linha só);
 * stderr é truncado por linha (4096) e o overflow mata uma única vez.
 */
function runCapture(exe, args, { timeoutMs = 60000, maxBytes = 8 * 1024 * 1024, env, cwd } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = track(spawn(exe, args, {
        windowsHide: true,
        shell: false,
        cwd: cwd || os.tmpdir(),
        env: childEnv(env),
        stdio: ['ignore', 'pipe', 'pipe']
      }));
    } catch (e) {
      return reject(new AppError('PROCESS_START', 'Não foi possível iniciar o componente necessário.'));
    }
    let out = '';
    let err = '';
    let outBytes = 0;
    let errBytes = 0;
    let settled = false;
    let timedOut = false;
    let overflowed = false;
    const truncateErrLine = createLineTruncator(4096);
    const overflow = () => {
      if (overflowed) return; // um kill só, não um por chunk (core-09)
      overflowed = true;
      killTree(child);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
    }, Math.max(1000, timeoutMs));

    const finish = (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, signal, out, err, timedOut });
    };

    child.stdout.on('data', (d) => {
      outBytes += d.length;
      if (outBytes > maxBytes) { overflow(); return; }
      out += d.toString('utf8');
    });
    child.stderr.on('data', (d) => {
      errBytes += d.length;
      if (errBytes > maxBytes) { overflow(); return; }
      err += truncateErrLine(d.toString('utf8'));
    });
    child.on('error', (e) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new AppError('PROCESS_START', 'Não foi possível iniciar o componente necessário.'));
    });
    child.on('close', (code, signal) => finish(code, signal));
  });
}

function spawnManaged(exe, args, { onStdout, onStderr, env, cwd } = {}) {
  const child = track(spawn(exe, args, {
    windowsHide: true,
    shell: false,
    cwd: cwd || os.tmpdir(),
    env: childEnv(env),
    stdio: ['ignore', 'pipe', 'pipe']
  }));
  if (onStdout) child.stdout.on('data', (d) => { try { onStdout(d.toString('utf8')); } catch {} });
  if (onStderr) {
    const truncateErrLine = createLineTruncator(4096);
    child.stderr.on('data', (d) => {
      const text = truncateErrLine(d.toString('utf8'));
      if (text) { try { onStderr(text); } catch {} }
    });
  }
  return child;
}

module.exports = {
  killTree,
  killAllChildren,
  runCapture,
  spawnManaged,
  systemExe,
  resolveSystemExe,
  validSystemRoot,
  sanitizeChildPath,
  createLineTruncator,
  childEnv
};
