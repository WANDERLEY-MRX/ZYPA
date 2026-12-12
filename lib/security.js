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
  // Só link de UM vídeo: playlist/canal/busca/feed são recusados aqui, sem
  // depender da semântica do --no-playlist do yt-dlp (core-04). Um /watch
  // com list= continua válido (baixa só o vídeo, via --no-playlist).
  const host = normalizeHost(u.hostname);
  const videoPath = (host === 'youtu.be' || host.endsWith('.youtu.be'))
    ? /^\/[A-Za-z0-9_-]+\/?$/.test(u.pathname)
    : ((/^\/watch\/?$/.test(u.pathname) && !!u.searchParams.get('v')) ||
       /^\/(shorts|live|embed|v|clip)\/[A-Za-z0-9_-]+\/?$/.test(u.pathname));
  if (!videoPath) {
    throw new AppError('NOT_YOUTUBE', 'Cole o link de um vídeo do YouTube (não de playlist ou canal).');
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
  // Corta por code point: slice() em UTF-16 pode partir um emoji/surrogate
  // pair ao meio e gerar nome inválido no Windows (onda-08).
  const points = [...s];
  if (points.length > maxLen) {
    s = points.slice(0, maxLen).join('').replace(/[. ]+$/g, '').trim();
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

/**
 * UNC/dispositivo em qualquer grafia: \\servidor\share, //servidor/share,
 * misto /\servidor, \\?\C:\..., \\.\... (core-01). Precisa ser checado
 * ANTES de qualquer stat/exists: tocar num UNC dispara SMB/NTLM.
 */
function isUncOrDevicePath(value) {
  return typeof value === 'string' && /^[\\/]{2}/.test(value.trim());
}

// Saída de fs.realpathSync no Windows vem como \\?\C:\... mesmo p/ pasta
// LOCAL comum (e \\?\UNC\servidor\share p/ rede). Só p/ resultado de
// realpath: tira o prefixo estendido de unidade local antes de conferir;
// entrada do usuário com essa grafia continua recusada por isUncOrDevicePath.
function realpathIsUnc(real) {
  const s = String(real || '');
  const m = /^\\\\\?\\([A-Za-z]:[\\/].*)$/.exec(s);
  return isUncOrDevicePath(m ? m[1] : s);
}

/**
 * Pasta local confiável (userData/bin, updates, logs): recusa symlink/
 * junction no próprio diretório e destino real UNC (core-02/core-12).
 * Junction para outra pasta LOCAL continua aceita via normalizeOutputDir;
 * aqui, onde o app guarda binários/updates, link nenhum é aceito.
 * Retorna o caminho resolvido; lança AppError se recusado. Se a pasta ainda
 * não existe, só valida a grafia (quem cria deve revalidar depois).
 */
function assertLocalDir(dir, fsImpl, code = 'INVALID_PATH') {
  const fs = fsImpl || require('fs');
  const s = String(dir == null ? '' : dir).trim();
  if (!s || isUncOrDevicePath(s) || isRootRelativeOrAds(s) || !path.isAbsolute(s)) {
    throw new AppError(code, 'Caminho de pasta inválido.');
  }
  const resolved = path.resolve(s);
  if (isUncOrDevicePath(resolved)) throw new AppError(code, 'Caminho de pasta inválido.');
  // Ancestral junction->UNC: recusar ANTES de lstat/realpath no caminho
  // inteiro (que atravessaria o link e dispararia SMB).
  if (ancestorLinkPointsToUnc(resolved, fs)) {
    throw new AppError(code, 'Caminho de pasta inválido.');
  }
  let lst = null;
  try { lst = fs.lstatSync(resolved); } catch {}
  if (lst) {
    if (typeof lst.isSymbolicLink === 'function' && lst.isSymbolicLink()) {
      throw new AppError(code, 'Caminho de pasta inválido.');
    }
    if (typeof fs.realpathSync === 'function') {
      let real;
      try { real = fs.realpathSync(resolved); } catch { throw new AppError(code, 'Caminho de pasta inválido.'); }
      if (realpathIsUnc(real)) throw new AppError(code, 'Caminho de pasta inválido.');
    }
  }
  return resolved;
}

/**
 * Grafia Windows que não é pasta local comum: root-relative (\pasta ou,
 * no Windows, /pasta — resolve na unidade atual, não onde o usuário
 * pensa) e ADS (C:\\pasta:stream, C:\\pasta\\arq:stream).
 */
function isRootRelativeOrAds(s) {
  const v = String(s || '').trim();
  if (/^\\[^\\]/.test(v)) return true; // \pasta (um só separador)
  if (process.platform === 'win32' && /^\/[^/]/.test(v)) return true;
  const drive = /^[A-Za-z]:[\\/]/.test(v);
  if (drive && v.slice(2).includes(':')) return true; // ADS depois da unidade
  if (/^[A-Za-z]:[^\\/]/.test(v)) return true; // C:pasta (relativo à unidade)
  return false;
}

/**
 * Ancestrais com junction/symlink para UNC: stat/realpath no caminho
 * inteiro ATRAVESSA o link e dispara SMB/NTLM antes de qualquer
 * checagem. Aqui cada ancestral existente é lstatado (não segue) e,
 * se for link, o ALVO textual é conferido sem tocar o destino.
 * Retorna true se algum ancestral aponta para UNC/dispositivo.
 */
function ancestorLinkPointsToUnc(resolved, fs) {
  const parts = [];
  let cur = resolved;
  for (;;) {
    parts.unshift(cur);
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  for (const part of parts) {
    let lst = null;
    try { lst = fs.lstatSync(part); } catch { continue; }
    if (lst && typeof lst.isSymbolicLink === 'function' && lst.isSymbolicLink()) {
      let target = '';
      try { target = String(fs.readlinkSync(part) || ''); } catch { continue; }
      // Junction do Windows guarda alvo como \\?\UNC\servidor\share ou
      // \\?\C:\\local; symlink comum guarda o caminho como digitado.
      const uncForm = target.replace(/^\\\\\?\\UNC\\/i, '\\\\');
      if (isUncOrDevicePath(uncForm) || /^\\\\\?\\UNC\\/i.test(target)) return true;
      if (/^\\\\[.?]\\/.test(target) && !/^\\\\\?\\[A-Za-z]:/.test(target)) return true;
    }
  }
  return false;
}

/** Valida uma pasta de destino escolhida pelo usuário. */
function normalizeOutputDir(raw, fsImpl) {
  const fs = fsImpl || require('fs');
  const s = String(raw == null ? '' : raw).trim();
  // 🔒 SEGURANÇA: UNC/dispositivo recusado em qualquer grafia (core-01:
  // //servidor/share passava e o statSync do boot conectava via SMB/NTLM
  // sem clique). A checagem é ANTES do statSync e repetida após resolve.
  if (isUncOrDevicePath(s)) {
    throw new AppError('INVALID_FOLDER', 'Pastas de rede (UNC) não são aceitas. Escolha uma pasta local.');
  }
  if (!s || s.length > 1024 || !path.isAbsolute(s) || isRootRelativeOrAds(s) ||
      (s.includes(':') && !/^[A-Za-z]:[\\/]/.test(s))) {
    throw new AppError('INVALID_FOLDER', 'Escolha uma pasta de destino válida.');
  }
  const resolved = path.resolve(s);
  if (isUncOrDevicePath(resolved)) {
    throw new AppError('INVALID_FOLDER', 'Pastas de rede (UNC) não são aceitas. Escolha uma pasta local.');
  }
  if (ancestorLinkPointsToUnc(resolved, fs)) {
    throw new AppError('INVALID_FOLDER', 'Pastas de rede (UNC) não são aceitas. Escolha uma pasta local.');
  }
  let st;
  try { st = fs.statSync(resolved); } catch { throw new AppError('INVALID_FOLDER', 'A pasta escolhida não existe.'); }
  if (!st.isDirectory()) throw new AppError('INVALID_FOLDER', 'O destino escolhido não é uma pasta.');
  // 🔒 Junction/symlink local apontando para UNC contorna a grafia (core-02):
  // valida o destino REAL. Junction para pasta local legítima continua ok e
  // o caminho devolvido é o que o usuário escolheu (não o real).
  if (typeof fs.realpathSync === 'function') {
    let real;
    try { real = fs.realpathSync(resolved); } catch {
      throw new AppError('INVALID_FOLDER', 'A pasta escolhida não existe.');
    }
    if (realpathIsUnc(real)) {
      throw new AppError('INVALID_FOLDER', 'Pastas de rede (UNC) não são aceitas. Escolha uma pasta local.');
    }
  }
  try { fs.accessSync(resolved, fs.constants.W_OK); } catch {
    throw new AppError('FOLDER_NOT_WRITABLE', 'Sem permissão de escrita na pasta. Escolha outra pasta.');
  }
  return resolved;
}

/**
 * Encurta `name` para o caminho final caber em maxPath (padrão 240, margem
 * sob o MAX_PATH clássico de 260 do Windows) sem partir code point nem a
 * extensão (onda-08). Uso no main: safe = fitFilenameToDir(folder, safe, ext).
 */
function fitFilenameToDir(dir, name, ext, maxPath = 240) {
  const cleanExt = String(ext || '').replace(/^\./, '');
  const suffix = cleanExt ? '.' + cleanExt : '';
  const base = sanitizeFilename(name);
  const room = maxPath - String(dir || '').length - 1 - suffix.length;
  if (room < 8) return sanitizeFilename(base, 'zypa-video', 8);
  const points = [...base];
  if (points.length <= room) return base;
  return points.slice(0, room).join('').replace(/[. ]+$/g, '').trim() || 'zypa-video';
}

function asString(value, maxLen = 2048) {
  if (typeof value !== 'string') return '';
  return value.length > maxLen ? value.slice(0, maxLen) : value;
}

/** Como asString, mas sinaliza o corte (clipboard/settings não truncam em silêncio). */
function truncateTextInfo(value, maxLen = 2048) {
  if (typeof value !== 'string') return { text: '', truncated: false, originalLength: 0 };
  const truncated = value.length > maxLen;
  return {
    text: truncated ? value.slice(0, maxLen) : value,
    truncated,
    originalLength: value.length
  };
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
  isUncOrDevicePath,
  isRootRelativeOrAds,
  ancestorLinkPointsToUnc,
  assertLocalDir,
  fitFilenameToDir,
  asString,
  truncateTextInfo,
  asBoolean
};
