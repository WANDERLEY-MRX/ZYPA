'use strict';

const fs = require('fs');
const path = require('path');

const MAX_BYTES = 1024 * 1024;

function scrub(text) {
  let s = String(text == null ? '' : text);
  // Remove querystrings/tokens de URLs antes de gravar.
  s = s.replace(/https?:\/\/[^\s"'<>]+/g, (m) => {
    try {
      const u = new URL(m);
      return u.origin;
    } catch {
      return '[url]';
    }
  });
  // Tokens longos (PAT, bearer etc.) não vão para o log.
  // Caminhos locais (com nome de usuário) não vão para o log.
  s = s.replace(/[A-Za-z]:\\[^\s"'<>]+/g, '[caminho]');
  s = s.replace(/\\\\[^\s"'<>]+/g, '[caminho]');
  s = s.replace(/\b[A-Za-z0-9_\-]{40,}\b/g, '[redacted]');
  if (s.length > 2000) s = s.slice(0, 2000) + '…';
  return s;
}

function rotate(file) {
  try {
    if (!fs.existsSync(file)) return;
    if (fs.statSync(file).size < MAX_BYTES) return;
    const old = file + '.1';
    try { fs.rmSync(old, { force: true }); } catch {}
    fs.renameSync(file, old);
  } catch {}
}

function createLogger(dir) {
  const logDir = dir || path.join(process.cwd(), 'logs');
  try { fs.mkdirSync(logDir, { recursive: true }); } catch {}
  const file = path.join(logDir, 'zypa.log');
  function write(level, args) {
    const line = `${new Date().toISOString()} [${level}] ` + args.map(scrub).join(' ') + '\n';
    try {
      rotate(file);
      fs.appendFileSync(file, line, 'utf8');
    } catch {}
    if (level === 'ERROR') console.error(line.trim());
    else if (level === 'WARN') console.warn(line.trim());
  }
  return {
    dir: logDir,
    file,
    info: (...a) => write('INFO', a),
    warn: (...a) => write('WARN', a),
    error: (...a) => write('ERROR', a)
  };
}

module.exports = { createLogger, scrub };
