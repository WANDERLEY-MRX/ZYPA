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
const { systemExe, childEnv, validSystemRoot } = require('./runner');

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
      } catch { return ''; }
      // O piso caduca junto com o manifesto que o provou: replay de
      // manifesto antigo também está vencido (não instala), então piso
      // eterno só servia para travar update legítimo mais novo e menor
      // (release retirada/corrigida) para sempre.
      const exp = Date.parse(parsed.manifest.expiresAt);
      if (!Number.isFinite(exp) || exp <= Date.now()) return '';
      return floor;
    }
    // Legado/sem prova: teto plausível contra a versão instalada, com
    // janela estreita — piso plantado um pouco à frente (ex.: 1.20.0
    // sobre 1.6.1) não pode bloquear a linha real de updates. Ignorar
    // piso legado nunca bloqueia manifesto legítimo; só enfraquece a
    // proteção anti-replay de instalações antigas sem prova assinada.
    if (!isPlausibleVersionFloor(floor, currentVersion)) return '';
    const [fMaj, fMin] = floor.split('.').map((n) => parseInt(n, 10));
    const [cMaj, cMin] = String(currentVersion || '').split('.').map((n) => parseInt(n, 10));
    if (Number.isFinite(cMaj) && Number.isFinite(cMin) &&
        compareVersions(floor, currentVersion) > 0) {
      if (fMaj === cMaj && fMin - cMin > 6) return '';
      if (fMaj === cMaj + 1 && fMin > 6) return '';
      if (fMaj > cMaj + 1) return '';
    }
    return floor;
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
    // O piso só sobe quando o update é de fato OFERECIDO (mais novo que
    // o instalado e com artefato do modo certo): manifesto que não vira
    // oferta não pode travar a próxima versão legítima.
    rememberVersionFloor(manifest, currentVersion);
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

/**
 * Remove instaladores/portáteis antigos da pasta de updates (onda-05).
 * keepName (nome canônico do artefato atual) nunca é apagado: se já
 * existia um arquivo com esse nome, ele é alheio — a reserva desviou o
 * download para um sufixo justamente para não tocá-lo.
 */
function pruneOldUpdates(dir, keepPath, keepName) {
  try {
    for (const name of fs.readdirSync(dir)) {
      if (!/^ZYPA-(Setup|Portable)-.+\.exe$/i.test(name)) continue;
      if (keepName && name === keepName) continue;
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

/**
 * Reserva o destino do artefato atomicamente (arquivo-placeholder com
 * 'wx'): arquivo alheio já existente — ou criado entre a checagem e o
 * download — nunca é sobrescrito; colisão vira sufixo aleatório novo.
 * O download renomeia por cima do placeholder, que é nosso.
 */
function reserveUpdateDest(dir, fileName) {
  const ext = path.extname(fileName);
  const stem = ext ? fileName.slice(0, -ext.length) : fileName;
  for (let attempt = 0; attempt < 20; attempt++) {
    const name = attempt === 0
      ? fileName
      : stem + '-' + crypto.randomBytes(6).toString('hex') + ext;
    const dest = path.join(dir, name);
    try {
      const fd = fs.openSync(dest, 'wx', 0o600);
      fs.closeSync(fd);
      return dest;
    } catch (e) {
      if (e && e.code === 'EEXIST') continue;
      throw new AppError('UPDATE_PATH',
        'Não foi possível preparar a pasta da atualização. Verifique o espaço e as permissões e tente novamente.');
    }
  }
  throw new AppError('UPDATE_PATH',
    'Não foi possível preparar a pasta da atualização. Tente novamente.');
}

/**
 * 🔒 A2: lançamento atrasado da nova versão portátil.
 * - cmd.exe/timeout.exe por caminho absoluto do System32 validado
 *   (SystemRoot plantado não aponta para pasta do atacante);
 * - ambiente enxuto (allowlist do runner) com PATH só do sistema —
 *   nada de PATH/SystemRoot herdados resolvendo executável plantado;
 * - cwd no System32, não na pasta de lançamento;
 * - destino vai por variável de ambiente e ENTRE ASPAS no comando:
 *   pasta com '&' ou espaços não injeta comando nem quebra o start
 *   (expansão de %VAR% sem aspas é reanalisada pelo cmd).
 */
function buildPortableLaunch(dest) {
  const root = validSystemRoot(process.env) || 'C:\\Windows';
  const system32 = path.win32.join(root, 'System32');
  const timeoutExe = path.win32.join(system32, 'timeout.exe');
  const command = `"${timeoutExe}" /t 3 /nobreak >nul & start "" "%ZYPA_UPDATE_DEST%"`;
  const env = childEnv({ ZYPA_UPDATE_DEST: dest });
  env.SystemRoot = root;
  env.windir = root;
  env.PATH = [system32, root, path.win32.join(system32, 'Wbem')].join(';');
  return {
    cmd: systemExe('cmd.exe'),
    args: ['/d', '/s', '/c', `"${command}"`],
    options: {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      windowsVerbatimArguments: true,
      cwd: system32,
      env
    }
  };
}

async function downloadPendingUpdateInner(onProgress) {
  if (!pending) {
    throw new AppError('NO_UPDATE', 'Nenhuma atualização disponível. Verifique novamente.');
  }
  // Snapshot: uma checagem concorrente não troca o manifesto no meio do
  // download (sc-13).
  const manifest = pending;
  validateManifest(manifest);
  // 🔒 Revalida o piso anti-replay na hora de baixar (não só na
  // checagem): pending velho não baixa versão menor que a maior já
  // vista nem menor/igual à instalada agora.
  const currentVersion = app.getVersion();
  const floor = readVersionFloor(currentVersion);
  if ((floor && compareVersions(manifest.version, floor) < 0) ||
      compareVersions(manifest.version, currentVersion) <= 0) {
    if (pending === manifest) pending = null;
    throw new AppError('UPDATE_REPLAY',
      'Atualização recusada por ser mais antiga que uma já vista. Verifique novamente.');
  }
  const artifact = selectUpdateArtifact(manifest, isPortable());
  if (!artifact) {
    throw new AppError('UPDATE_PORTABLE_MISSING',
      'Esta atualização não trouxe o arquivo portátil. Baixe manualmente na página de releases do ZYPA.');
  }
  const { dir, prune } = updateDestDir(); // poda so apos download+hash OK
  const dest = reserveUpdateDest(dir, artifact.fileName);
  let result;
  try {
    result = await downloadToFile(artifact.url, dest, {
      timeoutMs: 30 * 60 * 1000,
      maxBytes: MAX_INSTALLER_BYTES,
      onProgress: (done, total) => onProgress && onProgress({ done, total })
    });
    // 🔒 Re-hasheia o arquivo final (não só o stream) antes de abrir.
    // Janela hash->abrir é mínima e na mesma pasta confiável; troca por
    // processo da mesma conta continua residual conhecido (sc-12).
    const digest = await sha256File(dest);
    if (String(digest).toLowerCase() !== String(artifact.sha256).toLowerCase()) {
      throw new AppError('UPDATE_HASH', 'O arquivo de atualização baixado não passou na verificação. Tente novamente.');
    }
    if (artifact.size && result.bytes !== artifact.size) {
      throw new AppError('UPDATE_SIZE', 'O arquivo de atualização baixado está incompleto. Tente novamente.');
    }
  } catch (e) {
    // Placeholder/download inválido não fica para trás nem vira "exe".
    try { fs.rmSync(dest, { force: true }); } catch {}
    throw e;
  }
  rememberVersionFloor(manifest, currentVersion);
  if (prune) pruneOldUpdates(dir, dest, artifact.fileName);
  if (artifact.kind === 'portable') {
    // Portátil: abre a versão nova DEPOIS de esta sair (lock single-instance
    // global faria a nova desistir se subisse com a antiga aberta — R3).
    try {
      const launch = buildPortableLaunch(dest);
      const child = spawn(launch.cmd, launch.args, launch.options);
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
  scheduleSilentCheck,
  buildPortableLaunch,
  reserveUpdateDest
};
