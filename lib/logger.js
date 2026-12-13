'use strict';

const fs = require('fs');
const path = require('path');

const MAX_BYTES = 1024 * 1024;

function scrub(text) {
  let s = String(text == null ? '' : text);
  // 🔒 Log injection: fora sequências ANSI e qualquer controle (incl. \r/\n,
  // que forjariam linhas falsas no zypa.log e no console).
  s = s.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '');
  s = s.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '');
  s = s.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ');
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
  // Unidade com barra invertida OU normal (C:\\Users\\x e C:/Users/x).
  s = s.replace(/(?<![A-Za-z])[A-Za-z]:[\\/][^\s"'<>]*/g, '[caminho]');
  // UNC nas duas grafias (\\servidor\\share e //servidor/share).
  s = s.replace(/(?<![\w:])[\\/]{2}[^\s"'<>]+/g, '[caminho]');
  // Segredos nomeados (Authorization: Bearer x, api_key=x, password: x,
  // cookie=...) e e-mails não vão para o log mesmo curtos.
  s = s.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 [redacted]');
  s = s.replace(/\b(authorization|proxy-authorization|cookie|set-cookie|x-api-key|api[_-]?key|access[_-]?token|refresh[_-]?token|password|passwd|secret|token)\b(\s*[:=]\s*)([^\s"',;]+)/gi, '$1$2[redacted]');
  s = s.replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '[email]');
  // Caminhos Unix/macOS de usuário e %VAR% do Windows.
  s = s.replace(/(?<![\w])\/(?:home|Users|root|private|var\/folders)\/[^\s"'<>]*/g, '[caminho]');
  s = s.replace(/%[A-Za-z_][A-Za-z0-9_]*%[^\s"'<>]*/g, '[caminho]');
  // Chave de licença (ZYPA-XXXXX-...) e token de licença (corpo.assinatura
  // base64url) nunca vão para o log, mesmo soltos numa mensagem.
  s = s.replace(/\bZYPA(?:-[A-Za-z0-9]{5}){4}\b/gi, '[chave-licenca]');
  s = s.replace(/\b[A-Za-z0-9_-]{24,}\.[A-Za-z0-9_-]{24,}\b/g, '[redacted]');
  // JWT (três segmentos base64url) mesmo abaixo do teto de token longo.
  s = s.replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[redacted]');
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
  // 🔒 Pasta de log como symlink/junction plantada não redireciona a escrita
  // (core-12): nesse caso o logger só vai para o console, sem arquivo.
  let file = null;
  try {
    let lst = null;
    try { lst = fs.lstatSync(logDir); } catch {}
    if (lst && lst.isSymbolicLink()) throw new Error('log dir é link');
    fs.mkdirSync(logDir, { recursive: true });
    if (fs.lstatSync(logDir).isSymbolicLink()) throw new Error('log dir é link');
    file = path.join(logDir, 'zypa.log');
    // zypa.log plantado como link não recebe escrita (remove o link)
    try { if (fs.lstatSync(file).isSymbolicLink()) fs.rmSync(file, { force: true }); } catch {}
  } catch { file = null; }
  function write(level, args) {
    const line = `${new Date().toISOString()} [${level}] ` + args.map(scrub).join(' ') + '\n';
    if (file) {
      try {
        rotate(file);
        fs.appendFileSync(file, line, 'utf8');
      } catch {}
    }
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
