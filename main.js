'use strict';

const {
  app, BrowserWindow, ipcMain, dialog, shell, clipboard,
  nativeTheme, Menu, session, protocol
} = require('electron');
const path = require('path');
const fs = require('fs');

// ---------- instância única GLOBAL (instalado + portátil) ----------
// O lock do Electron é por userData; pedir ANTES de o portátil trocar o
// userData faz as duas edições disputarem o mesmo lock (onda-03).
const singleInstanceOk = app.requestSingleInstanceLock();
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
let queueBusy = { running: false, pending: 0 }; // renderer avisa (onda-02)
let closeConfirmed = false;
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
    s.outputDir = app.getPath('downloads');
  }
  settings = s;
  try { knownOutputDirs.add(path.resolve(s.outputDir)); } catch {}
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
  // fechar no meio da fila pede confirmação (onda-02); fila fica salva
  mainWindow.on('close', (event) => {
    if (closeConfirmed || quitting) return;
    const busy = !!(activeProcess || analyzeProcess || downloadStarting || queueBusy.running);
    if (!busy) return;
    event.preventDefault();
    dialog.showMessageBox(mainWindow, {
      type: 'question',
      buttons: ['Continuar baixando', 'Fechar e cancelar'],
      defaultId: 0,
      cancelId: 0,
      title: 'ZYPA',
      message: 'Há download em andamento.',
      detail: 'Fechar agora cancela o download atual. A fila fica salva e volta quando você abrir o ZYPA de novo.'
    }).then((r) => {
      if (r.response === 1) {
        closeConfirmed = true;
        cancelActive();
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close();
      }
    }).catch(() => {});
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
    setTimeout(() => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        try { mainWindow.webContents.reload(); } catch {}
      }
    }, 500);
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
    if (pendingCancel) { // cancelou enquanto preparava: mata já
      current.canceled = true;
      killTree(child);
    }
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

function findFinalFile(candidate, folder, base, startedAt, preExisting) {
  return ytdlp.validateDownloadedFile(
    { candidate, folder, base, startedAt, preExisting }, fs);
}

/** Só vídeo individual: playlist/canal/busca são recusados (core-04). */
function assertVideoUrl(raw) {
  const url = security.assertYouTubeUrl(raw);
  const u = new URL(url);
  const seg = u.pathname.split('/').filter(Boolean);
  const idFromPath = ['shorts', 'embed', 'live', 'v'].some((m) => {
    const i = seg.indexOf(m);
    return i >= 0 && !!seg[i + 1];
  });
  const hasId = !!u.searchParams.get('v') || idFromPath ||
    /(^|\.)youtu\.be$/i.test(u.hostname) && !!seg[0];
  if (!hasId) {
    throw new AppError('PLAYLIST',
      'Este link é de playlist/canal, não de um vídeo. Cole o link do vídeo (ou vários links de vídeos, um por linha).');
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
    return Number.isFinite(free) && free > 0 ? free : 0;
  } catch {
    return 0; // sem statfs: sem preflight, teto via --max-filesize também cai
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
  if (path.extname(file).toLowerCase() === want) return file;
  const dest = file.slice(0, file.length - path.extname(file).length) + want;
  if (fs.existsSync(dest)) return file;
  const ffmpeg = path.join(ffmpegDir, 'ffmpeg.exe');
  const kbps = String(audioQuality || '192K').replace(/K$/i, 'k');
  const args = mode === 'mp3'
    ? ['-nostdin', '-v', 'error', '-i', file, '-vn', '-codec:a', 'libmp3lame', '-b:a', kbps, '-y', dest]
    : ['-nostdin', '-v', 'error', '-i', file, '-c', 'copy', '-movflags', '+faststart', '-y', dest];
  const code = await new Promise((resolve) => {
    let child;
    try { child = spawnManaged(ffmpeg, args, {}); } catch { return resolve(-1); }
    const t = setTimeout(() => killTree(child), 30 * 60 * 1000);
    child.on('error', () => { clearTimeout(t); resolve(-1); });
    child.on('close', (c) => { clearTimeout(t); resolve(c); });
  });
  let ok = false;
  try { ok = code === 0 && fs.statSync(dest).size > 0; } catch { ok = false; }
  if (!ok) { try { fs.rmSync(dest, { force: true }); } catch {} return file; }
  try { fs.rmSync(file, { force: true }); } catch {}
  return dest;
}

async function startDownload(payload) {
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
    persistSettings();
    let folder = security.normalizeOutputDir(settings.outputDir, fs);
    // lote com pasta congelada (F-09): trocar a pasta no meio não divide o
    // lote — ele termina na pasta do início e a nova vale p/ o próximo.
    // Só aceita pasta que já foi destino legítimo (diálogo/padrão); caminho
    // arbitrário do renderer nunca vira destino.
    if (typeof opts.expectedFolder === 'string' && opts.expectedFolder &&
        path.resolve(opts.expectedFolder) !== path.resolve(folder)) {
      if (knownOutputDirs.has(path.resolve(opts.expectedFolder))) {
        folder = security.normalizeOutputDir(opts.expectedFolder, fs);
      } else {
        throw new AppError('FOLDER_CHANGED',
          'A pasta de destino mudou no meio do lote. O lote foi pausado para não dividir os arquivos — confira a pasta e baixe de novo.');
      }
    }
    const { ytPath, ffmpegDir } = await getDownloadPaths();
    if (pendingCancel) throw new AppError('CANCELED', 'Download cancelado.');

    const ext = settings.mode === 'mp3' ? 'mp3' : 'mp4';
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
    const estimated = Number.isFinite(Number(opts.estimatedBytes)) && Number(opts.estimatedBytes) > 0
      ? Math.min(Number(opts.estimatedBytes), 2 ** 41) : 0;
    if (free > 0) {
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
    const maxFilesizeBytes = free > 0 ? Math.floor(free * 0.85) : 0;

    const buildArgs = (full) => ytdlp.buildDownloadArgs({
      url,
      mode: settings.mode,
      quality: settings.quality,
      audioQuality: settings.audioQuality,
      filename: safe,
      folder,
      ffmpegDir,
      full,
      maxFilesizeBytes
    });
    const startedAt = Date.now();
    const preExisting = ytdlp.snapshotHomonyms(folder, safe, fs);

    const finish = async (result) => {
      let file = findFinalFile(result.file, folder, safe, startedAt, preExisting);
      if (!file) {
        const cls = ytdlp.classifyDownloadError(result.logs.join('\n'), result.code);
        if (cls.class === 'live') throw new AppError('DL_LIVE', cls.message);
        throw new AppError('DOWNLOAD_NO_FILE',
          'O download terminou, mas o arquivo novo não foi encontrado/validado na pasta. Confira a pasta de destino.');
      }
      file = await ensureFinalExtension(file, settings.mode, settings.audioQuality, ffmpegDir);
      lastOutputFile = file;
      pushProgress({ pct: 100, speed: '—', eta: '—', status: 'concluído' });
      return { file, renamed, savedAs: path.basename(file) };
    };

    let result = await runDownloadAttempt(buildArgs(true), ytPath, settings.mode);
    if (result.code === 0) return await finish(result);

    const cls = ytdlp.classifyDownloadError(result.logs.join('\n'), result.code);
    if (cls.class === 'ffmpeg' || cls.class === 'format') {
      pushProgress({ pct: 50, speed: '—', eta: '—', status: cls.class === 'ffmpeg' ? 'tentando sem capa' : 'tentando formato alternativo' });
      const second = await runDownloadAttempt(buildArgs(false), ytPath, settings.mode);
      if (second.code === 0) return await finish(second);
      const cls2 = ytdlp.classifyDownloadError(second.logs.join('\n'), second.code);
      throw new AppError('DL_' + cls2.class.toUpperCase().replace(/-/g, '_'), cls2.message);
    }
    // código DL_<CLASSE>: renderer decide retry/circuit sem reler texto
    throw new AppError('DL_' + cls.class.toUpperCase().replace(/-/g, '_'), cls.message);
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
    acted = true;
  }
  if (analyzeProcess) {
    analyzeProcess.canceled = true;
    killTree(analyzeProcess.child);
    acted = true;
  }
  if (downloadStarting || analyzeActive) {
    pendingCancel = true; // processo ainda nascendo: cancela ao nascer
    pendingCancelAt = Date.now();
    acted = true;
  } else if (!acted) {
    // corrida: cancelar chegou antes do start-download/analyze no main
    pendingCancel = true;
    pendingCancelAt = Date.now();
  }
  return acted;
}

function boot() {
  if (!singleInstanceOk) return; // lock global já pedido no topo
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
    if (activeProcess) activeProcess.canceled = true;
    if (analyzeProcess) analyzeProcess.canceled = true;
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
    knownOutputDirs.add(path.resolve(folder));
    settings = { ...settings, outputDir: folder };
    persistSettings();
    return folder;
  });

  handle('check-dependencies', async () => binaries.checkDependencies());

  handle('install-ytdlp', async () => {
    if (activeProcess || downloadStarting || analyzeActive || binOpActive) throw new AppError('BUSY', 'Aguarde a operação atual terminar.');
    binOpActive = true;
    try { return await binaries.installYtDlp((p) => send('install-progress', {
      tool: 'yt-dlp',
      done: p.done,
      total: p.total,
      pct: p.total ? Math.round((p.done / p.total) * 100) : 0
    })); } finally { binOpActive = false; }
  });

  handle('install-ffmpeg', async () => {
    if (activeProcess || downloadStarting || analyzeActive || binOpActive) throw new AppError('BUSY', 'Aguarde a operação atual terminar.');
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
    if (activeProcess || downloadStarting || analyzeActive || binOpActive) throw new AppError('BUSY', 'Aguarde a operação atual terminar.');
    binOpActive = true;
    try { return await binaries.updateYtDlp((p) => send('install-progress', {
      tool: 'yt-dlp',
      done: p.done,
      total: p.total,
      pct: p.total ? Math.round((p.done / p.total) * 100) : 0
    })); } finally { binOpActive = false; }
  });

  handle('analyze-url', async (_e, rawUrl) => {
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
        let child;
        const current = { child: null, canceled: false, timedOut: false };
        try {
          child = spawnManaged(yt.path, ytdlp.buildAnalyzeArgs(url), {
            onStdout: (chunk) => {
              out += chunk;
              if (out.length > 24 * 1024 * 1024) killTree(child);
            },
            onStderr: (chunk) => { err = (err + chunk).slice(-64 * 1024); }
          });
        } catch {
          return reject(new AppError('ANALYZE_START', 'Não foi possível iniciar a análise.'));
        }
        current.child = child;
        analyzeProcess = current;
        if (pendingCancel) { current.canceled = true; killTree(child); }
        const timer = setTimeout(() => { current.timedOut = true; killTree(child); }, ANALYZE_TIMEOUT_MS);
        child.on('error', () => {
          clearTimeout(timer);
          if (analyzeProcess === current) analyzeProcess = null;
          reject(new AppError('ANALYZE_START', 'Não foi possível iniciar a análise.'));
        });
        child.on('close', (code) => {
          clearTimeout(timer);
          if (analyzeProcess === current) analyzeProcess = null;
          if (current.canceled) return reject(new AppError('CANCELED', 'Análise cancelada.'));
          resolve({ code, out, err, timedOut: current.timedOut });
        });
      });
      if (r.timedOut) throw new AppError('DL_NETWORK', 'A análise demorou demais (rede lenta ou YouTube limitando). Tente novamente.');
      if (r.code !== 0) {
        const cls = ytdlp.classifyDownloadError((r.err || '') + '\n' + (r.out || '').slice(-4000), r.code);
        throw new AppError('DL_' + cls.class.toUpperCase().replace(/-/g, '_'), cls.message);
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
        throw new AppError('LIVE', 'Este vídeo está AO VIVO agora. O ZYPA baixa depois que a live terminar e virar vídeo normal.');
      }
      if (parsed.isUpcoming) {
        throw new AppError('PREMIERE', 'Este vídeo é uma estreia agendada e ainda não começou. Tente depois da estreia.');
      }
      return parsed;
    } finally {
      analyzeActive = false;
      analyzeProcess = null;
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
        'Não foi possível abrir a pasta de destino. Ela pode ter sido movida/apagada — escolha a pasta de novo.');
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
  handle('clipboard:read', async () => {
    const full = String(clipboard.readText() || '');
    const LIMIT = 64 * 1024;
    return {
      text: full.slice(0, LIMIT),
      truncated: full.length > LIMIT,
      totalLength: full.length
    };
  });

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
    if (activeProcess || downloadStarting || analyzeActive || binOpActive) throw new AppError('BUSY', 'Aguarde a operação atual terminar.');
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

// ZYPA 1.7.0
