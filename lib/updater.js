'use strict';

const { app, shell } = require('electron');
const fs = require('fs');
const path = require('path');
const pkg = require('../package.json');
const { AppError } = require('./errors');
const { fetchJson, downloadToFile, sha256File } = require('./net-download');
const { assertAllowedDownloadUrl, UPDATE_HOSTS } = require('./urls');
const {
  compareVersions,
  assertValidManifest,
  verifyManifestSignature,
  isHexSha256
} = require('./version');
const { publicKey } = require('./update-pubkey');

const MAX_INSTALLER_BYTES = 600 * 1024 * 1024;
let pending = null;

function getUpdateUrl() {
  const raw = String((pkg.zypa && pkg.zypa.updateUrl) || '').trim();
  if (!raw) return '';
  try {
    return assertAllowedDownloadUrl(raw, UPDATE_HOSTS);
  } catch {
    return '';
  }
}

function isUpdateConfigured() {
  return !!getUpdateUrl();
}

function validateManifest(manifest) {
  assertValidManifest(manifest);
  assertAllowedDownloadUrl(manifest.url, UPDATE_HOSTS);
  if (manifest.size != null && manifest.size > MAX_INSTALLER_BYTES) {
    throw new AppError('UPDATE_TOO_LARGE', 'O instalador de atualização é grande demais.');
  }
  if (!isHexSha256(manifest.sha256)) {
    throw new AppError('UPDATE_HASH', 'O hash do instalador é inválido.');
  }
  if (!verifyManifestSignature(manifest, publicKey)) {
    throw new AppError('UPDATE_SIGNATURE', 'A atualização não passou na verificação de assinatura.');
  }
  return true;
}

async function checkForUpdates(currentVersion) {
  const url = getUpdateUrl();
  if (!url) return { status: 'disabled' };
  try {
    const manifest = await fetchJson(url, { timeoutMs: 15000, maxBytes: 128 * 1024 });
    validateManifest(manifest);
    if (compareVersions(manifest.version, currentVersion) <= 0) {
      return { status: 'latest', version: currentVersion };
    }
    pending = manifest;
    return {
      status: 'available',
      version: manifest.version,
      notes: typeof manifest.notes === 'string' ? manifest.notes.slice(0, 1000) : '',
      size: manifest.size || 0
    };
  } catch (e) {
    return {
      status: 'error',
      code: (e && e.code) || 'UPDATE_ERROR',
      message: (e && e.message) || 'Não foi possível verificar atualizações agora.'
    };
  }
}

async function downloadPendingUpdate(onProgress) {
  if (!pending) {
    throw new AppError('NO_UPDATE', 'Nenhuma atualização disponível. Verifique novamente.');
  }
  validateManifest(pending);
  const dest = path.join(app.getPath('userData'), 'updates', `ZYPA-Setup-${pending.version}.exe`);
  const result = await downloadToFile(pending.url, dest, {
    timeoutMs: 30 * 60 * 1000,
    maxBytes: MAX_INSTALLER_BYTES,
    onProgress: (done, total) => onProgress && onProgress({ done, total })
  });
  const digest = result.sha256 || await sha256File(dest);
  if (String(digest).toLowerCase() !== pending.sha256.toLowerCase()) {
    try { fs.rmSync(dest, { force: true }); } catch {}
    throw new AppError('UPDATE_HASH', 'O instalador baixado não passou na verificação. Tente novamente.');
  }
  if (pending.size && result.bytes !== pending.size) {
    try { fs.rmSync(dest, { force: true }); } catch {}
    throw new AppError('UPDATE_SIZE', 'O instalador baixado está incompleto. Tente novamente.');
  }
  const openError = await shell.openPath(dest);
  if (openError) {
    throw new AppError('UPDATE_OPEN', 'Não foi possível abrir o instalador. Baixe novamente.');
  }
  // Fecha o app para o instalador poder substituir os arquivos.
  setTimeout(() => { try { app.quit(); } catch {} }, 2500);
  return { ok: true, version: pending.version, path: dest };
}

function getPending() {
  return pending ? { version: pending.version, size: pending.size || 0 } : null;
}

function scheduleSilentCheck(win, log) {
  if (!app.isPackaged || !isUpdateConfigured()) return;
  setTimeout(async () => {
    try {
      const r = await checkForUpdates(app.getVersion());
      if (r.status === 'available' && win && !win.isDestroyed()) {
        win.webContents.send('update-event', {
          type: 'available',
          version: r.version,
          notes: r.notes || '',
          size: r.size || 0
        });
      }
    } catch (e) {
      if (log) log.warn('update check:', e && e.message);
    }
  }, 8000);
}

module.exports = {
  getUpdateUrl,
  isUpdateConfigured,
  validateManifest,
  checkForUpdates,
  downloadPendingUpdate,
  getPending,
  scheduleSilentCheck
};
