'use strict';

const { spawn, execFile } = require('child_process');
const { AppError } = require('./errors');

function killTree(pid) {
  if (!pid) return Promise.resolve(false);
  if (process.platform === 'win32') {
    return new Promise((resolve) => {
      execFile('taskkill.exe', ['/pid', String(pid), '/T', '/F'], { windowsHide: true }, () => resolve(true));
    });
  }
  return new Promise((resolve) => {
    try { process.kill(pid, 'SIGKILL'); } catch {}
    resolve(true);
  });
}

/**
 * Executa um processo e captura stdout/stderr com limite de memória e tempo.
 * Sem shell: true; argumentos vão como array (sem injeção de comando).
 */
function runCapture(exe, args, { timeoutMs = 60000, maxBytes = 8 * 1024 * 1024, env, cwd } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(exe, args, {
        windowsHide: true,
        shell: false,
        cwd,
        env: env || process.env,
        stdio: ['ignore', 'pipe', 'pipe']
      });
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
      killTree(child.pid);
    }, Math.max(1000, timeoutMs));

    const finish = (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, signal, out, err, timedOut });
    };

    child.stdout.on('data', (d) => {
      outBytes += d.length;
      if (outBytes <= maxBytes) out += d.toString('utf8');
    });
    child.stderr.on('data', (d) => {
      errBytes += d.length;
      if (errBytes <= maxBytes) err += d.toString('utf8');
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
  const child = spawn(exe, args, {
    windowsHide: true,
    shell: false,
    cwd,
    env: env || process.env,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  if (onStdout) child.stdout.on('data', (d) => { try { onStdout(d.toString('utf8')); } catch {} });
  if (onStderr) child.stderr.on('data', (d) => { try { onStderr(d.toString('utf8')); } catch {} });
  return child;
}

module.exports = { killTree, runCapture, spawnManaged };
