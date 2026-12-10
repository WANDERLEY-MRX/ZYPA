'use strict';

const path = require('path');
const { AppError } = require('./errors');

const YOUTUBE_BASES = [
  'youtube.com',
  'youtu.be',
  'music.youtube.com',
  'm.youtube.com',
  'youtube-nocookie.com'
];

const RESERVED_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g;
const INVALID_FILENAME_CHARS = /[<>:"/\\|?*%]/g;

function normalizeHost(host) {
  return String(host || '').toLowerCase().replace(/\.+$/, '');
}

function isYouTubeHost(host) {
  const h = normalizeHost(host);
  return YOUTUBE_BASES.some((base) => h === base || h.endsWith('.' + base));
}

/**
 * Só aceita links HTTPS do YouTube. Bloqueia credenciais na URL, portas
 * não padrão e hosts parecidos (ex.: youtube.com.evil.com).
 * @returns {string} URL normalizada
 */
function assertYouTubeUrl(raw) {
  const input = String(raw == null ? '' : raw).trim();
  if (!input || input.length > 2048) {
    throw new AppError('INVALID_URL', 'Cole um link válido do YouTube (https://…).');
  }
  let u;
  try {
    u = new URL(input);
  } catch {
    throw new AppError('INVALID_URL', 'Cole um link válido do YouTube (https://…).');
  }
  if (u.protocol !== 'https:') {
    throw new AppError('INVALID_URL', 'O link precisa começar com https://.');
  }
  if (u.username || u.password) {
    throw new AppError('INVALID_URL', 'O link contém credenciais e foi recusado.');
  }
  if (u.port && u.port !== '443') {
    throw new AppError('INVALID_URL', 'O link usa uma porta não permitida.');
  }
  if (!isYouTubeHost(u.hostname)) {
    throw new AppError('NOT_YOUTUBE', 'Este app baixa apenas links do YouTube.');
  }
  // 🔒 PRIVACIDADE: só parâmetros funcionais; si=/feature=/utm_* (rastreio de
  // quem compartilhou) não vão para o YouTube nem para a tela.
  const keep = new URLSearchParams();
  for (const k of ['v', 't', 'list', 'index', 'start']) {
    if (u.searchParams.has(k)) keep.set(k, u.searchParams.get(k));
  }
  u.search = keep.toString() ? '?' + keep.toString() : '';
  u.hash = '';
  return u.toString();
}

/**
 * Sanitiza um nome de arquivo para Windows, preservando acentos.
 * Remove %, caracteres reservados, controles, pontos/espaços finais,
 * limita o tamanho e neutraliza nomes reservados (CON, NUL, COM1...).
 */
function sanitizeFilename(name, fallback = 'zypa-video', maxLen = 120) {
  let s = String(name == null ? '' : name).normalize('NFC');
  s = s.replace(CONTROL_CHARS, '');
  s = s.replace(INVALID_FILENAME_CHARS, '');
  s = s.replace(/\s+/g, ' ').trim();
  s = s.replace(/^[. ]+/, '').replace(/[. ]+$/g, '');
  if (s.length > maxLen) {
    s = s.slice(0, maxLen).replace(/[. ]+$/g, '').trim();
  }
  if (!s) s = fallback;
  if (RESERVED_NAMES.test(s)) s = '_' + s;
  return s;
}

/** Garante que `child` está dentro de `parent` (case-insensitive no Windows). */
function isPathInside(parent, child) {
  if (typeof parent !== 'string' || typeof child !== 'string') return false;
  const p = path.resolve(parent);
  const c = path.resolve(child);
  const rel = path.relative(p, c);
  if (!rel || rel === '') return true;
  if (path.isAbsolute(rel)) return false;
  return !rel.startsWith('..' + path.sep) && rel !== '..';
}

function assertInside(parent, child, code = 'INVALID_PATH') {
  if (!isPathInside(parent, child)) {
    throw new AppError(code, 'Caminho de arquivo inválido.');
  }
  return path.resolve(child);
}

/** Valida uma pasta de destino escolhida pelo usuário. */
function normalizeOutputDir(raw, fsImpl) {
  const fs = fsImpl || require('fs');
  const s = String(raw == null ? '' : raw).trim();
  if (!s || s.length > 1024 || !path.isAbsolute(s)) {
    throw new AppError('INVALID_FOLDER', 'Escolha uma pasta de destino válida.');
  }
  // 🔒 SEGURANÇA: UNC/dispositivo (\\servidor\share, \\?\, \\.\) recusado —
  // settings plantado não pode disparar conexão SMB/NTLM ao abrir o app.
  if (/^\\\\/.test(s) || s.includes(':') && !/^[A-Za-z]:[\\/]/.test(s)) {
    throw new AppError('INVALID_FOLDER', 'Pastas de rede (UNC) não são aceitas. Escolha uma pasta local.');
  }
  let st;
  try { st = fs.statSync(s); } catch { throw new AppError('INVALID_FOLDER', 'A pasta escolhida não existe.'); }
  if (!st.isDirectory()) throw new AppError('INVALID_FOLDER', 'O destino escolhido não é uma pasta.');
  try { fs.accessSync(s, fs.constants.W_OK); } catch {
    throw new AppError('FOLDER_NOT_WRITABLE', 'Sem permissão de escrita na pasta. Escolha outra pasta.');
  }
  return path.resolve(s);
}

function asString(value, maxLen = 2048) {
  if (typeof value !== 'string') return '';
  return value.length > maxLen ? value.slice(0, maxLen) : value;
}

function asBoolean(value) {
  return value === true;
}

module.exports = {
  YOUTUBE_BASES,
  normalizeHost,
  isYouTubeHost,
  assertYouTubeUrl,
  sanitizeFilename,
  isPathInside,
  assertInside,
  normalizeOutputDir,
  asString,
  asBoolean
};
