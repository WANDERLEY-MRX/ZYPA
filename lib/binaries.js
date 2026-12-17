'use strict';

const { app } = require('electron');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { AppError } = require('./errors');
const { runCapture, systemExe } = require('./runner');
const { downloadToFile, sha256File, fetchTextWithFinalUrl } = require('./net-download');
const { assertLocalDir } = require('./security');

const YTDLP_LATEST_SUMS = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/SHA2-256SUMS';

// 🔒 SEGURANÇA (blindagem v4, H1-8/H2-1/H2-2): binário em pasta gravável
// NUNCA é executado só por existir.
// - Portátil (ZYPA-Dados ao lado do exe, pasta que pode vir plantada num
//   ZIP/USB): só o binário EMBUTIDO é executado. Atualização de yt-dlp
//   vale na versão instalada.
// - Instalado (userData em %APPDATA%, fronteira do próprio usuário): o
//   binário gravável só é usado se o SHA-256 dele conferir com o registro
//   gravado no momento da instalação/atualização verificada.
// - O manifesto de binários é lido SOMENTE do diretório embutido.
function isPortable() {
  return !!process.env.PORTABLE_EXECUTABLE_DIR;
}

function bundledBinDir() {
  return app.isPackaged ? path.join(process.resourcesPath, 'bin') : path.join(__dirname, '..', 'bin');
}

function writableBinDir() {
  if (!app.isPackaged) return bundledBinDir();
  const dir = path.join(app.getPath('userData'), 'bin');
  // 🔒 userData/bin como junction/symlink plantado (p/ UNC ou outro lugar)
  // é recusado antes de criar/escrever/executar qualquer coisa ali
  // (core-12). assertLocalDir valida grafia, link e destino real.
  assertLocalDir(dir, fs, 'BIN_PATH');
  fs.mkdirSync(dir, { recursive: true });
  return assertLocalDir(dir, fs, 'BIN_PATH');
}

// Uma operação de binário por vez nesta lib (instalar/atualizar), além da
// trava que o main já tem: chamadas concorrentes não disputam o mesmo exe.
let binOpInFlight = false;
async function withBinOp(fn) {
  if (binOpInFlight) throw new AppError('BUSY', 'Aguarde a operação atual terminar.');
  binOpInFlight = true;
  try { return await fn(); } finally { binOpInFlight = false; }
}

// Pasta gravável inválida (junction plantada, sem permissão) não pode
// derrubar a resolução nem o checkDependencies: o embutido continua
// utilizável e o gravável é tratado como ausente. Instalar/atualizar
// continua usando writableBinDir() direto e reporta o erro de verdade.
function safeWritableBinDir() {
  try { return writableBinDir(); } catch { return null; }
}

function resolveExe(name) {
  const bundled = path.join(bundledBinDir(), name);
  // 🔒 A1: portátil NUNCA resolve para o gravável aqui — sem o embutido,
  // o resultado é "ausente", não um binário plantado na pasta gravável.
  // (A exceção de reparo com pin é só do resolveExeVerified, assíncrono.)
  if (isPortable()) {
    return fs.existsSync(bundled)
      ? { path: bundled, source: 'embutido' }
      : { path: bundled, source: 'ausente' };
  }
  const writableDir = safeWritableBinDir();
  const writable = writableDir ? path.join(writableDir, name) : null;
  if (writable && fs.existsSync(writable) && writable !== bundled) {
    return { path: writable, source: 'atualizado' };
  }
  if (fs.existsSync(bundled)) return { path: bundled, source: 'embutido' };
  return { path: writable || bundled, source: 'ausente' };
}

// Cópia que recusa destino existente (wx): copyFileSync segue symlink
// plantado e sobrescreve o alvo; aqui o destino staged nasce exclusivo.
function copyFileExclusive(src, dest) {
  const fd = fs.openSync(dest, 'wx', 0o600);
  try {
    fs.writeFileSync(fd, fs.readFileSync(src));
  } finally {
    fs.closeSync(fd);
  }
}

function installedRecordFile() {
  return path.join(writableBinDir(), 'installed.json');
}
function readInstalledRecord() {
  try {
    const file = installedRecordFile();
    const lst = fs.lstatSync(file);
    if (lst.isSymbolicLink() || !lst.isFile() || lst.size > 64 * 1024) return {};
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}
function recordInstalled(name, sha256, version) {
  // Falha aqui NÃO é engolida: sem registro o binário gravável é ignorado
  // para sempre — "instalou com sucesso" seria mentira.
  const rec = readInstalledRecord();
  rec[name] = { sha256, version: String(version || ''), at: new Date().toISOString() };
  const file = installedRecordFile();
  // 🔒 tmp aleatório + wx: nome previsível em pasta gravável aceitaria
  // symlink plantado e a escrita atravessaria o link (blindagem 2026-12-17).
  const tmp = file + '.tmp-' + crypto.randomBytes(6).toString('hex');
  try {
    fs.writeFileSync(tmp, JSON.stringify(rec, null, 2) + '\n', { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch {}
    throw new AppError('BIN_RECORD',
      'Baixei, mas não deu pra registrar. Libera espaço e tenta de novo.');
  }
}

function snapshotInstalledRecord() {
  try {
    const file = installedRecordFile();
    const lst = fs.lstatSync(file);
    if (!lst.isFile()) return { state: 'other' };
    return { state: 'file', content: fs.readFileSync(file) };
  } catch {
    return { state: 'absent' };
  }
}

function restoreInstalledRecord(snap) {
  // Só desfaz o que a própria troca pode ter feito: registro que era
  // arquivo volta ao conteúdo anterior; que não existia volta a não
  // existir; que era outra coisa (pasta plantada) não é tocado.
  try {
    const file = installedRecordFile();
    if (snap.state === 'file') {
      const tmp = file + '.tmp-' + crypto.randomBytes(6).toString('hex');
      fs.writeFileSync(tmp, snap.content, { mode: 0o600, flag: 'wx' });
      fs.renameSync(tmp, file);
    } else if (snap.state === 'absent') {
      const lst = fs.lstatSync(file);
      if (lst.isFile()) fs.rmSync(file, { force: true });
    }
  } catch {}
}

/**
 * Troca transacional de binários: entries = [{staged, dest}] já
 * verificados, records = [[nome, sha256, versão]].
 * Os destinos atuais viram backup, os novos entram, o registro é
 * gravado — qualquer falha no meio (rename do 2º arquivo do par,
 * registro sem permissão) restaura destinos E registro anteriores.
 * Sem isso, falha após o 1º rename deixava par desencontrado ou
 * binário novo sem registro (ignorado para sempre) e o antigo perdido.
 */
function swapBinaries(entries, records) {
  const snap = snapshotInstalledRecord();
  const backups = [];
  const placed = [];
  try {
    for (const { dest } of entries) {
      let lst = null;
      try { lst = fs.lstatSync(dest); } catch {}
      if (lst && !lst.isFile() && !lst.isSymbolicLink()) {
        throw new AppError('BIN_PATH',
          'Um componente atual está em estado inválido na pasta do ZYPA. Reinstale o ZYPA.');
      }
    }
    for (const { dest } of entries) {
      let lst = null;
      try { lst = fs.lstatSync(dest); } catch {}
      if (!lst) continue;
      const backup = dest + '.old-' + process.pid + '-' +
        crypto.randomBytes(4).toString('hex');
      fs.renameSync(dest, backup);
      backups.push({ dest, backup });
    }
    for (const { staged, dest } of entries) {
      fs.renameSync(staged, dest);
      placed.push(dest);
    }
    for (const [name, sha256, version] of records) {
      recordInstalled(name, sha256, version);
    }
  } catch (e) {
    for (const dest of placed) {
      try { fs.rmSync(dest, { force: true }); } catch {}
    }
    for (const { dest, backup } of backups) {
      try {
        try { fs.rmSync(dest, { force: true }); } catch {}
        fs.renameSync(backup, dest);
      } catch {}
    }
    restoreInstalledRecord(snap);
    if (e instanceof AppError) throw e;
    throw new AppError('BIN_SWAP',
      'Não deu pra trocar o componente. Nada mudou. Fecha os downloads e tenta de novo.');
  }
  for (const { backup } of backups) {
    try { fs.rmSync(backup, { force: true }); } catch {}
  }
}

const YTDLP_VERSION_ARGS = ['--ignore-config', '--no-plugin-dirs', '--version'];
const PROBE_ARGS = {
  'yt-dlp.exe': YTDLP_VERSION_ARGS,
  'ffmpeg.exe': ['-version'],
  'ffprobe.exe': ['-version']
};
// Cache do probe do embutido (caminho+tamanho+mtime): resolveExeVerified é
// chamado a cada download/análise e não deve executar --version sempre.
const bundledProbeCache = new Map();

async function bundledExecutes(name, bundled) {
  let key;
  try {
    const st = fs.statSync(bundled);
    if (!st.isFile() || st.size < 100000) return false;
    key = `${bundled}|${st.size}|${st.mtimeMs}`;
  } catch { return false; }
  if (bundledProbeCache.has(key)) return bundledProbeCache.get(key);
  let ok = false;
  try {
    const r = await runCapture(bundled, PROBE_ARGS[name] || ['--version'],
      { timeoutMs: 12000, maxBytes: 512 * 1024 });
    ok = r.code === 0 && !!String(r.out || r.err || '').trim();
  } catch { ok = false; }
  // Só sucesso entra no cache: falha pode ser transitória (antivírus
  // escaneando, timeout) e cachear o "quebrado" condenava o embutido
  // saudável pelo resto da sessão.
  if (ok) bundledProbeCache.set(key, true);
  return ok;
}

// Pin embutido por exe (manifesto do build): no portátil, o reparo gravável
// só executa se o hash conferir com o pin — registro plantado na mesma pasta
// gravável não basta (re-auditoria R2).
function embeddedPin(name) {
  const man = readManifest();
  if (!man) return null;
  const pin = name === 'yt-dlp.exe' ? man.ytdlp && man.ytdlp.sha256
    : name === 'ffmpeg.exe' ? man.ffmpeg && man.ffmpeg.exeSha256
    : name === 'ffprobe.exe' ? man.ffmpeg && man.ffmpeg.ffprobeSha256
    : null;
  return pin && /^[a-f0-9]{64}$/i.test(pin) ? pin.toLowerCase() : null;
}

async function writableVerified(name, writable, requirePin) {
  if (!fs.existsSync(writable)) return false;
  const rec = readInstalledRecord()[name];
  if (!rec || !/^[a-f0-9]{64}$/i.test(rec.sha256 || '')) return false;
  if (requirePin) {
    const pin = embeddedPin(name);
    if (!pin || rec.sha256.toLowerCase() !== pin) return false;
  }
  try {
    const got = await sha256File(writable);
    return got.toLowerCase() === rec.sha256.toLowerCase();
  } catch { return false; }
}

/**
 * Resolve o executável CONFIÁVEL:
 * - Embutido saudável: sempre ele no portátil; no instalado, o gravável
 *   verificado (atualização) tem precedência.
 * - Gravável: só com SHA-256 conferindo com o registro criado por uma
 *   instalação verificada (hash do manifesto/somas). Gravável desconhecido
 *   NUNCA executa.
 * - Portátil com embutido corrompido/quarentenado (f-03): se o embutido
 *   existe mas NÃO executa, o gravável verificado por hash registrado é a
 *   saída do loop de boot (instala reparo -> registro -> executa o reparo).
 *   Quem planta só a pasta ZYPA-Dados não ganha execução: com o embutido
 *   saudável ele é sempre o escolhido; quebrar o embutido exige adulterar
 *   o próprio exe/resources, que já é código do atacante.
 */
async function resolveExeVerified(name) {
  const bundled = path.join(bundledBinDir(), name);
  const writableDir = safeWritableBinDir();
  const writable = writableDir ? path.join(writableDir, name) : null;
  const hasBundled = fs.existsSync(bundled);
  const samePlace = !writable || writable === bundled;
  if (isPortable()) {
    if (hasBundled && await bundledExecutes(name, bundled)) {
      return { path: bundled, source: 'embutido' };
    }
    // 🔒 A1: no portátil o gravável só executa como reparo verificado
    // contra o PIN embutido — inclusive quando o embutido nem existe.
    // Antes, sem embutido, caía no caminho do instalado e bastava um
    // registro plantado na mesma pasta gravável (sem pin nenhum).
    if (!samePlace && await writableVerified(name, writable, true)) {
      return { path: writable, source: 'atualizado' };
    }
    // Sem reparo verificado: devolve o embutido (quebrado) ou "ausente"
    // para o checkDependencies marcar exists:false e o boot disparar o
    // reparo (installYtDlp/installFfmpeg gravam no gravável + registro;
    // o reparo instalado confere com o pin e passa a ser aceito).
    return { path: bundled, source: hasBundled ? 'embutido' : 'ausente' };
  }
  if (!samePlace && fs.existsSync(writable)) {
    if (await writableVerified(name, writable)) {
      return { path: writable, source: 'atualizado' };
    }
    if (hasBundled) return { path: bundled, source: 'embutido' };
    return { path: writable, source: 'ausente' };
  }
  if (hasBundled) return { path: bundled, source: 'embutido' };
  return { path: writable || bundled, source: 'ausente' };
}

const MANIFEST_URL_PREFIXES = {
  ytdlp: ['https://github.com/yt-dlp/yt-dlp/releases/download/'],
  ffmpeg: [
    'https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases/download/',
    'https://github.com/BtbN/FFmpeg-Builds/releases/download/'
  ]
};

function readManifest() {
  // 🔒 Só o manifesto embutido (assinado pelo build via pins); manifesto em
  // pasta gravável é ignorado.
  try {
    const p = path.join(bundledBinDir(), 'manifest.json');
    if (!fs.existsSync(p)) return null;
    const man = JSON.parse(fs.readFileSync(p, 'utf8'));
    for (const key of ['ytdlp', 'ffmpeg']) {
      const entry = man && man[key];
      if (entry && entry.url) {
        const ok = (MANIFEST_URL_PREFIXES[key] || []).some((pre) => String(entry.url).startsWith(pre));
        if (!ok || !/^[a-f0-9]{64}$/i.test(entry.sha256 || '')) delete man[key];
      }
    }
    return man;
  } catch {
    return null;
  }
}

function looksLikeExe(file, minBytes = 100000) {
  try {
    const st = fs.statSync(file);
    if (!st.isFile() || st.size < minBytes) return false;
    const fd = fs.openSync(file, 'r');
    const b = Buffer.alloc(2);
    fs.readSync(fd, b, 0, 2, 0);
    fs.closeSync(fd);
    return b[0] === 0x4d && b[1] === 0x5a;
  } catch {
    return false;
  }
}

async function verifyExe(file, args, minBytes = 100000) {
  if (!looksLikeExe(file, minBytes)) {
    throw new AppError('BIN_INVALID', 'O componente baixado está corrompido. Tente novamente.');
  }
  const r = await runCapture(file, args, { timeoutMs: 20000, maxBytes: 512 * 1024 });
  const out = String((r.out || r.err || '')).trim();
  if (r.code !== 0 || !out) {
    throw new AppError('BIN_INVALID', 'O componente baixado não executa. Tente novamente.');
  }
  return out.split(/\r?\n/)[0].slice(0, 80);
}

async function toolInfo(name, args, parse) {
  // checkDependencies REPORTA ausente, nunca lança: qualquer falha de
  // resolução (pasta gravável inválida etc.) vira exists:false e o boot
  // decide o reparo, em vez de a tela travar num erro cru.
  let r;
  try {
    r = await resolveExeVerified(name);
  } catch {
    return { path: '', source: 'ausente', exists: false, version: null };
  }
  if (r.source === 'ausente' || !fs.existsSync(r.path)) {
    return { path: r.path, source: 'ausente', exists: false, version: null };
  }
  try {
    const rr = await runCapture(r.path, args, { timeoutMs: 12000, maxBytes: 512 * 1024 });
    const version = rr.code === 0 ? parse(rr) : null;
    return { path: r.path, source: r.source, exists: !!version, version: version || null };
  } catch {
    return { path: r.path, source: r.source, exists: false, version: null };
  }
}

async function checkDependencies() {
  const [ytDlp, ffmpeg, ffprobe] = await Promise.all([
    toolInfo('yt-dlp.exe', YTDLP_VERSION_ARGS, (r) => (r.out || r.err || '').trim().split(/\r?\n/)[0].slice(0, 40) || null),
    toolInfo('ffmpeg.exe', ['-version'], (r) => ((r.out || '').split(/\r?\n/)[0] || '').replace(/^ffmpeg version\s*/i, '').slice(0, 80) || null),
    toolInfo('ffprobe.exe', ['-version'], (r) => ((r.out || '').split(/\r?\n/)[0] || '').replace(/^ffprobe version\s*/i, '').slice(0, 80) || null)
  ]);
  return {
    ytDlp,
    ffmpeg,
    ffprobe,
    // ffprobe entra no allOk (f-02): sem ele o merge/conversão falha depois.
    allOk: ytDlp.exists && ffmpeg.exists && ffprobe.exists
  };
}

const MAX_EXTRACT_BYTES = 1024 * 1024 * 1024;
const MAX_EXTRACT_ENTRIES = 2000;

async function listZip(zip, maxBytes = MAX_EXTRACT_BYTES, maxEntries = MAX_EXTRACT_ENTRIES) {
  const r = await runCapture(systemExe('tar.exe'), ['-tvf', zip], { timeoutMs: 120000, maxBytes: 8 * 1024 * 1024 });
  if (r.code !== 0) throw new AppError('EXTRACT_FAILED', 'Não foi possível ler o pacote do ffmpeg.');
  const lines = r.out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  if (lines.length > maxEntries) throw new AppError('EXTRACT_UNSAFE', 'O pacote do ffmpeg tem arquivos demais.');
  let totalBytes = 0;
  const entries = [];
  for (const line of lines) {
    // Formato bsdtar: "drwxr-xr-x 0 user group tamanho data hora nome"
    if (/^[lh]/.test(line)) {
      throw new AppError('EXTRACT_UNSAFE', 'O pacote do ffmpeg contém links inválidos.');
    }
    const m = line.match(/^\S+\s+\d+\s+\S+\s+\S+\s+(\d+)\s+\S+\s+\S+\s+(.+)$/);
    // Linha ilegível NÃO conta como 0: subcontar o teto deixava passar
    // pacote gigante disfarçado. Fail-closed.
    if (!m) {
      throw new AppError('EXTRACT_UNSAFE', 'O pacote do ffmpeg tem uma entrada ilegível.');
    }
    totalBytes += parseInt(m[1], 10) || 0;
    if (totalBytes > maxBytes) {
      throw new AppError('EXTRACT_UNSAFE', 'O pacote do ffmpeg é grande demais ao extrair.');
    }
    const name = m[2];
    const n = name.replace(/\\/g, '/');
    if (n.startsWith('/') || /^[A-Za-z]:/.test(n) || n.split('/').includes('..')) {
      throw new AppError('EXTRACT_UNSAFE', 'O pacote do ffmpeg contém caminhos inválidos.');
    }
    entries.push(name);
  }
  return entries;
}

/** Confere a árvore já extraída: a listagem pode mentir, o disco não. */
function verifyExtractedTree(dest, maxBytes, maxEntries) {
  let totalBytes = 0;
  let count = 0;
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      count++;
      if (count > maxEntries) {
        throw new AppError('EXTRACT_UNSAFE', 'O pacote do ffmpeg tem arquivos demais.');
      }
      const p = path.join(dir, e.name);
      const lst = fs.lstatSync(p);
      if (lst.isSymbolicLink()) {
        throw new AppError('EXTRACT_UNSAFE', 'O pacote do ffmpeg contém links inválidos.');
      }
      if (lst.isDirectory()) walk(p);
      else if (lst.isFile()) {
        totalBytes += lst.size;
        if (totalBytes > maxBytes) {
          throw new AppError('EXTRACT_UNSAFE', 'O pacote do ffmpeg é grande demais ao extrair.');
        }
      } else {
        throw new AppError('EXTRACT_UNSAFE', 'O pacote do ffmpeg contém itens inválidos.');
      }
    }
  };
  walk(dest);
}

async function extractZipSafe(zip, dest, opts = {}) {
  const maxBytes = opts.maxBytes || MAX_EXTRACT_BYTES;
  const maxEntries = opts.maxEntries || MAX_EXTRACT_ENTRIES;
  await listZip(zip, maxBytes, maxEntries);
  fs.rmSync(dest, { recursive: true, force: true });
  fs.mkdirSync(dest, { recursive: true });
  try {
    const r = await runCapture(systemExe('tar.exe'), ['-xf', zip, '-C', dest], { timeoutMs: 5 * 60 * 1000, maxBytes: 4 * 1024 * 1024 });
    if (r.code !== 0) throw new AppError('EXTRACT_FAILED', 'Não foi possível extrair o ffmpeg.');
    verifyExtractedTree(dest, maxBytes, maxEntries);
  } catch (e) {
    try { fs.rmSync(dest, { recursive: true, force: true }); } catch {}
    throw e;
  }
}

function findFiles(root, matcher) {
  const out = [];
  const walk = (dir) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (matcher(e.name)) out.push(p);
    }
  };
  walk(root);
  return out;
}

function installYtDlp(onProgress) {
  return withBinOp(() => installYtDlpInner(onProgress));
}

async function installYtDlpInner(onProgress) {
  const man = readManifest();
  if (!man || !man.ytdlp || !man.ytdlp.url || !man.ytdlp.sha256) {
    throw new AppError('BIN_MANIFEST', 'Não encontrei os dados do yt-dlp. Reinstale o ZYPA.');
  }
  const dest = path.join(writableBinDir(), 'yt-dlp.exe');
  const tmp = dest + '.download';
  try { fs.rmSync(tmp, { force: true }); } catch {}
  try {
    await downloadToFile(man.ytdlp.url, tmp, {
      timeoutMs: 10 * 60 * 1000,
      maxBytes: 200 * 1024 * 1024,
      onProgress: (done, total) => onProgress && onProgress({ tool: 'yt-dlp', done, total })
    });
    const got = await sha256File(tmp);
    if (got !== man.ytdlp.sha256) {
      throw new AppError('BIN_HASH', 'O yt-dlp baixado não passou na verificação. Tente novamente.');
    }
    const version = await verifyExe(tmp, YTDLP_VERSION_ARGS, 1000000);
    swapBinaries([{ staged: tmp, dest }], [['yt-dlp.exe', got, version]]);
    return { ok: true, path: dest, version };
  } finally {
    try { fs.rmSync(tmp, { force: true }); } catch {}
  }
}

function installFfmpeg(onProgress) {
  return withBinOp(() => installFfmpegInner(onProgress));
}

async function installFfmpegInner(onProgress) {
  const man = readManifest();
  if (!man || !man.ffmpeg || !man.ffmpeg.url || !man.ffmpeg.sha256) {
    throw new AppError('BIN_MANIFEST', 'Não encontrei os dados do ffmpeg. Reinstale o ZYPA.');
  }
  const dir = writableBinDir();
  const zip = path.join(dir, 'ffmpeg-lgpl.zip');
  const tmp = zip + '.download';
  const tmpDir = path.join(dir, 'ffmpeg-tmp');
  try { fs.rmSync(tmp, { force: true }); } catch {}
  try {
    await downloadToFile(man.ffmpeg.url, tmp, {
      timeoutMs: 30 * 60 * 1000,
      maxBytes: 400 * 1024 * 1024,
      onProgress: (done, total) => onProgress && onProgress({ tool: 'ffmpeg', done, total, phase: 'baixando' })
    });
    const got = await sha256File(tmp);
    if (got !== man.ffmpeg.sha256) {
      throw new AppError('BIN_HASH', 'O ffmpeg baixado não passou na verificação. Tente novamente.');
    }
    try { fs.renameSync(tmp, zip); } catch { fs.copyFileSync(tmp, zip); fs.rmSync(tmp, { force: true }); }
    if (onProgress) onProgress({ tool: 'ffmpeg', done: 1, total: 1, phase: 'extraindo' });
    await extractZipSafe(zip, tmpDir);
    const ff = findFiles(tmpDir, (n) => /^ffmpeg\.exe$/i.test(n))[0];
    const fp = findFiles(tmpDir, (n) => /^ffprobe\.exe$/i.test(n))[0];
    // ffprobe é obrigatório (f-02): pacote sem ele não instala pela metade.
    if (!ff || !fp) throw new AppError('EXTRACT_FAILED', 'ffmpeg/ffprobe não encontrados no pacote.');
    // 🔒 Verifica os DOIS no temporário antes de copiar para o destino.
    const version = await verifyExe(ff, ['-version'], 500000);
    await verifyExe(fp, ['-version'], 500000);
    const ffHash = await sha256File(ff);
    const fpHash = await sha256File(fp);
    // Par transacional: copia os dois (e a licença) p/ temporário e troca
    // tudo com rollback — falha no 2º rename ou no registro restaura o
    // par anterior inteiro, nunca metade nova/metade velha.
    const tag = crypto.randomBytes(6).toString('hex');
    const ffTmp = path.join(dir, 'ffmpeg.exe.novo-' + tag);
    const fpTmp = path.join(dir, 'ffprobe.exe.novo-' + tag);
    const licTmp = path.join(dir, 'ffmpeg-LICENSE.txt.novo-' + tag);
    const lic = findFiles(tmpDir, (n) => /license|copying/i.test(n))[0];
    try {
      copyFileExclusive(ff, ffTmp);
      copyFileExclusive(fp, fpTmp);
      const entries = [
        { staged: ffTmp, dest: path.join(dir, 'ffmpeg.exe') },
        { staged: fpTmp, dest: path.join(dir, 'ffprobe.exe') }
      ];
      if (lic) {
        copyFileExclusive(lic, licTmp);
        entries.push({ staged: licTmp, dest: path.join(dir, 'ffmpeg-LICENSE.txt') });
      }
      swapBinaries(entries, [
        ['ffmpeg.exe', ffHash, version],
        ['ffprobe.exe', fpHash, version]
      ]);
    } catch (e) {
      try { fs.rmSync(ffTmp, { force: true }); } catch {}
      try { fs.rmSync(fpTmp, { force: true }); } catch {}
      try { fs.rmSync(licTmp, { force: true }); } catch {}
      throw e;
    }
    if (onProgress) onProgress({ tool: 'ffmpeg', done: 1, total: 1, phase: 'pronto' });
    return { ok: true, path: path.join(dir, 'ffmpeg.exe'), version };
  } finally {
    // Temporários nunca acumulam, nem em falha (onda-05).
    try { fs.rmSync(tmp, { force: true }); } catch {}
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
    try { fs.rmSync(zip, { force: true }); } catch {}
  }
}

function parseSums(text, name) {
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = line.trim().match(/^([a-f0-9]{64})\s+\*?(.+)$/i);
    if (m && m[2].trim().toLowerCase() === name.toLowerCase()) return m[1].toLowerCase();
  }
  return '';
}

/**
 * Versão do yt-dlp a partir de uma URL da cadeia de redirects de
 * latest/download. Só a URL marcada do repositório oficial conta —
 * host/caminho qualquer com uma data no meio não define a versão.
 */
function parseYtDlpVersionFromUrl(url) {
  const m = String(url || '').match(
    /^https:\/\/github\.com\/yt-dlp\/yt-dlp\/releases\/download\/(\d{4}\.\d{2}\.\d{2}(?:\.\d+)?)\//);
  return m ? m[1] : '';
}

/** Tupla comparável AAAA.MM.DD[.n] — o sufixo do mesmo dia importa. */
function ytDlpVersionTuple(v) {
  const m = String(v || '').trim().match(/^(\d{4})\.(\d{2})\.(\d{2})(?:\.(\d+))?/);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4] || 0)];
}

function compareYtDlpVersions(a, b) {
  const ta = ytDlpVersionTuple(a);
  const tb = ytDlpVersionTuple(b);
  if (!ta || !tb) return null;
  for (let i = 0; i < ta.length; i++) {
    if (ta[i] !== tb[i]) return ta[i] < tb[i] ? -1 : 1;
  }
  return 0;
}

/**
 * Piso anti-downgrade do yt-dlp (sc-02), aplicado ANTES de baixar/executar
 * o binário novo: candidato e atual são datas AAAA.MM.DD[.n] comparáveis
 * POR INTEIRO (2026.12.06 é downgrade de 2026.12.06.2 — comparar só a
 * data deixava passar). Candidato ilegível ou mais antigo que o
 * atual/piso do manifesto embutido é recusado sem executar nada.
 */
function assertYtDlpNotDowngrade(candidateVersion, currentVersion, manifestVersion) {
  const cand = String(candidateVersion || '').trim();
  if (!ytDlpVersionTuple(cand)) {
    throw new AppError('BIN_SUMS', 'Não consegui confirmar a versão nova do yt-dlp. Nada foi alterado.');
  }
  for (const floor of [currentVersion, manifestVersion]) {
    const cmp = compareYtDlpVersions(cand, floor);
    if (cmp !== null && cmp < 0) {
      throw new AppError('BIN_DOWNGRADE', 'A versão disponível do yt-dlp é mais antiga que a atual. Nada foi alterado.');
    }
  }
  return cand;
}

function updateYtDlp(onProgress) {
  return withBinOp(() => updateYtDlpInner(onProgress));
}

async function updateYtDlpInner(onProgress) {
  if (isPortable()) {
    throw new AppError('BIN_PORTABLE', 'No portátil, o yt-dlp é o embutido. Atualiza o ZYPA inteiro.');
  }
  const current = await toolInfo('yt-dlp.exe', YTDLP_VERSION_ARGS,
    (r) => (r.out || r.err || '').trim().split(/\r?\n/)[0].slice(0, 40) || null);
  // 🔒 sc-02/A4: a versão candidata vem da cadeia de redirects validada
  // de latest/download, e o piso é aplicado antes de baixar e —
  // principalmente — antes de EXECUTAR o binário novo com --version.
  // A cadeia real do GitHub é latest/download -> download/<tag>/ ->
  // release-assets... (URL assinada, SEM a tag): olhar só a URL final
  // fazia o update falhar sempre. A tag está no redirect intermediário.
  const { text: sums, finalUrl, redirectUrls } =
    await fetchTextWithFinalUrl(YTDLP_LATEST_SUMS,
      { timeoutMs: 20000, maxBytes: 128 * 1024 });
  const chain = [...(Array.isArray(redirectUrls) ? redirectUrls : []), finalUrl];
  const tagged = chain.map(parseYtDlpVersionFromUrl).find(Boolean) || '';
  const man = readManifest();
  const candidate = assertYtDlpNotDowngrade(
    tagged,
    current.version,
    man && man.ytdlp && man.ytdlp.version
  );
  const want = parseSums(sums, 'yt-dlp.exe');
  if (!want) throw new AppError('BIN_SUMS', 'Não consegui validar a versão nova do yt-dlp.');
  const dir = writableBinDir();
  const tmp = path.join(dir, 'yt-dlp.exe.new');
  try { fs.rmSync(tmp, { force: true }); } catch {}
  try {
    // Baixa o exe da MESMA release das somas (URL marcada), não de
    // latest de novo: release nova no meio do caminho gerava hash
    // desencontrado e update falhando à toa.
    await downloadToFile(
      `https://github.com/yt-dlp/yt-dlp/releases/download/${candidate}/yt-dlp.exe`, tmp, {
        timeoutMs: 10 * 60 * 1000,
        maxBytes: 200 * 1024 * 1024,
        onProgress: (done, total) => onProgress && onProgress({ tool: 'yt-dlp', done, total })
      });
    const got = await sha256File(tmp);
    if (got !== want) {
      throw new AppError('BIN_HASH', 'A atualização do yt-dlp não passou na verificação.');
    }
    const version = await verifyExe(tmp, YTDLP_VERSION_ARGS, 1000000);
    // Defesa em profundidade: a versão que o binário declara também passa
    // pelo piso e precisa bater com a tag anunciada no redirect.
    assertYtDlpNotDowngrade(version, current.version, man && man.ytdlp && man.ytdlp.version);
    if (compareYtDlpVersions(version, candidate) !== 0) {
      throw new AppError('BIN_SUMS', 'A versão baixada do yt-dlp não confere com a anunciada. Nada foi alterado.');
    }
    const dest = path.join(dir, 'yt-dlp.exe');
    swapBinaries([{ staged: tmp, dest }], [['yt-dlp.exe', got, version]]);
    return { ok: true, version, path: dest };
  } finally {
    try { fs.rmSync(tmp, { force: true }); } catch {}
  }
}

module.exports = {
  isPortable,
  bundledBinDir,
  writableBinDir,
  resolveExe,
  resolveExeVerified,
  readManifest,
  checkDependencies,
  installYtDlp,
  installFfmpeg,
  updateYtDlp,
  parseSums,
  parseYtDlpVersionFromUrl,
  assertYtDlpNotDowngrade,
  extractZipSafe,
  copyFileExclusive
};
