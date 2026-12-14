'use strict';

const {
  app, BrowserWindow, ipcMain, dialog, shell, clipboard,
  nativeTheme, Menu, session, protocol, safeStorage, net
} = require('electron');
const path = require('path');
const fs = require('fs');
const { decideSecondInstance } = require('./lib/instance-handoff');

// ---------- instância única GLOBAL (instalado + portátil) ----------
// O lock do Electron é por userData; pedir ANTES de o portátil trocar o
// userData faz as duas edições disputarem o mesmo lock (onda-03).
// Anuncia versão+executável: abrir a versão NOVA com a velha ainda
// rodando relança na nova em vez de só focar a janela velha com o
// renderer velho (lib/instance-handoff.js).
let ownVersion = '';
try { ownVersion = app.getVersion(); } catch { /* decisão cai p/ --updated */ }
const singleInstanceOk = app.requestSingleInstanceLock({
  version: ownVersion,
  execPath: process.execPath
});
if (!singleInstanceOk) app.quit();

// ---------- dados portáteis (antes do app ficar pronto) ----------
if (process.env.PORTABLE_EXECUTABLE_DIR) {
  try {
    const base = process.env.PORTABLE_EXECUTABLE_DIR;
    // 🔒 Só pasta local absoluta; ZYPA-Dados como junction/symlink é recusado
    // (pasta plantada não redireciona settings/bin/logs para outro lugar).
    if (!path.isAbsolute(base) || /^[\\/]{2}/.test(base)) throw new Error('portable dir inválido');
    const portable = path.join(base, 'ZYPA-Dados');
    if (fs.existsSync(portable) && fs.lstatSync(portable).isSymbolicLink()) {
      throw new Error('ZYPA-Dados é link');
    }
    fs.mkdirSync(portable, { recursive: true });
    if (fs.lstatSync(portable).isSymbolicLink()) throw new Error('ZYPA-Dados é link');
    fs.accessSync(portable, fs.constants.W_OK);
    app.setPath('userData', portable);
  } catch {
    // pasta somente leitura/inválida: mantém o userData padrão (AppData)
  }
}

const { AppError, toPublicError } = require('./lib/errors');
const security = require('./lib/security');
const settingsLib = require('./lib/settings');
const binaries = require('./lib/binaries');
const ytdlp = require('./lib/ytdlp');
const updater = require('./lib/updater');
const { spawnManaged, killTree, killAllChildren } = require('./lib/runner');
const { createLogger } = require('./lib/logger');
const batchFolderLib = require('./lib/batch-folder');
const {
  readClipboardMultiFormat, truncateClipboardText, isClipboardReadAllowed
} = require('./lib/clipboard-text');
const os = require('os');
const { execFile } = require('child_process');
const licenseLib = require('./lib/license');
const licenseConfig = require('./lib/license-config');

// ---------- protocolo próprio (sem privilégios extras de file://) ----------
const APP_SCHEME = 'zypa';
const APP_HOST = 'app';
const APP_ROOT = path.join(__dirname, 'src');
const APP_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data: https://i.ytimg.com https://img.youtube.com https://yt3.ggpht.com",
  "font-src 'self'",
  "connect-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-src 'none'",
  "media-src 'none'"
].join('; ');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8'
};

protocol.registerSchemesAsPrivileged([{
  scheme: APP_SCHEME,
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: false, stream: true }
}]);

function plainResponse(status, message) {
  return new Response(message, {
    status,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'"
    }
  });
}

function serveAppFile(request) {
  let url;
  try {
    url = new URL(request.url);
  } catch {
    return plainResponse(400, 'Pedido inválido.');
  }
  if (url.protocol !== APP_SCHEME + ':' || url.host !== APP_HOST) {
    return plainResponse(404, 'Não encontrado.');
  }
  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    return plainResponse(400, 'Pedido inválido.');
  }
  if (!pathname || pathname === '/') pathname = '/index.html';
  const target = path.resolve(APP_ROOT, '.' + pathname);
  if (!security.isPathInside(APP_ROOT, target)) {
    return plainResponse(403, 'Acesso negado.');
  }
  let data;
  try {
    data = fs.readFileSync(target);
  } catch {
    return plainResponse(404, 'Não encontrado.');
  }
  return new Response(data, {
    status: 200,
    headers: {
      'Content-Type': MIME_TYPES[path.extname(target).toLowerCase()] || 'application/octet-stream',
      'Content-Security-Policy': APP_CSP,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Cache-Control': 'no-store'
    }
  });
}

app.enableSandbox();
if (process.platform === 'win32') app.setAppUserModelId('com.zypa.app');

let mainWindow = null;
let logger = null;
let settingsFile = '';
let settings = null;
let activeProcess = null;
let lastOutputFile = '';
let quitting = false;
let analyzeActive = false;
let binOpActive = false;
let downloadStarting = false; // trava síncrona anti-TOCTOU (core-07)
let analyzeProcess = null;    // análise cancelável de verdade (F-01)
let pendingCancel = false;    // cancelar clicado antes do processo nascer
let pendingCancelAt = 0;
const knownOutputDirs = new Set(); // pastas já escolhidas no diálogo (snapshot do lote)
const dirKey = (d) => { const r = path.resolve(d); return process.platform === 'win32' ? r.toLowerCase() : r; };
const rememberOutputDir = (d) => { try { knownOutputDirs.add(dirKey(d)); } catch {} };
let queueBusy = { running: false, pending: 0 }; // renderer avisa (onda-02)
let closeConfirmed = false;
let closeDialogOpen = false;
let rendererReloads = [];

const DOWNLOAD_TIMEOUT_MS = 2 * 60 * 60 * 1000;
const ANALYZE_TIMEOUT_MS = 90 * 1000;

function send(channel, data) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try { mainWindow.webContents.send(channel, data); } catch {}
}

function assertSender(event) {
  if (!mainWindow || event.sender !== mainWindow.webContents) {
    throw new AppError('FORBIDDEN', 'Ação não permitida.');
  }
  const frame = event.senderFrame;
  if (frame && mainWindow.webContents.mainFrame && frame !== mainWindow.webContents.mainFrame) {
    throw new AppError('FORBIDDEN', 'Ação não permitida.');
  }
  // 🔒 Origem exata da interface local.
  const frameUrl = frame && typeof frame.url === 'string' ? frame.url : '';
  if (frameUrl && !frameUrl.startsWith(`${APP_SCHEME}://${APP_HOST}/`)) {
    throw new AppError('FORBIDDEN', 'Ação não permitida.');
  }
}

function handle(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    try {
      assertSender(event);
      // teto genérico de args (clipboard legítimo cabe: 64KiB)
      let argBytes = 0;
      try { argBytes = JSON.stringify(args).length; } catch { argBytes = Infinity; }
      if (argBytes > 256 * 1024) throw new AppError('INVALID_ARGS', 'Pedido grande demais.');
      const data = await fn(event, ...args);
      return { ok: true, data: data === undefined ? null : data };
    } catch (e) {
      if (logger) logger.error(channel, (e && e.code) || '', (e && e.message) || e);
      return toPublicError(e);
    }
  });
}

function validSettings() {
  const s = settingsLib.normalizeSettings(settings, {
    ...settingsLib.DEFAULTS,
    outputDir: app.getPath('downloads')
  });
  try {
    s.outputDir = security.normalizeOutputDir(s.outputDir, fs);
  } catch {
    // Pasta temporariamente indisponível (HD externo fora etc.): NÃO
    // apaga a preferência — mantém a configurada; quem for usar valida
    // e avisa. Só cai p/ Downloads se nem caminho absoluto for.
    if (!s.outputDir || !path.isAbsolute(s.outputDir) || /^[\\/]{2}/.test(s.outputDir)) {
      s.outputDir = app.getPath('downloads');
    }
  }
  settings = s;
  rememberOutputDir(s.outputDir);
  return s;
}

function persistSettings() {
  try {
    settings = settingsLib.saveSettings(settingsFile, settings);
  } catch (e) {
    if (logger) logger.warn('settings:', e && e.message);
    throw new AppError('SETTINGS_WRITE',
      'Não deu pra salvar as configurações. Valem só agora.');
  }
  return settings;
}

// ---------- licença (ativação: 1 chave = 1 PC) ----------
// O token fica criptografado com safeStorage (DPAPI no Windows) em
// userData/license.json; a chave nunca é guardada. A trava de verdade
// fica aqui no processo principal (assertLicensed nas operações de
// valor) — a tela de ativação é só a parte visível.
let licenseManager = null;
let licenseDevicePromise = null;

function getLicenseDevice() {
  if (!licenseDevicePromise) {
    licenseDevicePromise = (async () => {
      let fingerprint = null;
      if (process.platform === 'win32') {
        // MachineGuid: estável por instalação do Windows, leitura sem
        // administrador. Só o hash dele sai do PC (lib/license.js).
        // Caminho absoluto sempre: 'reg.exe' solto resolveria pelo
        // PATH e um executável plantado numa pasta do PATH rodaria
        // no lugar do reg do Windows.
        const regExe = 'C:\\Windows\\System32\\reg.exe';
        const out = await new Promise((resolve) => {
          if (!fs.existsSync(regExe)) return resolve('');
          execFile(regExe,
            ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'],
            { timeout: 5000, maxBuffer: 64 * 1024, windowsHide: true },
            (err, stdout) => resolve(err ? '' : String(stdout || '')));
        });
        fingerprint = licenseLib.fingerprintFromMachineGuid(
          licenseLib.parseMachineGuidRegOutput(out));
      }
      if (!fingerprint) {
        // Fora do Windows (desenvolvimento) ou GUID ilegível: id
        // aleatório persistido em userData (lib/license.js). Nada de
        // hostname/usuário: adivinhável e colide entre PCs iguais.
        const fallbackId = licenseLib.loadOrCreateFallbackDeviceId(
          path.join(app.getPath('userData'), 'device-id.json'));
        if (!fallbackId) {
          // 🔒 Sem identidade própria, NUNCA um fingerprint constante
          // de plataforma: ele seria igual em todo PC nessa situação,
          // a chave amarraria nesse valor compartilhado e ativaria
          // em qualquer outro PC igual. Falhar fechado e explicar.
          throw new AppError('LICENSE_DEVICE',
            'Não consegui identificar este computador pra licença. Fecha e abre o ZYPA; se seguir, reinstala.');
        }
        fingerprint = licenseLib.fingerprintFromRawId('fallback-id:' + fallbackId);
      }
      const platformLabel = process.platform === 'win32' ? 'Windows' : process.platform;
      const deviceLabel = (platformLabel + ' ' + os.release() + ' · ' + process.arch).slice(0, 120);
      return { fingerprint, deviceLabel };
    })().catch((e) => {
      // Falha não fica cacheada: a próxima tentativa relê o PC.
      licenseDevicePromise = null;
      throw e;
    });
  }
  return licenseDevicePromise;
}

// Rede da licença via net.request (proxy/certificados do sistema).
// Redirect não é seguido: a URL configurada é a final; 3xx vira erro
// claro do servidor. Corpo de resposta com teto; nada de chave/token em log.
function licenseFetch(url, { method = 'GET', body = null, timeoutMs = 10000 } = {}) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (fn, v) => { if (!settled) { settled = true; clearTimeout(timer); fn(v); } };
    let req;
    try {
      req = net.request({ method, url, redirect: 'manual' });
    } catch (e) {
      return reject(e);
    }
    const timer = setTimeout(() => {
      try { req.abort(); } catch {}
      const e = new Error('timeout');
      e.code = 'ZYPA_TIMEOUT';
      done(reject, e);
    }, timeoutMs);
    req.setHeader('Accept', 'application/json');
    req.setHeader('User-Agent', 'ZYPA/' + (ownVersion || '1') + ' (licenca)');
    let payload = null;
    if (body != null) {
      payload = JSON.stringify(body);
      req.setHeader('Content-Type', 'application/json');
      req.setHeader('Content-Length', Buffer.byteLength(payload));
    }
    req.on('response', (res) => {
      const chunks = [];
      let size = 0;
      res.on('data', (chunk) => {
        size += chunk.length;
        if (size > 64 * 1024) {
          try { req.abort(); } catch {}
          const e = new Error('resposta grande demais');
          e.code = 'ZYPA_RESPONSE_TOO_LARGE';
          done(reject, e);
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => {
        let data = null;
        try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {}
        done(resolve, { status: res.statusCode || 0, data });
      });
      res.on('error', (e) => done(reject, e));
    });
    req.on('error', (e) => done(reject, e));
    req.on('abort', () => {
      const e = new Error('abortado');
      e.code = 'ZYPA_ABORTED';
      done(reject, e);
    });
    if (payload != null) req.write(payload);
    req.end();
  });
}

function getLicenseManager() {
  if (licenseManager) return licenseManager;
  const { url } = licenseLib.resolveServerUrl({
    configUrl: licenseConfig.LICENSE_SERVER_URL,
    envUrl: process.env.ZYPA_LICENSE_URL,
    isPackaged: app.isPackaged
  });
  licenseManager = licenseLib.createLicenseManager({
    file: path.join(app.getPath('userData'), 'license.json'),
    cipher: {
      available: () => { try { return safeStorage.isEncryptionAvailable(); } catch { return false; } },
      encrypt: (plain) => safeStorage.encryptString(plain),
      decrypt: (buf) => safeStorage.decryptString(buf)
    },
    fetchImpl: licenseFetch,
    getDevice: getLicenseDevice,
    serverUrl: url,
    pinnedPublicKeyPem: licenseConfig.LICENSE_PUBLIC_KEY_PEM,
    logger: {
      info: (...a) => { if (logger) logger.info(...a); },
      warn: (...a) => { if (logger) logger.warn(...a); },
      error: (...a) => { if (logger) logger.error(...a); }
    }
  });
  return licenseManager;
}

async function assertLicensed() {
  await getLicenseManager().assertActive();
}

function createWindow() {
  const dark = nativeTheme.shouldUseDarkColors;
  const icon = path.join(__dirname, 'assets', dark ? 'icon-dark.ico' : 'icon-light.ico');
  mainWindow = new BrowserWindow({
    width: 1080,
    height: 780,
    minWidth: 940,
    minHeight: 660,
    title: ownVersion ? 'ZYPA v' + ownVersion : 'ZYPA',
    backgroundColor: dark ? '#000000' : '#ffffff',
    autoHideMenuBar: true,
    icon,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      experimentalFeatures: false,
      devTools: !app.isPackaged,
      spellcheck: false,
      navigateOnDragDrop: false
    }
  });

  mainWindow.setMenuBarVisibility(false);
  mainWindow.once('ready-to-show', () => { if (mainWindow) mainWindow.show(); });
  mainWindow.on('closed', () => { mainWindow = null; });
  // fechar no meio da fila pede confirmação (onda-02); fila fica salva
  mainWindow.on('close', (event) => {
    if (closeConfirmed || quitting) return;
    const busy = !!(activeProcess || analyzeProcess || downloadStarting || analyzeActive || binOpActive || queueBusy.running);
    if (!busy) return;
    event.preventDefault();
    if (closeDialogOpen) return;
    closeDialogOpen = true;
    dialog.showMessageBox(mainWindow, {
      type: 'question',
      buttons: ['Continuar baixando', 'Fechar e cancelar'],
      defaultId: 0,
      cancelId: 0,
      title: 'ZYPA',
      message: 'Tem download rodando.',
      detail: 'Fechar cancela este download. A fila fica salva.'
    }).then((r) => {
      if (r.response === 1) {
        closeConfirmed = true;
        cancelActive();
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close();
      }
    }).catch(() => {}).finally(() => { closeDialogOpen = false; });
  });
  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (app.isPackaged && (input.key === 'F12' || (input.control && input.shift && String(input.key).toLowerCase() === 'i'))) {
      event.preventDefault();
      return;
    }
    // zoom de acessibilidade (Ctrl + / - / 0), 80%..150%
    if (input.control && input.type === 'keyDown' && mainWindow && !mainWindow.isDestroyed()) {
      const wc = mainWindow.webContents;
      const z = wc.getZoomFactor();
      if (input.key === '=' || input.key === '+') { wc.setZoomFactor(Math.min(1.5, z + 0.1)); event.preventDefault(); }
      else if (input.key === '-') { wc.setZoomFactor(Math.max(0.8, z - 0.1)); event.preventDefault(); }
      else if (input.key === '0') { wc.setZoomFactor(1); event.preventDefault(); }
    }
  });
  // Menu de contexto nativo (botão direito): recortar/copiar/colar/
  // selecionar tudo nos campos de texto — colar vários links de uma vez
  // no campo de lote funciona por aqui e pelo Ctrl+V.
  mainWindow.webContents.on('context-menu', (_event, params) => {
    const flags = params.editFlags || {};
    const items = [];
    if (params.isEditable) {
      items.push(
        { label: 'Recortar', role: 'cut', enabled: !!flags.canCut },
        { label: 'Copiar', role: 'copy', enabled: !!flags.canCopy },
        { label: 'Colar', role: 'paste', enabled: flags.canPaste !== false },
        { type: 'separator' },
        { label: 'Selecionar tudo', role: 'selectAll', enabled: flags.canSelectAll !== false }
      );
    } else if (params.selectionText) {
      items.push({ label: 'Copiar', role: 'copy', enabled: true });
    }
    if (items.length) Menu.buildFromTemplate(items).popup({ window: mainWindow });
  });
  mainWindow.webContents.on('render-process-gone', (_e, details) => {
    const reason = details && details.reason;
    if (logger) logger.error('render-process-gone', reason);
    if (reason === 'clean-exit' || quitting) return;
    // renderer morto: recarrega (fila persistida volta), com teto anti-loop
    const now = Date.now();
    rendererReloads = rendererReloads.filter((t) => now - t < 60000);
    if (rendererReloads.length >= 3) {
      try { dialog.showErrorBox('ZYPA', 'A interface travou repetidamente. Feche e abra o ZYPA de novo — sua fila está salva.'); } catch {}
      return;
    }
    rendererReloads.push(now);
    // Renderer morto não deixa download órfão rodando sem dono: cancela o
    // processo atual (a fila persistida volta como queued no reload).
    cancelActive();
    queueBusy = { running: false, pending: 0 }; // renderer novo reenvia o estado
    setTimeout(() => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        try { mainWindow.webContents.reload(); } catch {}
      }
    }, 500);
  });
  mainWindow.loadURL(`${APP_SCHEME}://${APP_HOST}/index.html`).catch((e) => {
    if (logger) logger.error('loadURL', (e && e.message) || e);
    setTimeout(() => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.loadURL(`${APP_SCHEME}://${APP_HOST}/index.html`).catch(() => {});
      }
    }, 800);
  });
}

function updateWindowIcon() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try {
    const dark = nativeTheme.shouldUseDarkColors;
    const p = path.join(__dirname, 'assets', dark ? 'icon-dark.ico' : 'icon-light.ico');
    if (fs.existsSync(p)) mainWindow.setIcon(p);
  } catch {}
}

function applySecurity() {
  // Tudo negado, com UMA exceção: clipboard-read da própria interface
  // (zypa://app), que é o fallback navigator.clipboard.readText() do
  // botão Colar — antes ele nascia morto aqui e a falha virava o aviso
  // mentiroso de "área vazia". Outra origem/permissão continua negada.
  session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => {
    let requestingUrl = details && typeof details.requestingUrl === 'string' ? details.requestingUrl : '';
    if (!requestingUrl && wc) {
      try { requestingUrl = wc.getURL(); } catch { requestingUrl = ''; }
    }
    callback(isClipboardReadAllowed(permission, requestingUrl));
  });
  session.defaultSession.setPermissionCheckHandler((_wc, permission, requestingOrigin) =>
    isClipboardReadAllowed(permission, requestingOrigin));
  session.defaultSession.setDevicePermissionHandler(() => false);

  app.on('web-contents-created', (_event, contents) => {
    contents.on('will-navigate', (event) => event.preventDefault());
    contents.on('will-redirect', (event) => event.preventDefault());
    contents.on('will-attach-webview', (event) => event.preventDefault());
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  });
}

async function getDownloadPaths() {
  const yt = await binaries.resolveExeVerified('yt-dlp.exe');
  if (yt.source === 'ausente' || !fs.existsSync(yt.path)) {
    throw new AppError('DEPS_MISSING', 'O yt-dlp não está disponível. Reinstale o ZYPA.');
  }
  const ff = await binaries.resolveExeVerified('ffmpeg.exe');
  if (ff.source === 'ausente' || !fs.existsSync(ff.path)) {
    throw new AppError('DEPS_MISSING', 'O ffmpeg não está disponível. Reinstale o ZYPA.');
  }
  return { ytPath: yt.path, ffmpegDir: path.dirname(ff.path) };
}

function pushProgress(data) {
  send('download-progress', data);
}

// Se o kill falhar (taskkill negado, filho preso), o 'close' pode nunca
// vir e o BUSY fica eterno. Depois de cancelar/expirar, dá uma graça e
// então força o desfecho: a operação termina como cancelada/timeout.
const KILL_GRACE_MS = 8000;
function armKillWatchdog(current, settle) {
  if (current.killWatchdog) return;
  current.killWatchdog = setTimeout(() => settle(), KILL_GRACE_MS);
  if (current.killWatchdog.unref) current.killWatchdog.unref();
}
function clearKillWatchdog(current) {
  if (current.killWatchdog) { clearTimeout(current.killWatchdog); current.killWatchdog = null; }
}

async function runDownloadAttempt(args, ytPath, mode) {
  return new Promise((resolve, reject) => {
    const tracker = ytdlp.createProgressTracker(mode);
    const current = { child: null, canceled: false, timedOut: false, logs: [], file: '' };
    const pushLog = (t) => {
      current.logs.push(t.slice(0, 4096));
      if (current.logs.length > 240) current.logs.shift();
    };
    let child;
    try {
      child = spawnManaged(ytPath, args, {
        onStdout: (s) => {
          for (const line of s.split(/\r?\n/)) {
            const t = line.trim().slice(0, 4096);
            if (!t) continue;
            pushLog(t);
            const f = ytdlp.parseFileLine(t);
            if (f) current.file = f;
            const phase = tracker.onLine(t);
            if (phase) pushProgress(phase);
            const p = ytdlp.parseProgressLine(t);
            if (p) pushProgress(tracker.onProgress(p));
          }
        },
        onStderr: (s) => {
          for (const line of s.split(/\r?\n/)) {
            const t = line.trim().slice(0, 4096);
            if (!t) continue;
            pushLog(t);
            const phase = tracker.onLine(t);
            if (phase) pushProgress(phase);
            const p = ytdlp.parseProgressLine(t);
            if (p) pushProgress(tracker.onProgress(p));
          }
        }
      });
    } catch {
      return reject(new AppError('DOWNLOAD_START', 'Não foi possível iniciar o download.'));
    }
    current.child = child;
    activeProcess = current;
    let settled = false;
    const settle = (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearKillWatchdog(current);
      if (activeProcess === current) activeProcess = null;
      if (current.canceled) return reject(new AppError('CANCELED', 'Download cancelado.'));
      if (current.timedOut) return reject(new AppError('DOWNLOAD_TIMEOUT', 'O download demorou demais e foi interrompido.'));
      resolve({ code, logs: current.logs, file: current.file });
    };
    current.forceSettle = () => settle(-1);
    if (pendingCancel) { // cancelou enquanto preparava: mata já
      current.canceled = true;
      killTree(child);
      armKillWatchdog(current, current.forceSettle);
    }
    const timer = setTimeout(() => {
      current.timedOut = true;
      killTree(child);
      armKillWatchdog(current, current.forceSettle);
    }, DOWNLOAD_TIMEOUT_MS);

    child.on('error', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearKillWatchdog(current);
      if (activeProcess === current) activeProcess = null;
      reject(new AppError('DOWNLOAD_START', 'Não foi possível iniciar o download.'));
    });
    child.on('close', (code) => settle(code));
  });
}

function findFinalFile(candidate, folder, base, mode, startedAt, preExisting) {
  return ytdlp.validateDownloadedFile(
    { candidate, folder, base, mode, startedAt, preExisting }, fs);
}

/** Só vídeo individual: playlist/canal/busca são recusados (core-04). */
function assertVideoUrl(raw) {
  const url = security.assertYouTubeUrl(raw);
  const u = new URL(url);
  const seg = u.pathname.split('/').filter(Boolean);
  const idFromPath = ['shorts', 'embed', 'live', 'v', 'clip'].some((m) => {
    const i = seg.indexOf(m);
    return i >= 0 && !!seg[i + 1];
  });
  const hasId = !!u.searchParams.get('v') || idFromPath ||
    /(^|\.)youtu\.be$/i.test(u.hostname) && !!seg[0];
  if (!hasId) {
    throw new AppError('PLAYLIST',
      'Isso é playlist/canal. Cola o link do vídeo.');
  }
  // list/index nunca acompanham o vídeo (não baixa a playlist de carona)
  const keep = new URLSearchParams();
  for (const k of ['v', 't', 'start']) {
    if (u.searchParams.has(k)) keep.set(k, u.searchParams.get(k));
  }
  u.search = keep.toString() ? '?' + keep.toString() : '';
  return u.toString();
}

function freeBytes(folder) {
  try {
    const st = fs.statfsSync(folder);
    const free = Number(st.bavail) * Number(st.bsize);
    return Number.isFinite(free) && free >= 0 ? free : null;
  } catch {
    return null; // desconhecido != disco cheio (0 medido rejeita na admissao)
  }
}

function fmtGB(bytes) {
  return (bytes / 1073741824).toFixed(1).replace('.', ',') + ' GB';
}

// Extensão final garantida: se o yt-dlp entregar .mpeg/.m4a/.webm num pedido
// MP3 (ou .mkv/.webm num MP4), converte de verdade com o ffmpeg embutido
// (libmp3lame no kbps escolhido / remux p/ mp4) — nunca só renomeia.
async function ensureFinalExtension(file, mode, audioQuality, ffmpegDir) {
  const want = mode === 'mp3' ? '.mp3' : '.mp4';
  if (path.extname(file).toLowerCase() === want) return { file, warning: '' };
  const base = file.slice(0, file.length - path.extname(file).length);
  // destino livre sem sobrescrever: nome.ext, nome (1).ext, ...
  let dest = base + want;
  for (let i = 1; fs.existsSync(dest) || (() => { try { fs.lstatSync(dest); return true; } catch { return false; } })(); i++) {
    dest = `${base} (${i})${want}`;
    if (i > 999) return { file, warning: conversionWarning(file, want) };
  }
  const ffmpeg = path.join(ffmpegDir, 'ffmpeg.exe');
  const kbps = String(audioQuality || '192K').replace(/K$/i, 'k');
  // MP4: tenta remux (-c copy) e, se o codec de origem não couber em MP4
  // (VP9/Opus de .webm/.mkv gerava arquivo que não abre), transcodifica
  // para H.264+AAC de verdade em vez de entregar MP4 incompatível.
  const attempts = mode === 'mp3'
    ? [['-nostdin', '-v', 'error', '-i', file, '-vn', '-codec:a', 'libmp3lame', '-b:a', kbps, '-y']]
    : [
        ['-nostdin', '-v', 'error', '-i', file, '-c', 'copy', '-movflags', '+faststart', '-y'],
        ['-nostdin', '-v', 'error', '-i', file, '-c:v', 'libx264', '-preset', 'veryfast',
         '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', '-y']
      ];
  for (const args of attempts) {
    const tmp = dest + '.convertendo-' + process.pid + want;
    const current = { child: null, canceled: false, timedOut: false };
    const code = await new Promise((resolve) => {
      let child;
      let settled = false;
      const settle = (c) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        clearKillWatchdog(current);
        if (activeProcess === current) activeProcess = null;
        resolve(c);
      };
      current.forceSettle = () => settle(-1);
      try { child = spawnManaged(ffmpeg, [...args, tmp], {}); } catch { return resolve(-1); }
      current.child = child;
      activeProcess = current; // conversão é cancelável como o download
      if (pendingCancel) {
        current.canceled = true;
        killTree(child);
        armKillWatchdog(current, current.forceSettle);
      }
      const timer = setTimeout(() => {
        current.timedOut = true;
        killTree(child);
        armKillWatchdog(current, current.forceSettle);
      }, 30 * 60 * 1000);
      child.on('error', () => settle(-1));
      child.on('close', (c) => settle(c));
    });
    if (current.canceled) {
      try { fs.rmSync(tmp, { force: true }); } catch {}
      throw new AppError('CANCELED', 'Download cancelado.');
    }
    let ok = false;
    try { ok = code === 0 && fs.statSync(tmp).size > 0; } catch { ok = false; }
    if (!ok) { try { fs.rmSync(tmp, { force: true }); } catch {} continue; }
    try {
      fs.renameSync(tmp, dest); // dest estava livre; rename não sobrescreve no Windows
    } catch {
      try { fs.rmSync(tmp, { force: true }); } catch {}
      continue;
    }
    try { fs.rmSync(file, { force: true }); } catch {}
    return { file: dest, warning: '' };
  }
  // Conversão falhou: NÃO reporta sucesso limpo — o arquivo fica com a
  // extensão original e o renderer avisa o usuário (warning).
  return { file, warning: conversionWarning(file, want) };
}

function conversionWarning(file, want) {
  return `Baixou, mas não consegui converter para ${want}: o arquivo ficou como ` +
    `${path.basename(file)} e pode não abrir em todos os players.`;
}

async function startDownload(payload) {
  await assertLicensed();
  // trava SÍNCRONA antes de qualquer await (core-07): duas chamadas
  // simultâneas não passam mais as duas pelo BUSY.
  if (activeProcess || downloadStarting) {
    throw new AppError('BUSY', 'Já existe um download em andamento. Aguarde ou cancele.');
  }
  if (analyzeActive || binOpActive) {
    throw new AppError('BUSY', 'Aguarde a operação atual terminar.');
  }
  if (pendingCancel && Date.now() - pendingCancelAt < 500) {
    pendingCancel = false;
    throw new AppError('CANCELED', 'Download cancelado.');
  }
  downloadStarting = true;
  pendingCancel = false;
  try {
    const opts = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
    const url = assertVideoUrl(opts.url);
    const merged = settingsLib.mergeSettings(settings, {
      mode: opts.mode,
      quality: opts.quality,
      audioQuality: opts.audioQuality
    });
    settings = { ...settings, ...merged };
    try { persistSettings(); } catch { /* download segue; settings valem na sessao */ }
    let folder = security.normalizeOutputDir(settings.outputDir, fs);
    // lote com pasta congelada (F-09): trocar a pasta no meio não divide o
    // lote — ele termina na pasta do início e a nova vale p/ o próximo.
    // Só aceita pasta que já foi destino legítimo (diálogo/padrão); caminho
    // arbitrário do renderer nunca vira destino.
    if (typeof opts.expectedFolder === 'string' && opts.expectedFolder &&
        path.resolve(opts.expectedFolder) !== path.resolve(folder)) {
      if (knownOutputDirs.has(dirKey(opts.expectedFolder))) {
        folder = security.normalizeOutputDir(opts.expectedFolder, fs);
      } else {
        throw new AppError('FOLDER_CHANGED',
          'A pasta mudou no meio do lote. Pausei pra não dividir os arquivos.');
      }
    }
    const { ytPath, ffmpegDir } = await getDownloadPaths();
    if (pendingCancel) throw new AppError('CANCELED', 'Download cancelado.');

    const job = { mode: settings.mode, quality: settings.quality, audioQuality: settings.audioQuality };
    const ext = job.mode === 'mp3' ? 'mp3' : 'mp4';
    // nome: sanitiza, limpa surrogate órfão, cabe no caminho e NÃO colide
    // com arquivo existente — vira "nome (1).ext" (F-07)
    const requested = ytdlp.cleanLoneSurrogates(
      security.sanitizeFilename(typeof opts.filename === 'string' ? opts.filename.slice(0, 300) : 'zypa-video'));
    const fitted = ytdlp.fitBaseName(folder, requested, ext);
    if (!fitted) {
      throw new AppError('DL_PATH_TOO_LONG',
        'A pasta de destino é longa demais para o Windows. Escolha uma pasta mais curta (ex.: C:\\Downloads).');
    }
    const existsOnDisk = (name) => {
      try { fs.lstatSync(path.join(folder, name)); return true; } catch { return false; }
    };
    const safe = ytdlp.uniqueBaseName(fitted, existsOnDisk);
    const renamed = safe !== fitted;

    // admissão por capacidade (core-05/onda2-02): espaço livre x pico
    // estimado (MP4 funde vídeo+áudio: pico ~2,1x o final)
    const free = freeBytes(folder);
    if (free === 0) {
      throw new AppError('DL_DISK_SPACE',
        'Disco cheio na pasta de destino. Libere espaço ou escolha outra pasta.');
    }
    const estimated = Number.isFinite(Number(opts.estimatedBytes)) && Number(opts.estimatedBytes) > 0
      ? Math.min(Number(opts.estimatedBytes), 2 ** 41) : 0;
    if (free != null && free > 0) {
      const need = estimated
        ? estimated * (settings.mode === 'mp3' ? 1.3 : 2.1) + 50 * 1048576
        : 200 * 1048576;
      if (free < need) {
        throw new AppError('DL_DISK_SPACE',
          `Espaço insuficiente na pasta de destino: livres ${fmtGB(free)}` +
          (estimated ? `, este download precisa de ~${fmtGB(need)} no pico.` : '.') +
          ' Libere espaço ou escolha outra pasta.');
      }
    }
    const maxFilesizeBytes = free != null && free > 0 ? Math.floor(free * 0.85) : 0;

    const buildArgs = (full) => ytdlp.buildDownloadArgs({
      url,
      mode: job.mode,
      quality: job.quality,
      audioQuality: job.audioQuality,
      filename: safe,
      folder,
      ffmpegDir,
      full,
      maxFilesizeBytes
    });
    const startedAt = Date.now();
    const preExisting = ytdlp.snapshotHomonyms(folder, safe, fs);

    const finish = async (result) => {
      let file = findFinalFile(result.file, folder, safe, job.mode, startedAt, preExisting);
      if (!file) {
        const cls = ytdlp.classifyDownloadError(result.logs.join('\n'), result.code);
        if (cls.class === 'live') throw new AppError('DL_LIVE', cls.message);
        throw new AppError('DOWNLOAD_NO_FILE',
          'Baixou, mas não achei o arquivo na pasta. Confere o destino.');
      }
      const converted = await ensureFinalExtension(file, job.mode, job.audioQuality, ffmpegDir);
      file = converted.file;
      lastOutputFile = file;
      pushProgress({ pct: 100, speed: '—', eta: '—', status: converted.warning ? 'concluído com aviso' : 'concluído' });
      return { file, renamed, savedAs: path.basename(file), warning: converted.warning || '' };
    };

    let result = await runDownloadAttempt(buildArgs(true), ytPath, job.mode);
    if (result.code === 0) return await finish(result);

    const cls = ytdlp.classifyDownloadError(result.logs.join('\n'), result.code);
    if (cls.class === 'ffmpeg' || cls.class === 'format') {
      pushProgress({ pct: 50, speed: '—', eta: '—', status: cls.class === 'ffmpeg' ? 'tentando sem capa' : 'tentando formato alternativo' });
      const second = await runDownloadAttempt(buildArgs(false), ytPath, job.mode);
      if (second.code === 0) return await finish(second);
      const cls2 = ytdlp.classifyDownloadError(second.logs.join('\n'), second.code);
      throw new AppError('DL_' + cls2.class.toUpperCase().replace(/-/g, '_'), cls2.message, cls2.details);
    }
    // código DL_<CLASSE>: renderer decide retry/circuit sem reler texto
    throw new AppError('DL_' + cls.class.toUpperCase().replace(/-/g, '_'), cls.message, cls.details);
  } finally {
    downloadStarting = false;
    pendingCancel = false;
  }
}

function cancelActive() {
  let acted = false;
  if (activeProcess) {
    activeProcess.canceled = true;
    killTree(activeProcess.child);
    if (activeProcess.forceSettle) armKillWatchdog(activeProcess, activeProcess.forceSettle);
    acted = true;
  }
  if (analyzeProcess) {
    analyzeProcess.canceled = true;
    killTree(analyzeProcess.child);
    if (analyzeProcess.forceSettle) armKillWatchdog(analyzeProcess, analyzeProcess.forceSettle);
    acted = true;
  }
  if ((downloadStarting || analyzeActive) && !activeProcess && !analyzeProcess) {
    // Só arma o cancelamento pendente se o processo ainda NÃO nasceu.
    // Armar com processo vivo envenenava a operação seguinte: o clique
    // era consumido por quem não era o alvo (análise cancelada matava o
    // próximo download/análise).
    pendingCancel = true;
    pendingCancelAt = Date.now();
    acted = true;
  }
  // Sem operação ativa/nascendo: NÃO arma cancelamento futuro — ele
  // cancelaria o próximo item/análise, que não era o alvo do clique.
  return acted;
}

let instanceHandoffDone = false;
function relaunchIntoNewerInstance(execPath, incomingVersion) {
  if (instanceHandoffDone) return;
  instanceHandoffDone = true;
  if (logger) {
    logger.info('second-instance: relançando na versão nova',
      'atual=' + (ownVersion || '?'), 'nova=' + (incomingVersion || '?'));
  }
  closeConfirmed = true; // fila persistida volta na instância nova
  try {
    // Sem repassar argv da segunda abertura (flags não são confiáveis).
    app.relaunch({ execPath, args: ['--relaunched-after-update'] });
  } catch (e) {
    if (logger) logger.error('second-instance relaunch', (e && e.message) || e);
    instanceHandoffDone = false;
    return;
  }
  app.quit();
}

function boot() {
  if (!singleInstanceOk) return; // lock global já pedido no topo
  app.on('second-instance', (_event, argv, _workingDirectory, additionalData) => {
    const busy = !!(activeProcess || analyzeProcess || downloadStarting ||
      analyzeActive || binOpActive || queueBusy.running);
    const decision = decideSecondInstance({
      currentVersion: ownVersion,
      currentExecPath: process.execPath,
      argv,
      additionalData,
      busy
    });
    if (decision.action !== 'focus' && app.isPackaged && decision.execPath &&
        fs.existsSync(decision.execPath)) {
      if (decision.action === 'relaunch') {
        relaunchIntoNewerInstance(decision.execPath, decision.incomingVersion);
        return;
      }
      // Download/análise rodando: não mata o trabalho sem perguntar.
      if (mainWindow && !mainWindow.isDestroyed()) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
        dialog.showMessageBox(mainWindow, {
          type: 'question',
          buttons: ['Continuar aqui', 'Reiniciar na nova'],
          defaultId: 0,
          cancelId: 0,
          title: 'ZYPA',
          message: 'Você abriu a versão nova, mas esta ainda tá trabalhando.',
          detail: 'Reiniciar cancela o que tá rodando. A fila fica salva.'
        }).then((r) => {
          if (r.response === 1) {
            relaunchIntoNewerInstance(decision.execPath, decision.incomingVersion);
          }
        }).catch(() => {});
        return;
      }
    }
    if (!mainWindow) {
      if (app.isReady()) createWindow();
      return;
    }
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });

  app.whenReady().then(() => {
    logger = createLogger(path.join(app.getPath('userData'), 'logs'));
    settingsFile = path.join(app.getPath('userData'), 'settings.json');
    settings = settingsLib.loadSettings(settingsFile, { ...settingsLib.DEFAULTS, outputDir: app.getPath('downloads') });
    validSettings();

    Menu.setApplicationMenu(null);
    protocol.handle(APP_SCHEME, serveAppFile);
    applySecurity();
    createWindow();

    nativeTheme.on('updated', () => {
      updateWindowIcon();
      send('system-theme-changed', nativeTheme.shouldUseDarkColors ? 'dark' : 'light');
    });

    updater.scheduleSilentCheck(mainWindow, logger);

    // Licença: grava o avanço do relógio-âncora e revalida a cada 6h —
    // bloqueio pega mesmo com o app aberto o dia inteiro. Download em
    // andamento não é morto; a trava vale para a próxima operação e a
    // tela de ativação aparece por cima.
    const lm = getLicenseManager();
    const touchTimer = setInterval(() => { try { lm.touch(); } catch {} }, 60 * 1000);
    if (touchTimer.unref) touchTimer.unref();
    const revalidateTimer = setInterval(async () => {
      try {
        const st = await lm.validateOnline(10000);
        if (st && st.state !== 'needs-activation') send('license-changed', st);
      } catch {}
    }, 6 * 60 * 60 * 1000);
    if (revalidateTimer.unref) revalidateTimer.unref();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  }).catch((e) => {
    try { dialog.showErrorBox('ZYPA', 'Não foi possível iniciar o aplicativo.'); } catch {}
    app.quit();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('before-quit', () => {
    quitting = true;
    if (activeProcess) activeProcess.canceled = true;
    if (analyzeProcess) analyzeProcess.canceled = true;
    killAllChildren();
  });

  process.on('uncaughtException', (e) => {
    if (logger) logger.error('uncaught', (e && e.stack) || e);
    if (!quitting) {
      quitting = true;
      try { dialog.showErrorBox('ZYPA', 'Algo deu errado. O ZYPA vai fechar.'); } catch {}
      app.quit();
    }
  });
  process.on('unhandledRejection', (e) => {
    if (logger) logger.error('unhandled', (e && e.stack) || e);
  });

  // ---------- IPC ----------
  handle('get-app-info', async () => ({
    version: app.getVersion(),
    electron: process.versions.electron,
    platform: process.platform,
    arch: process.arch,
    isPackaged: app.isPackaged,
    updateConfigured: updater.isUpdateConfigured(),
    // Caminho do log exposto no app (diagnóstico do Colar mostra e
    // copia); é só o caminho, nenhum conteúdo de log/clipboard.
    logPath: (logger && logger.file) ||
      path.join(app.getPath('userData'), 'logs', 'zypa.log'),
    logDir: (logger && logger.dir) || path.join(app.getPath('userData'), 'logs')
  }));

  handle('get-settings', async () => validSettings());

  handle('set-settings', async (_e, patch) => {
    // outputDir não entra por IPC (só select-folder); NÃO revalidar a
    // pasta já configurada aqui — HD externo temporariamente fora fazia
    // até trocar a qualidade falhar. Quem for usar a pasta valida.
    settings = settingsLib.mergeSettings(settings, patch);
    return persistSettings();
  });

  handle('select-folder', async () => {
    const r = await dialog.showOpenDialog(mainWindow, {
      title: 'ZYPA — Escolher onde salvar',
      defaultPath: settings.outputDir || app.getPath('downloads'),
      properties: ['openDirectory', 'createDirectory']
    });
    if (r.canceled || !r.filePaths[0]) return null;
    const folder = security.normalizeOutputDir(r.filePaths[0], fs);
    rememberOutputDir(folder);
    settings = { ...settings, outputDir: folder };
    try { persistSettings(); } catch { /* pasta vale na sessao */ }
    return folder;
  });

  // Checks serializados: chamadas simultâneas compartilham a MESMA
  // verificação em vez de disparar probes concorrentes nos binários.
  let depsCheckInFlight = null;
  handle('check-dependencies', async () => {
    if (!depsCheckInFlight) {
      depsCheckInFlight = Promise.resolve()
        .then(() => binaries.checkDependencies())
        .finally(() => { depsCheckInFlight = null; });
    }
    return depsCheckInFlight;
  });

  handle('install-ytdlp', async () => {
    await assertLicensed();
    if (activeProcess || downloadStarting || analyzeActive || binOpActive || queueBusy.running) throw new AppError('BUSY', 'Aguarde a operação atual terminar.');
    binOpActive = true;
    try { return await binaries.installYtDlp((p) => send('install-progress', {
      tool: 'yt-dlp',
      done: p.done,
      total: p.total,
      pct: p.total ? Math.round((p.done / p.total) * 100) : 0
    })); } finally { binOpActive = false; }
  });

  handle('install-ffmpeg', async () => {
    await assertLicensed();
    if (activeProcess || downloadStarting || analyzeActive || binOpActive || queueBusy.running) throw new AppError('BUSY', 'Aguarde a operação atual terminar.');
    binOpActive = true;
    try { return await binaries.installFfmpeg((p) => send('install-progress', {
      tool: 'ffmpeg',
      done: p.done,
      total: p.total,
      pct: p.total ? Math.round((p.done / p.total) * 100) : 0,
      phase: p.phase
    })); } finally { binOpActive = false; }
  });

  handle('update-ytdlp', async () => {
    await assertLicensed();
    if (activeProcess || downloadStarting || analyzeActive || binOpActive || queueBusy.running) throw new AppError('BUSY', 'Aguarde a operação atual terminar.');
    binOpActive = true;
    try { return await binaries.updateYtDlp((p) => send('install-progress', {
      tool: 'yt-dlp',
      done: p.done,
      total: p.total,
      pct: p.total ? Math.round((p.done / p.total) * 100) : 0
    })); } finally { binOpActive = false; }
  });

  handle('analyze-url', async (_e, rawUrl) => {
    await assertLicensed();
    // 🔒 Uma análise por vez; processo rastreado e cancelável (F-01).
    if (analyzeActive || binOpActive || activeProcess || downloadStarting) {
      throw new AppError('BUSY', 'Já existe uma operação em andamento. Aguarde.');
    }
    if (pendingCancel && Date.now() - pendingCancelAt < 500) {
      pendingCancel = false;
      throw new AppError('CANCELED', 'Análise cancelada.');
    }
    analyzeActive = true;
    pendingCancel = false;
    try {
      const url = assertVideoUrl(rawUrl);
      const yt = await binaries.resolveExeVerified('yt-dlp.exe');
      if (yt.source === 'ausente' || !fs.existsSync(yt.path)) {
        throw new AppError('DEPS_MISSING', 'O yt-dlp não está disponível. Reinstale o ZYPA.');
      }
      if (pendingCancel) throw new AppError('CANCELED', 'Análise cancelada.');
      const r = await new Promise((resolve, reject) => {
        let out = '';
        let err = '';
        let overflowed = false;
        let child;
        const current = { child: null, canceled: false, timedOut: false };
        try {
          child = spawnManaged(yt.path, ytdlp.buildAnalyzeArgs(url), {
            onStdout: (chunk) => {
              if (overflowed) return;
              out += chunk;
              if (out.length > 24 * 1024 * 1024) { overflowed = true; out = ''; killTree(child); }
            },
            onStderr: (chunk) => { err = (err + chunk).slice(-64 * 1024); }
          });
        } catch {
          return reject(new AppError('ANALYZE_START', 'Não foi possível iniciar a análise.'));
        }
        current.child = child;
        analyzeProcess = current;
        let settled = false;
        const settle = (code) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          clearKillWatchdog(current);
          if (analyzeProcess === current) analyzeProcess = null;
          if (current.canceled) return reject(new AppError('CANCELED', 'Análise cancelada.'));
          resolve({ code, out, err, timedOut: current.timedOut, overflowed });
        };
        current.forceSettle = () => settle(-1);
        if (pendingCancel) {
          current.canceled = true;
          killTree(child);
          armKillWatchdog(current, current.forceSettle);
        }
        const timer = setTimeout(() => {
          current.timedOut = true;
          killTree(child);
          armKillWatchdog(current, current.forceSettle);
        }, ANALYZE_TIMEOUT_MS);
        child.on('error', () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          clearKillWatchdog(current);
          if (analyzeProcess === current) analyzeProcess = null;
          reject(new AppError('ANALYZE_START', 'Não foi possível iniciar a análise.'));
        });
        child.on('close', (code) => settle(code));
      });
      if (r.overflowed) throw new AppError('INVALID_INFO', 'O YouTube devolveu uma resposta grande demais. Tente novamente.');
      if (r.timedOut) throw new AppError('DL_NETWORK', 'A análise demorou demais (rede lenta ou YouTube limitando). Tente novamente.');
      if (r.code !== 0) {
        const cls = ytdlp.classifyDownloadError((r.err || '') + '\n' + (r.out || '').slice(-4000), r.code);
        throw new AppError('DL_' + cls.class.toUpperCase().replace(/-/g, '_'), cls.message, cls.details);
      }
      let info;
      try { info = JSON.parse(r.out); } catch {
        throw new AppError('INVALID_INFO', 'O YouTube devolveu uma resposta inválida. Tente novamente.');
      }
      const parsed = ytdlp.parseVideoInfo(info);
      // gate live/premiere/playlist antes de baixar (onda-01/core-04)
      if (parsed.isPlaylist) {
        throw new AppError('PLAYLIST', 'Este link é de playlist/canal, não de um vídeo. Cole o link do vídeo.');
      }
      if (parsed.isLive) {
        throw new AppError('LIVE', 'Tá ao vivo. Baixo quando a live virar vídeo.');
      }
      if (parsed.isUpcoming) {
        throw new AppError('PREMIERE', 'Este vídeo é uma estreia agendada e ainda não começou. Tente depois da estreia.');
      }
      return parsed;
    } finally {
      analyzeActive = false;
      analyzeProcess = null;
      pendingCancel = false; // cancelamento era desta análise, não da próxima
    }
  });

  handle('start-download', async (_e, payload) => startDownload(payload));

  handle('cancel-download', async () => cancelActive());

  handle('open-folder', async () => {
    const folder = validSettings().outputDir;
    let r = '';
    try {
      r = await shell.openPath(folder);
    } catch {
      r = 'erro';
    }
    if (r) {
      throw new AppError('OPEN_FOLDER',
        'Não achei essa pasta. Escolhe de novo.');
    }
    return true;
  });

  // renderer informa fila rodando p/ confirmação ao fechar (onda-02)
  handle('queue-state', async (_e, st) => {
    const o = st && typeof st === 'object' ? st : {};
    queueBusy = {
      running: o.running === true,
      pending: Math.max(0, Math.min(100000, Math.floor(Number(o.pending) || 0)))
    };
    return true;
  });

  handle('show-in-folder', async (_e, target) => {
    const folder = validSettings().outputDir;
    let file = lastOutputFile;
    if (typeof target === 'string' && target) file = target;
    if (!file || typeof file !== 'string' || !fs.existsSync(file)) return false;
    // vale dentro da pasta atual OU de pasta legítima anterior (lote antigo)
    const allowed = [folder, ...knownOutputDirs];
    let inside = false;
    try {
      const realFile = fs.realpathSync(file);
      for (const dir of allowed) {
        try {
          file = security.assertInside(fs.realpathSync(dir), realFile);
          inside = true; break;
        } catch {}
      }
      if (!inside || !fs.statSync(file).isFile()) return false;
    } catch { return false; }
    try { shell.showItemInFolder(file); return true; } catch { return false; }
  });

  // 🔒 Leitura limitada (links cabem de sobra); escrita idem.
  // Multi-formato com retry: copiar de alguns apps deixa só HTML/RTF,
  // sem texto puro — readText() sozinho voltava vazio e o botão Colar
  // recusava link válido (bug 1.7.2). Log só com fonte/formatos/tamanho,
  // nunca o conteúdo.
  handle('clipboard:read', async () => {
    let result = null;
    try {
      result = await readClipboardMultiFormat(clipboard);
    } catch (e) {
      // Fronteira frágil: se a leitura multi-formato quebrar, ainda
      // tenta o texto puro direto em vez de devolver erro/vazio seco.
      if (logger) logger.error('clipboard:read multi', (e && e.message) || e);
      let text = '';
      const errors = [{ format: 'multi', name: (e && e.name) || 'Error' }];
      try {
        const v = clipboard.readText();
        if (typeof v === 'string') text = v;
      } catch (e2) {
        errors.push({ format: 'text', name: (e2 && e2.name) || 'Error' });
      }
      result = {
        text, source: text ? 'text' : '', formats: [],
        reason: text ? 'ok' : 'read-error',
        lengths: { text: text.length, html: 0, rtf: 0 },
        errors, attempts: 1
      };
    }
    // Guardas de contrato: nada aqui pode quebrar em .length/.join nem
    // virar vazio silencioso — forma errada vira diagnóstico explícito.
    const r = result && typeof result === 'object' ? result : {};
    const full = typeof r.text === 'string' ? r.text : '';
    const formats = Array.isArray(r.formats)
      ? r.formats.filter((f) => typeof f === 'string').slice(0, 32) : [];
    const source = typeof r.source === 'string' ? r.source : '';
    const reason = typeof r.reason === 'string' && r.reason
      ? r.reason : (full ? 'ok' : 'read-error');
    const lengthsIn = r.lengths && typeof r.lengths === 'object' ? r.lengths : {};
    const num = (v) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Math.floor(Number(v)) : 0);
    const lengths = { text: num(lengthsIn.text), html: num(lengthsIn.html), rtf: num(lengthsIn.rtf) };
    const errors = Array.isArray(r.errors)
      ? r.errors.filter((e) => e && typeof e === 'object').slice(0, 8)
        .map((e) => ({
          format: typeof e.format === 'string' ? e.format.slice(0, 30) : '',
          name: typeof e.name === 'string' ? e.name.slice(0, 40) : ''
        }))
      : [];
    const attempts = num(r.attempts);
    // Corte de 64 KiB preservando as URLs inteiras (link no fim de um
    // texto gigante não é mais cortado no meio).
    const cut = truncateClipboardText(full, 64 * 1024);
    if (logger) logger.info('clipboard:read', 'source=' + (source || 'vazio'),
      'reason=' + reason, 'formats=' + (formats.join(',') || '-'),
      'len=' + full.length, 'attempts=' + attempts,
      'errors=' + (errors.map((e) => e.format + ':' + e.name).join(',') || '-'));
    return {
      text: cut.text,
      truncated: cut.truncated,
      totalLength: cut.totalLength,
      preservedUrls: cut.preservedUrls,
      source,
      formats,
      reason,
      lengths,
      errors,
      attempts
    };
  });

  handle('clipboard:write', async (_e, text) => {
    if (typeof text !== 'string' || text.length > 64 * 1024) {
      throw new AppError('INVALID_CLIPBOARD', 'Texto inválido para copiar.');
    }
    try {
      clipboard.writeText(text);
    } catch {
      throw new AppError('CLIPBOARD_WRITE', 'Não foi possível copiar para a área de transferência.');
    }
    return true;
  });

  handle('get-theme-system', async () => nativeTheme.shouldUseDarkColors ? 'dark' : 'light');

  let updateCheckInFlight = null;
  handle('check-for-updates', async () => {
    if (!updateCheckInFlight) {
      updateCheckInFlight = Promise.resolve()
        .then(() => updater.checkForUpdates(app.getVersion()))
        .finally(() => { updateCheckInFlight = null; });
    }
    return updateCheckInFlight;
  });

  handle('download-update', async () => {
    if (activeProcess || downloadStarting || analyzeActive || binOpActive || queueBusy.running) throw new AppError('BUSY', 'Aguarde a operação atual terminar.');
    binOpActive = true;
    try {
      return await updater.downloadPendingUpdate((p) => {
        send('update-progress', {
          done: p.done,
          total: p.total,
          pct: p.total ? Math.round((p.done / p.total) * 100) : 0
        });
      });
    } finally { binOpActive = false; }
  });

  // Pasta do lote: usuário escolhe ONDE (pasta de destino), app cria a
  // pasta de nome curto lá dentro; todos os arquivos do lote caem nela.
  handle('create-batch-folder', async (_e, rawName) => {
    await assertLicensed();
    const base = security.normalizeOutputDir(validSettings().outputDir, fs);
    const created = batchFolderLib.createBatchFolder(
      base, typeof rawName === 'string' ? rawName.slice(0, 120) : '', fs, path);
    rememberOutputDir(created.folder);
    return created;
  });

  // Licença: status/ativar/validar. A chave entra uma vez e nunca volta
  // ao renderer nem vai para o log (mensagens de erro não a contêm e o
  // logger ainda apaga o padrão ZYPA-XXXXX-... por garantia).
  handle('license-status', async (_e, force) =>
    getLicenseManager().status({ force: force === true }));
  handle('license-validate', async () => getLicenseManager().validateOnline(45000));
  handle('license-activate', async (_e, key) => {
    if (typeof key !== 'string' || key.length > 512) {
      throw new AppError('LICENSE_INVALID_KEY', 'Chave inválida. Confere se colou inteira e tenta de novo.');
    }
    return getLicenseManager().activate(key);
  });
}

boot();

// ZYPA 1.7.0
