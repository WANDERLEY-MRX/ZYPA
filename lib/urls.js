'use strict';

const { AppError } = require('./errors');

// Hosts usados pelo GitHub para Releases/Assets e pelo yt-dlp.
// A lista é fechada: redirects para qualquer outro host são abortados.
const DOWNLOAD_HOSTS = new Set([
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'github-releases.githubusercontent.com'
]);

const UPDATE_HOSTS = DOWNLOAD_HOSTS;

function parseHttpsUrl(raw) {
  let u;
  const input = String(raw == null ? '' : raw).trim();
  if (!input || input.length > 2048) throw new AppError('INVALID_URL', 'Link inválido.');
  try { u = new URL(input); } catch {
    throw new AppError('INVALID_URL', 'Link inválido.');
  }
  if (u.protocol !== 'https:') throw new AppError('INVALID_URL', 'Somente links HTTPS são permitidos.');
  if (u.username || u.password) throw new AppError('INVALID_URL', 'Link com credenciais foi recusado.');
  if (u.port && u.port !== '443') throw new AppError('INVALID_URL', 'Porta não permitida.');
  return u;
}

function isAllowedHost(hostname, hosts) {
  const h = String(hostname || '').toLowerCase().replace(/\.+$/, '');
  return hosts.has(h);
}

function assertAllowedDownloadUrl(raw, hosts = DOWNLOAD_HOSTS) {
  const u = parseHttpsUrl(raw);
  if (!isAllowedHost(u.hostname, hosts)) {
    throw new AppError('BLOCKED_HOST', 'O link aponta para um servidor não permitido.');
  }
  return u.toString();
}

function resolveRedirect(current, location, hosts = DOWNLOAD_HOSTS) {
  let next;
  try { next = new URL(String(location || ''), current).toString(); } catch {
    throw new AppError('INVALID_REDIRECT', 'Redirecionamento inválido.');
  }
  return assertAllowedDownloadUrl(next, hosts);
}

module.exports = {
  DOWNLOAD_HOSTS,
  UPDATE_HOSTS,
  parseHttpsUrl,
  isAllowedHost,
  assertAllowedDownloadUrl,
  resolveRedirect
};
