'use strict';

const {
  app, BrowserWindow, ipcMain, dialog, shell, clipboard,
  nativeTheme, Menu, session, protocol
} = require('electron');
const path = require('path');
const fs = require('fs');

// ---------- dados portáteis (antes do app ficar pronto) ----------
if (process.env.PORTABLE_EXECUTABLE_DIR) {
  try {
    const base = process.env.PORTABLE_EXECUTABLE_DIR;
    // 🔒 Só pasta local absoluta; ZYPA-Dados como junction/symlink é recusado
    // (pasta plantada não redireciona settings/bin/logs para outro lugar).
    if (!path.isAbsolute(base) || /^\\\\/.test(base)) throw new Error('portable dir inválido');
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
const { runCapture, spawnManaged, killTree, killAllChildren } = require('./lib/runner');
const { createLogger } = require('./lib/logger');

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
    s.outputDir = app.getPath('downloads');
  }
  settings = s;
  return s;
}

function persistSettings() {
  try {
    settings = settingsLib.saveSettings(settingsFile, settings);
  } catch (e) {
    if (logger) logger.warn('settings:', e && e.message);
  }
  return settings;
}

function createWindow() {
  const dark = nativeTheme.shouldUseDarkColors;
  const icon = path.join(__dirname, 'assets', dark ? 'icon-dark.ico' : 'icon-light.ico');
  mainWindow = new BrowserWindow({
    width: 1080,
    height: 780,
    minWidth: 940,
    minHeight: 660,
    title: 'ZYPA',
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
  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (app.isPackaged && (input.key === 'F12' || (input.control && input.shift && String(input.key).toLowerCase() === 'i'))) {
      event.preventDefault();
    }
  });
  mainWindow.webContents.on('render-process-gone', (_e, details) => {
    if (logger) logger.error('render-process-gone', details && details.reason);
  });
  mainWindow.loadURL(`${APP_SCHEME}://${APP_HOST}/index.html`);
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
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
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

async function runDownloadAttempt(args, ytPath, expectedBase, ext) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawnManaged(ytPath, args, {
        onStdout: (s) => {
          for (const line of s.split(/\r?\n/)) {
            const t = line.trim().slice(0, 4096);
            if (!t) continue;
            if (activeProcess) {
              activeProcess.logs.push(t);
              if (activeProcess.logs.length > 240) activeProcess.logs.shift();
            }
            const p = ytdlp.parseProgressLine(t);
            if (p) pushProgress(p);
            const f = ytdlp.parseFileLine(t);
            if (f && activeProcess) activeProcess.file = f;
            if (activeProcess && /\[Merger\]|Post-process|Embedding|Adding metadata|ExtractAudio|Destination:/i.test(t)) {
              pushProgress({ pct: 99, speed: '—', eta: '—', status: 'convertendo' });
            }
          }
        },
        onStderr: (s) => {
          for (const line of s.split(/\r?\n/)) {
            const t = line.trim();
            if (!t) continue;
            if (activeProcess) {
              activeProcess.logs.push(t);
              if (activeProcess.logs.length > 240) activeProcess.logs.shift();
            }
            const p = ytdlp.parseProgressLine(t);
            if (p) pushProgress(p);
          }
        }
      });
    } catch {
      return reject(new AppError('DOWNLOAD_START', 'Não foi possível iniciar o download.'));
    }
    const current = { child, canceled: false, timedOut: false, logs: [], file: '' };
    activeProcess = current;
    const timer = setTimeout(() => {
      current.timedOut = true;
      killTree(child);
    }, DOWNLOAD_TIMEOUT_MS);

    child.on('error', () => {
      clearTimeout(timer);
      if (activeProcess === current) activeProcess = null;
      reject(new AppError('DOWNLOAD_START', 'Não foi possível iniciar o download.'));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (activeProcess === current) activeProcess = null;
      if (current.canceled) return reject(new AppError('CANCELED', 'Download cancelado.'));
      if (current.timedOut) return reject(new AppError('DOWNLOAD_TIMEOUT', 'O download demorou demais e foi interrompido.'));
      resolve({ code, logs: current.logs, file: current.file });
    });
  });
}

function findFinalFile(candidate, folder, base, ext) {
  const allowed = ['.mp4', '.mp3', '.m4a', '.webm', '.mkv'];
  if (candidate && fs.existsSync(candidate)) {
    try {
      // 🔒 Candidato da linha ZYPA_FILE: só arquivo regular, extensão
      // permitida e nome esperado, dentro da pasta (realpath).
      const real = fs.realpathSync(candidate);
      const inside = security.assertInside(fs.realpathSync(folder), real);
      const name = path.basename(inside);
      if (fs.statSync(inside).isFile() &&
          allowed.includes(path.extname(name).toLowerCase()) &&
          name.startsWith(base + '.')) {
        return inside;
      }
    } catch {}
  }
  const exact = path.join(folder, `${base}.${ext}`);
  if (fs.existsSync(exact)) return exact;
  try {
    const list = fs.readdirSync(folder, { withFileTypes: true })
      .filter((e) => e.isFile() && e.name.startsWith(base + '.') && allowed.includes(path.extname(e.name).toLowerCase()))
      .map((e) => path.join(folder, e.name));
    if (list.length) {
      list.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
      return security.assertInside(folder, list[0]);
    }
  } catch {}
  return '';
}

async function startDownload(payload) {
  if (activeProcess) throw new AppError('BUSY', 'Já existe um download em andamento. Aguarde ou cancele.');
  const { ytPath, ffmpegDir } = await getDownloadPaths();
  const opts = payload && typeof payload === 'object' ? payload : {};
  const merged = settingsLib.mergeSettings(settings, {
    mode: opts.mode,
    quality: opts.quality,
    audioQuality: opts.audioQuality
  });
  settings = { ...settings, ...merged };
  persistSettings();
  const url = security.assertYouTubeUrl(opts.url);
  const folder = security.normalizeOutputDir(settings.outputDir, fs);
  const safe = security.sanitizeFilename(opts.filename || 'zypa-video');
  const ext = settings.mode === 'mp3' ? 'mp3' : 'mp4';
  const expectedBase = path.join(folder, safe);

  const argsFull = ytdlp.buildDownloadArgs({
    url,
    mode: settings.mode,
    quality: settings.quality,
    audioQuality: settings.audioQuality,
    filename: safe,
    folder,
    ffmpegDir,
    full: true
  });
  const argsFallback = ytdlp.buildDownloadArgs({
    url,
    mode: settings.mode,
    quality: settings.quality,
    audioQuality: settings.audioQuality,
    filename: safe,
    folder,
    ffmpegDir,
    full: false
  });

  return (async () => {
    let result;
    try {
      result = await runDownloadAttempt(argsFull, ytPath, expectedBase, ext);
    } catch (e) {
      throw e;
    }
    if (result.code === 0) {
      const file = findFinalFile(result.file, folder, safe, ext);
      if (!file) throw new AppError('DOWNLOAD_NO_FILE', 'O download terminou, mas o arquivo não foi encontrado.');
      lastOutputFile = file;
      pushProgress({ pct: 100, speed: '—', eta: '—', status: 'concluído' });
      return { file };
    }
    const logText = result.logs.join('\n');
    const isPost = /ffprobe|ffmpeg|thumbnail|embedding|postprocess|merger|convert/i.test(logText);
    const isFormat = /requested format is not available|format is not available/i.test(logText);
    if (isPost || isFormat) {
      pushProgress({ pct: 50, speed: '—', eta: '—', status: isPost ? 'tentando sem capa' : 'tentando formato alternativo' });
      const second = await runDownloadAttempt(argsFallback, ytPath, expectedBase, ext);
      if (second.code === 0) {
        const file = findFinalFile(second.file, folder, safe, ext);
        if (!file) throw new AppError('DOWNLOAD_NO_FILE', 'O download terminou, mas o arquivo não foi encontrado.');
        lastOutputFile = file;
        pushProgress({ pct: 100, speed: '—', eta: '—', status: 'concluído' });
        return { file };
      }
      throw new AppError('DOWNLOAD_FAILED', ytdlp.parseDownloadError(second.logs.join('\n'), second.code));
    }
    throw new AppError('DOWNLOAD_FAILED', ytdlp.parseDownloadError(logText, result.code));
  })();
}

function cancelActive() {
  if (!activeProcess) return false;
  activeProcess.canceled = true;
  killTree(activeProcess.child);
  return true;
}

function boot() {
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }
  app.on('second-instance', () => {
    if (!mainWindow) return;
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
    if (activeProcess) {
      activeProcess.canceled = true;
    }
    killAllChildren();
  });

  process.on('uncaughtException', (e) => {
    if (logger) logger.error('uncaught', (e && e.stack) || e);
    if (!quitting) {
      quitting = true;
      try { dialog.showErrorBox('ZYPA', 'Ocorreu um erro inesperado. O aplicativo será fechado.'); } catch {}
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
    updateConfigured: updater.isUpdateConfigured()
  }));

  handle('get-settings', async () => validSettings());

  handle('set-settings', async (_e, patch) => {
    const next = settingsLib.mergeSettings(settings, patch);
    if (typeof next.outputDir === 'string' && next.outputDir) {
      next.outputDir = security.normalizeOutputDir(next.outputDir, fs);
    }
    settings = next;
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
    settings = { ...settings, outputDir: folder };
    persistSettings();
    return folder;
  });

  handle('check-dependencies', async () => binaries.checkDependencies());

  handle('install-ytdlp', async () => {
    if (activeProcess || analyzeActive || binOpActive) throw new AppError('BUSY', 'Aguarde a operação atual terminar.');
    binOpActive = true;
    try { return await binaries.installYtDlp((p) => send('install-progress', {
      tool: 'yt-dlp',
      done: p.done,
      total: p.total,
      pct: p.total ? Math.round((p.done / p.total) * 100) : 0
    })); } finally { binOpActive = false; }
  });

  handle('install-ffmpeg', async () => {
    if (activeProcess || analyzeActive || binOpActive) throw new AppError('BUSY', 'Aguarde a operação atual terminar.');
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
    if (activeProcess || analyzeActive || binOpActive) throw new AppError('BUSY', 'Aguarde a operação atual terminar.');
    binOpActive = true;
    try { return await binaries.updateYtDlp((p) => send('install-progress', {
      tool: 'yt-dlp',
      done: p.done,
      total: p.total,
      pct: p.total ? Math.round((p.done / p.total) * 100) : 0
    })); } finally { binOpActive = false; }
  });

  handle('analyze-url', async (_e, rawUrl) => {
    // 🔒 Uma análise por vez; filho rastreado e morto no fechamento.
    if (analyzeActive || binOpActive) throw new AppError('BUSY', 'Já existe uma análise em andamento. Aguarde.');
    analyzeActive = true;
    try {
      const url = security.assertYouTubeUrl(rawUrl);
      const yt = await binaries.resolveExeVerified('yt-dlp.exe');
      if (yt.source === 'ausente' || !fs.existsSync(yt.path)) {
        throw new AppError('DEPS_MISSING', 'O yt-dlp não está disponível. Reinstale o ZYPA.');
      }
      const r = await runCapture(yt.path, ytdlp.buildAnalyzeArgs(url), {
        timeoutMs: ANALYZE_TIMEOUT_MS,
        maxBytes: 24 * 1024 * 1024
      });
      if (r.timedOut) throw new AppError('ANALYZE_TIMEOUT', 'A análise demorou demais. Tente novamente.');
      if (r.code !== 0) {
        throw new AppError('ANALYZE_FAILED', ytdlp.parseDownloadError((r.err || '') + '\n' + (r.out || ''), r.code));
      }
      let info;
      try { info = JSON.parse(r.out); } catch {
        throw new AppError('INVALID_INFO', 'O YouTube devolveu uma resposta inválida. Tente novamente.');
      }
      return ytdlp.parseVideoInfo(info);
    } finally {
      analyzeActive = false;
    }
  });

  handle('start-download', async (_e, payload) => startDownload(payload));

  handle('cancel-download', async () => cancelActive());

  handle('open-folder', async () => {
    const folder = validSettings().outputDir;
    try {
      const r = await shell.openPath(folder);
      return !r;
    } catch {
      return false;
    }
  });

  handle('show-in-folder', async (_e, target) => {
    const folder = validSettings().outputDir;
    let file = lastOutputFile;
    if (typeof target === 'string' && target) {
      // item específico da fila: só vale dentro da pasta de saída atual
      try { file = security.assertInside(folder, target); } catch { return false; }
    }
    if (!file || !fs.existsSync(file)) return false;
    try {
      file = security.assertInside(fs.realpathSync(folder), fs.realpathSync(file));
      if (!fs.statSync(file).isFile()) return false;
    } catch { return false; }
    try { shell.showItemInFolder(file); return true; } catch { return false; }
  });

  // 🔒 Leitura limitada (links cabem de sobra); escrita idem.
  handle('clipboard:read', async () => String(clipboard.readText() || '').slice(0, 64 * 1024));

  handle('clipboard:write', async (_e, text) => {
    if (typeof text !== 'string' || text.length > 64 * 1024) {
      throw new AppError('INVALID_CLIPBOARD', 'Texto inválido para copiar.');
    }
    clipboard.writeText(text);
    return true;
  });

  handle('get-theme-system', async () => nativeTheme.shouldUseDarkColors ? 'dark' : 'light');

  handle('check-for-updates', async () => updater.checkForUpdates(app.getVersion()));

  handle('download-update', async () => {
    if (activeProcess || binOpActive) throw new AppError('BUSY', 'Aguarde a operação atual terminar.');
    return updater.downloadPendingUpdate((p) => {
    send('update-progress', {
      done: p.done,
      total: p.total,
      pct: p.total ? Math.round((p.done / p.total) * 100) : 0
    });
    });
  });
}

boot();
