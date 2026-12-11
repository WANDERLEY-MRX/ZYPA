'use strict';

const { app } = require('electron');
const fs = require('fs');
const path = require('path');
const { AppError } = require('./errors');
const { runCapture, systemExe } = require('./runner');
const { downloadToFile, sha256File, fetchTextWithFinalUrl } = require('./net-download');
const { assertLocalDir } = require('./security');

const YTDLP_LATEST_EXE = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe';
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

function resolveExe(name) {
  const bundled = path.join(bundledBinDir(), name);
  const writable = path.join(writableBinDir(), name);
  if (isPortable() && fs.existsSync(bundled)) return { path: bundled, source: 'embutido' };
  if (fs.existsSync(writable) && writable !== bundled) return { path: writable, source: 'atualizado' };
  if (fs.existsSync(bundled)) return { path: bundled, source: 'embutido' };
  return { path: writable, source: 'ausente' };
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
  const tmp = file + '.tmp-' + process.pid;
  try {
    fs.writeFileSync(tmp, JSON.stringify(rec, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch {}
    throw new AppError('BIN_RECORD',
      'O componente foi baixado, mas não foi possível registrar a instalação (disco cheio ou sem permissão). Libere espaço e tente novamente.');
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
  bundledProbeCache.set(key, ok);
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
  const writable = path.join(writableBinDir(), name);
  const hasBundled = fs.existsSync(bundled);
  const samePlace = writable === bundled;
  if (isPortable() && hasBundled) {
    if (await bundledExecutes(name, bundled)) return { path: bundled, source: 'embutido' };
    if (!samePlace && await writableVerified(name, writable, true)) {
      return { path: writable, source: 'atualizado' };
    }
    // Embutido quebrado e sem reparo verificado: devolve o embutido para o
    // checkDependencies marcar exists:false e o boot disparar o reparo
    // (installYtDlp/installFfmpeg gravam no gravável + registro).
    return { path: bundled, source: 'embutido' };
  }
  if (!samePlace && fs.existsSync(writable)) {
    if (await writableVerified(name, writable)) {
      return { path: writable, source: 'atualizado' };
    }
    if (hasBundled) return { path: bundled, source: 'embutido' };
    return { path: writable, source: 'ausente' };
  }
  if (hasBundled) return { path: bundled, source: 'embutido' };
  return { path: writable, source: 'ausente' };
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
  const r = await resolveExeVerified(name);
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

async function listZip(zip) {
  const r = await runCapture(systemExe('tar.exe'), ['-tvf', zip], { timeoutMs: 120000, maxBytes: 8 * 1024 * 1024 });
  if (r.code !== 0) throw new AppError('EXTRACT_FAILED', 'Não foi possível ler o pacote do ffmpeg.');
  const lines = r.out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  if (lines.length > 2000) throw new AppError('EXTRACT_UNSAFE', 'O pacote do ffmpeg tem arquivos demais.');
  let totalBytes = 0;
  const entries = [];
  for (const line of lines) {
    // Formato bsdtar: "drwxr-xr-x 0 user group tamanho data hora nome"
    if (/^[lh]/.test(line)) {
      throw new AppError('EXTRACT_UNSAFE', 'O pacote do ffmpeg contém links inválidos.');
    }
    const m = line.match(/^\S+\s+\d+\s+\S+\s+\S+\s+(\d+)\s+\S+\s+\S+\s+(.+)$/);
    const name = m ? m[2] : line;
    if (m) totalBytes += parseInt(m[1], 10) || 0;
    const n = name.replace(/\\/g, '/');
    if (n.startsWith('/') || /^[A-Za-z]:/.test(n) || n.split('/').includes('..')) {
      throw new AppError('EXTRACT_UNSAFE', 'O pacote do ffmpeg contém caminhos inválidos.');
    }
    entries.push(name);
  }
  if (totalBytes > 1024 * 1024 * 1024) {
    throw new AppError('EXTRACT_UNSAFE', 'O pacote do ffmpeg é grande demais ao extrair.');
  }
  return entries;
}

async function extractZipSafe(zip, dest) {
  await listZip(zip);
  fs.rmSync(dest, { recursive: true, force: true });
  fs.mkdirSync(dest, { recursive: true });
  const r = await runCapture(systemExe('tar.exe'), ['-xf', zip, '-C', dest], { timeoutMs: 5 * 60 * 1000, maxBytes: 4 * 1024 * 1024 });
  if (r.code !== 0) throw new AppError('EXTRACT_FAILED', 'Não foi possível extrair o ffmpeg.');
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
    try { fs.rmSync(dest, { force: true }); } catch {}
    fs.renameSync(tmp, dest);
    recordInstalled('yt-dlp.exe', got, version);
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
    // Par atômico: copia os dois p/ temporário, renomeia os dois, registra.
    const ffTmp = path.join(dir, 'ffmpeg.exe.novo-' + process.pid);
    const fpTmp = path.join(dir, 'ffprobe.exe.novo-' + process.pid);
    try {
      fs.copyFileSync(ff, ffTmp);
      fs.copyFileSync(fp, fpTmp);
      fs.renameSync(ffTmp, path.join(dir, 'ffmpeg.exe'));
      fs.renameSync(fpTmp, path.join(dir, 'ffprobe.exe'));
    } catch (e) {
      try { fs.rmSync(ffTmp, { force: true }); } catch {}
      try { fs.rmSync(fpTmp, { force: true }); } catch {}
      throw e;
    }
    recordInstalled('ffmpeg.exe', ffHash, version);
    recordInstalled('ffprobe.exe', fpHash, version);
    const lic = findFiles(tmpDir, (n) => /license|copying/i.test(n))[0];
    if (lic) fs.copyFileSync(lic, path.join(dir, 'ffmpeg-LICENSE.txt'));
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

/** Versão do yt-dlp a partir da URL final do redirect de latest/download. */
function parseYtDlpVersionFromUrl(url) {
  const m = String(url || '').match(/\/releases\/download\/(\d{4}\.\d{2}\.\d{2}(?:\.\d+)?)\//);
  return m ? m[1] : '';
}

/**
 * Piso anti-downgrade do yt-dlp (sc-02), aplicado ANTES de baixar/executar
 * o binário novo: candidato e atual são datas AAAA.MM.DD comparáveis.
 * Candidato ilegível ou mais antigo que o atual/piso do manifesto embutido
 * é recusado sem executar nada.
 */
function assertYtDlpNotDowngrade(candidateVersion, currentVersion, manifestVersion) {
  const cand = String(candidateVersion || '').trim();
  if (!/^\d{4}\.\d{2}\.\d{2}/.test(cand)) {
    throw new AppError('BIN_SUMS', 'Não consegui confirmar a versão nova do yt-dlp. Nada foi alterado.');
  }
  for (const floor of [currentVersion, manifestVersion]) {
    const f = String(floor || '').trim();
    if (/^\d{4}\.\d{2}\.\d{2}/.test(f) && cand.slice(0, 10) < f.slice(0, 10)) {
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
    throw new AppError('BIN_PORTABLE', 'Na versão portátil o yt-dlp usado é o embutido, por segurança. Atualize o ZYPA inteiro ou use a versão instalada.');
  }
  const current = await toolInfo('yt-dlp.exe', YTDLP_VERSION_ARGS,
    (r) => (r.out || r.err || '').trim().split(/\r?\n/)[0].slice(0, 40) || null);
  // 🔒 sc-02: a versão candidata vem do redirect validado de
  // latest/download (tag da release), e o piso é aplicado antes de baixar
  // e — principalmente — antes de EXECUTAR o binário novo com --version.
  const { text: sums, finalUrl } = await fetchTextWithFinalUrl(YTDLP_LATEST_SUMS,
    { timeoutMs: 20000, maxBytes: 128 * 1024 });
  const man = readManifest();
  const candidate = assertYtDlpNotDowngrade(
    parseYtDlpVersionFromUrl(finalUrl),
    current.version,
    man && man.ytdlp && man.ytdlp.version
  );
  const want = parseSums(sums, 'yt-dlp.exe');
  if (!want) throw new AppError('BIN_SUMS', 'Não consegui validar a versão nova do yt-dlp.');
  const dir = writableBinDir();
  const tmp = path.join(dir, 'yt-dlp.exe.new');
  try { fs.rmSync(tmp, { force: true }); } catch {}
  try {
    await downloadToFile(YTDLP_LATEST_EXE, tmp, {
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
    if (String(version).trim().slice(0, 10) !== candidate.slice(0, 10)) {
      throw new AppError('BIN_SUMS', 'A versão baixada do yt-dlp não confere com a anunciada. Nada foi alterado.');
    }
    const dest = path.join(dir, 'yt-dlp.exe');
    try { fs.rmSync(dest + '.old', { force: true }); } catch {}
    if (fs.existsSync(dest)) {
      try { fs.renameSync(dest, dest + '.old'); } catch {}
    }
    fs.renameSync(tmp, dest);
    try { fs.rmSync(dest + '.old', { force: true }); } catch {}
    recordInstalled('yt-dlp.exe', got, version);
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
  extractZipSafe
};
