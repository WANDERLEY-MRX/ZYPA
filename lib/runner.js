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
// sem variáveis do yt-dlp, sem segredos do processo pai.
const ENV_ALLOW = [
  'SystemRoot', 'windir', 'TEMP', 'TMP', 'PATH', 'USERPROFILE', 'APPDATA',
  'LOCALAPPDATA', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'ComSpec',
  'HOME', 'LANG', 'LC_ALL'
];
function childEnv(extra) {
  const env = {};
  for (const k of ENV_ALLOW) {
    if (process.env[k] !== undefined) env[k] = process.env[k];
  }
  return { ...env, ...(extra || {}) };
}

function systemExe(name) {
  // 🔒 SEGURANÇA: caminho absoluto do System32 — nunca resolver taskkill/tar
  // pelo cwd/PATH (exe plantado na pasta de lançamento).
  const root = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
  return path.join(root, 'System32', name);
}

function killTree(childOrPid) {
  const child = childOrPid && typeof childOrPid === 'object' ? childOrPid : null;
  const pid = child ? child.pid : childOrPid;
  if (!pid) return Promise.resolve(false);
  if (child && (child.exitCode !== null || child.signalCode !== null)) {
    return Promise.resolve(false); // já saiu; não matar PID reciclado
  }
  if (process.platform === 'win32') {
    return new Promise((resolve) => {
      execFile(systemExe('taskkill.exe'), ['/pid', String(pid), '/T', '/F'],
        { windowsHide: true, timeout: 5000 }, (err) => resolve(!err));
    });
  }
  return new Promise((resolve) => {
    try { process.kill(pid, 'SIGKILL'); resolve(true); } catch { resolve(false); }
  });
}

/**
 * Executa um processo e captura stdout/stderr com limite de memória e tempo.
 * Sem shell; argumentos vão como array (sem injeção de comando).
 * cwd neutro por padrão (nunca a pasta de lançamento).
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
      if (outBytes > maxBytes) { killTree(child); return; }
      out += d.toString('utf8');
    });
    child.stderr.on('data', (d) => {
      errBytes += d.length;
      if (errBytes > maxBytes) { killTree(child); return; }
      err += d.toString('utf8');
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
  if (onStderr) child.stderr.on('data', (d) => { try { onStderr(d.toString('utf8')); } catch {} });
  return child;
}

module.exports = { killTree, killAllChildren, runCapture, spawnManaged, systemExe, childEnv };
