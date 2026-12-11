'use strict';

const { app, shell } = require('electron');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const pkg = require('../package.json');
const { AppError } = require('./errors');
const { fetchJson, downloadToFile, sha256File } = require('./net-download');
const { assertAllowedDownloadUrl, UPDATE_HOSTS } = require('./urls');
const { assertLocalDir, isUncOrDevicePath } = require('./security');
const {
  compareVersions,
  assertValidManifest,
  verifyManifestSignature,
  isHexSha256,
  selectUpdateArtifact,
  isPlausibleVersionFloor
} = require('./version');
const { publicKey } = require('./update-pubkey');

const MAX_INSTALLER_BYTES = 600 * 1024 * 1024;
let pending = null;
let checkInFlight = null;
let downloadInFlight = false;

function isPortable() {
  return !!process.env.PORTABLE_EXECUTABLE_DIR;
}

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

const REPO_RELEASE_PREFIX = 'https://github.com/WANDERLEY-MRX/ZYPA/releases/download/';

/**
 * Valida o manifesto inteiro: estrutura/validade, URLs amarradas ao
 * repositório+versão (Setup E Portable), tetos de tamanho dos dois
 * artefatos e assinatura Ed25519. options.allowExpired só para avisar
 * sem instalar (onda-04) — downloadPendingUpdate nunca usa.
 */
function validateManifest(manifest, options) {
  assertValidManifest(manifest, options);
  assertAllowedDownloadUrl(manifest.url, UPDATE_HOSTS);
  // 🔒 URL amarrada ao repositório e à versão do manifesto assinado.
  const expected = `${REPO_RELEASE_PREFIX}v${manifest.version}/ZYPA-Setup-${manifest.version}.exe`;
  if (manifest.url !== expected) {
    throw new AppError('UPDATE_URL', 'O link do instalador não confere com a versão assinada.');
  }
  if (manifest.portable) {
    assertAllowedDownloadUrl(manifest.portable.url, UPDATE_HOSTS);
    if (manifest.portable.url !==
        `${REPO_RELEASE_PREFIX}v${manifest.version}/ZYPA-Portable-${manifest.version}.exe`) {
      throw new AppError('UPDATE_URL', 'O link do portátil não confere com a versão assinada.');
    }
    if (!isHexSha256(manifest.portable.sha256)) {
      throw new AppError('UPDATE_HASH', 'O hash do portátil é inválido.');
    }
    if (manifest.portable.size != null && manifest.portable.size > MAX_INSTALLER_BYTES) {
      throw new AppError('UPDATE_TOO_LARGE', 'O portátil de atualização é grande demais.');
    }
  }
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

function versionFloorFile() {
  return path.join(app.getPath('userData'), 'update-floor.json');
}

/**
 * Piso anti-replay com prova (sc-04): o arquivo guarda o manifesto assinado
 * que definiu o piso; na leitura a assinatura é reverificada (validade
 * vencida não invalida a prova histórica). Piso plantado sem manifesto
 * assinado correspondente só vale dentro da janela plausível em relação à
 * versão instalada — 999.0.0 plantado é ignorado, não vira DoS de update.
 */
function readVersionFloor(currentVersion) {
  try {
    const file = versionFloorFile();
    const lst = fs.lstatSync(file);
    if (lst.isSymbolicLink() || !lst.isFile() || lst.size > 256 * 1024) return '';
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    const floor = parsed && typeof parsed.highestSeen === 'string' ? parsed.highestSeen : '';
    if (!floor) return '';
    if (parsed.manifest && parsed.manifest.version === floor) {
      try {
        validateManifest(parsed.manifest, { allowExpired: true });
        return floor;
      } catch { return ''; }
    }
    // Legado/sem prova: teto plausível contra a versão instalada.
    return isPlausibleVersionFloor(floor, currentVersion) ? floor : '';
  } catch { return ''; }
}

function rememberVersionFloor(manifest, currentVersion) {
  try {
    const floor = readVersionFloor(currentVersion);
    if (!floor || compareVersions(manifest.version, floor) > 0) {
      const file = versionFloorFile();
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = file + '.tmp-' + crypto.randomBytes(4).toString('hex');
      fs.writeFileSync(tmp, JSON.stringify({
        highestSeen: manifest.version,
        manifest
      }) + '\n', { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(tmp, file);
    }
  } catch {}
}

async function checkForUpdatesInner(currentVersion) {
  const url = getUpdateUrl();
  if (!url) return { status: 'disabled' };
  try {
    const manifest = await fetchJson(url, { timeoutMs: 15000, maxBytes: 128 * 1024 });
    try {
      validateManifest(manifest);
    } catch (e) {
      // Manifesto vencido mas íntegro/assinado (onda-04): avisa que há
      // versão nova sem oferecer instalação pelo canal vencido. Qualquer
      // outra falha (assinatura, URL, hash) continua erro seco.
      if (e && e.code === 'UPDATE_EXPIRED') {
        validateManifest(manifest, { allowExpired: true });
        if (compareVersions(manifest.version, currentVersion) > 0) {
          pending = null;
          return {
            status: 'error',
            code: 'UPDATE_EXPIRED',
            expired: true,
            availableVersion: manifest.version,
            message: `Há uma versão mais nova (${manifest.version}), mas o manifesto de atualização venceu. Baixe a versão nova manualmente na página de releases do ZYPA.`
          };
        }
        pending = null;
        return { status: 'latest', version: currentVersion };
      }
      throw e;
    }
    // 🔒 Piso monotônico: nunca aceitar versão menor que a maior já vista
    // (com prova assinada ou dentro do teto plausível — sc-04).
    const floor = readVersionFloor(currentVersion);
    if (floor && compareVersions(manifest.version, floor) < 0) {
      pending = null; // versao retirada nao continua oferecida
      return { status: 'error', code: 'UPDATE_REPLAY', message: 'Atualização recusada por ser mais antiga que uma já vista.' };
    }
    rememberVersionFloor(manifest, currentVersion);
    if (compareVersions(manifest.version, currentVersion) <= 0) {
      pending = null;
      return { status: 'latest', version: currentVersion };
    }
    // Portátil sem bloco portable no manifesto (f-10): avisa e não oferece
    // o Setup — instalar o Setup trocaria o modo do usuário sem ele pedir.
    const artifact = selectUpdateArtifact(manifest, isPortable());
    if (!artifact) {
      pending = null;
      return {
        status: 'error',
        code: 'UPDATE_PORTABLE_MISSING',
        availableVersion: manifest.version,
        message: `Há uma versão mais nova (${manifest.version}), mas ela não trouxe o arquivo portátil. Baixe manualmente na página de releases do ZYPA.`
      };
    }
    pending = manifest;
    return {
      status: 'available',
      version: manifest.version,
      notes: typeof manifest.notes === 'string' ? manifest.notes.slice(0, 1000) : '',
      size: artifact.size || 0,
      kind: artifact.kind
    };
  } catch (e) {
    return {
      status: 'error',
      code: (e && e.code) || 'UPDATE_ERROR',
      message: (e && e.message) || 'Não foi possível verificar atualizações agora.'
    };
  }
}

function checkForUpdates(currentVersion) {
  // Verificações concorrentes compartilham a mesma operação: pending não é
  // mutado por duas checagens ao mesmo tempo (sc-13).
  if (checkInFlight) return checkInFlight;
  checkInFlight = checkForUpdatesInner(currentVersion)
    .finally(() => { checkInFlight = null; });
  return checkInFlight;
}

/** Remove instaladores/portáteis antigos da pasta de updates (onda-05). */
function pruneOldUpdates(dir, keepPath) {
  try {
    for (const name of fs.readdirSync(dir)) {
      if (!/^ZYPA-(Setup|Portable)-.+\.exe$/i.test(name)) continue;
      const full = path.join(dir, name);
      if (keepPath && path.resolve(full) === path.resolve(keepPath)) continue;
      try {
        if (fs.lstatSync(full).isFile()) fs.rmSync(full, { force: true });
      } catch {}
    }
  } catch {}
}

/**
 * Destino do artefato. Portátil: ao lado do exe atual
 * (PORTABLE_EXECUTABLE_DIR), para a versão nova compartilhar a mesma
 * ZYPA-Dados — baixar para userData/updates criaria dados novos vazios.
 * Se a pasta do exe não for local/gravável, cai para userData/updates.
 * Instalado: userData/updates como antes.
 */
function updateDestDir() {
  if (isPortable()) {
    const base = String(process.env.PORTABLE_EXECUTABLE_DIR || '').trim();
    try {
      if (base && !isUncOrDevicePath(base)) {
        const dir = assertLocalDir(base, fs, 'UPDATE_PATH');
        fs.accessSync(dir, fs.constants.W_OK);
        // prune=false: a pasta do exe é do usuário (tem o exe atual e
        // talvez versões antigas guardadas) — nada é apagado ali.
        return { dir, prune: false };
      }
    } catch {}
  }
  const dir = path.join(app.getPath('userData'), 'updates');
  assertLocalDir(dir, fs, 'UPDATE_PATH');
  fs.mkdirSync(dir, { recursive: true });
  return { dir: assertLocalDir(dir, fs, 'UPDATE_PATH'), prune: true };
}

async function downloadPendingUpdateInner(onProgress) {
  if (!pending) {
    throw new AppError('NO_UPDATE', 'Nenhuma atualização disponível. Verifique novamente.');
  }
  // Snapshot: uma checagem concorrente não troca o manifesto no meio do
  // download (sc-13).
  const manifest = pending;
  validateManifest(manifest);
  const artifact = selectUpdateArtifact(manifest, isPortable());
  if (!artifact) {
    throw new AppError('UPDATE_PORTABLE_MISSING',
      'Esta atualização não trouxe o arquivo portátil. Baixe manualmente na página de releases do ZYPA.');
  }
  const { dir, prune } = updateDestDir(); // poda so apos download+hash OK
  let dest = path.join(dir, artifact.fileName);
  if (fs.existsSync(dest)) {
    // Não sobrescreve arquivo existente (pode ser o exe em execução).
    const ext = path.extname(artifact.fileName);
    dest = path.join(dir,
      artifact.fileName.slice(0, -ext.length) + '-' + crypto.randomBytes(3).toString('hex') + ext);
  }
  const result = await downloadToFile(artifact.url, dest, {
    timeoutMs: 30 * 60 * 1000,
    maxBytes: MAX_INSTALLER_BYTES,
    onProgress: (done, total) => onProgress && onProgress({ done, total })
  });
  // 🔒 Re-hasheia o arquivo final (não só o stream) antes de abrir.
  // Janela hash->abrir é mínima e na mesma pasta confiável; troca por
  // processo da mesma conta continua residual conhecido (sc-12).
  const digest = await sha256File(dest);
  if (String(digest).toLowerCase() !== String(artifact.sha256).toLowerCase()) {
    try { fs.rmSync(dest, { force: true }); } catch {}
    throw new AppError('UPDATE_HASH', 'O arquivo de atualização baixado não passou na verificação. Tente novamente.');
  }
  if (artifact.size && result.bytes !== artifact.size) {
    try { fs.rmSync(dest, { force: true }); } catch {}
    throw new AppError('UPDATE_SIZE', 'O arquivo de atualização baixado está incompleto. Tente novamente.');
  }
  if (prune) pruneOldUpdates(dir, dest);
  if (artifact.kind === 'portable') {
    // Portátil: abre a versão nova DEPOIS de esta sair (lock single-instance
    // global faria a nova desistir se subisse com a antiga aberta — R3).
    // cmd detached espera 3s e inicia; caminho entre aspas, sem shell nosso.
    const cmd = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe');
    try {
      // Destino via variavel de ambiente: caminho com %VAR% nao e
      // expandido pelo cmd (o valor da variavel nao re-expande).
      const child = spawn(cmd, ['/c', 'timeout', '/t', '3', '/nobreak', '>', 'nul', '&', 'start', '', '%ZYPA_UPDATE_DEST%'],
        { detached: true, stdio: 'ignore', windowsHide: true,
          env: { ...process.env, ZYPA_UPDATE_DEST: dest } });
      child.unref();
      child.on('error', () => { shell.openPath(dest).catch(() => {}); });
    } catch {
      throw new AppError('UPDATE_OPEN', 'Não foi possível abrir a nova versão. Abra o arquivo baixado manualmente.');
    }
    if (pending === manifest) pending = null;
    setTimeout(() => { try { app.quit(); } catch {} }, 300);
    return { ok: true, version: manifest.version, path: dest, kind: artifact.kind };
  }
  const openError = await shell.openPath(dest);
  if (openError) {
    throw new AppError('UPDATE_OPEN', 'Não foi possível abrir o arquivo de atualização. Baixe novamente.');
  }
  if (pending === manifest) pending = null;
  // Fecha o app para o instalador poder assumir.
  setTimeout(() => { try { app.quit(); } catch {} }, 2500);
  return { ok: true, version: manifest.version, path: dest, kind: artifact.kind };
}

function downloadPendingUpdate(onProgress) {
  // Trava síncrona (sc-13): segundo download-update concorrente é recusado
  // antes de qualquer await, sem duplo download/abertura.
  if (downloadInFlight) {
    return Promise.reject(new AppError('UPDATE_BUSY', 'Já existe uma atualização sendo baixada. Aguarde.'));
  }
  downloadInFlight = true;
  return downloadPendingUpdateInner(onProgress)
    .finally(() => { downloadInFlight = false; });
}

function getPending() {
  if (!pending) return null;
  const artifact = selectUpdateArtifact(pending, isPortable());
  return {
    version: pending.version,
    size: artifact ? artifact.size || 0 : 0,
    kind: artifact ? artifact.kind : null
  };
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
  isPortable,
  validateManifest,
  checkForUpdates,
  downloadPendingUpdate,
  getPending,
  scheduleSilentCheck
};
