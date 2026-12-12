// Baixa e valida os binários embutidos no instalador.
// - yt-dlp.exe: release fixada + SHA-256 do SHA2-256SUMS oficial
// - ffmpeg/ffprobe: build LGPL fixado (FFmpeg-Builds/FFmpeg-Builds) +
//   SHA-256 do zip E de cada exe extraído (pin em binaries.json)
// Uso: node scripts/fetch-binaries.js
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const https = require('https');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const BIN = path.join(ROOT, 'bin');
const PINS = require('./binaries.json');
const FF_ZIP = path.join(BIN, 'ffmpeg-lgpl.zip');
const FF_TMP = path.join(BIN, 'ffmpeg-tmp');

function log(...a) { console.log('[bin]', ...a); }
function sha256File(p) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    const s = fs.createReadStream(p);
    s.on('error', reject);
    s.on('data', d => h.update(d));
    s.on('end', () => resolve(h.digest('hex')));
  });
}
async function verify(p, expected) {
  if (!fs.existsSync(p)) return false;
  const got = await sha256File(p);
  if (got !== String(expected || '').toLowerCase()) {
    log('hash inválido:', path.basename(p), got.slice(0, 12), '≠', expected.slice(0, 12));
    return false;
  }
  return true;
}
/**
 * Substitui dest pelo tmp sem quebrar no Windows quando dest já existe
 * (rename sobre existente falha com EPERM se o destino estiver em uso/
 * somente leitura): move o antigo p/ backup, põe o novo, apaga o backup;
 * se algo falhar no meio, restaura o antigo.
 */
function replaceFileSync(tmp, dest, fsImpl = fs) {
  const backup = dest + '.old-' + process.pid;
  let backedUp = false;
  try {
    try { fsImpl.renameSync(dest, backup); backedUp = true; } catch (e) {
      if (!e || e.code !== 'ENOENT') throw e;
    }
    try {
      fsImpl.renameSync(tmp, dest);
    } catch (e) {
      if (backedUp) { try { fsImpl.renameSync(backup, dest); } catch {} }
      throw e;
    }
    if (backedUp) { try { fsImpl.rmSync(backup, { force: true }); } catch {} }
  } catch (e) {
    try { fsImpl.rmSync(tmp, { force: true }); } catch {}
    throw e;
  }
}

const DOWNLOAD_HOSTS = new Set(['github.com', 'objects.githubusercontent.com',
  'release-assets.githubusercontent.com', 'github-releases.githubusercontent.com']);
function download(url, dest, redirects = 0) {
  return new Promise((resolve, reject) => {
    if (redirects > 8) return reject(new Error('redirects demais'));
    let u;
    try { u = new URL(url); } catch { return reject(new Error('URL inválida')); }
    if (u.protocol !== 'https:') return reject(new Error('somente HTTPS'));
    if (!DOWNLOAD_HOSTS.has(u.hostname.toLowerCase())) {
      return reject(new Error('host de download não permitido: ' + u.hostname));
    }
    const tmp = dest + '.part-' + process.pid;
    const req = https.get(u, { headers: { 'User-Agent': 'ZYPA-build/1.5' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        const next = new URL(res.headers.location, u).toString();
        return download(next, dest, redirects + 1).then(resolve, reject);
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error('HTTP ' + res.statusCode + ' em ' + u.hostname + u.pathname));
      }
      const total = parseInt(res.headers['content-length'] || '0', 10);
      if (total > 500 * 1024 * 1024) { res.resume(); return reject(new Error('arquivo grande demais')); }
      let done = 0;
      const out = fs.createWriteStream(tmp, { flags: 'wx' });
      res.on('data', (c) => {
        done += c.length;
        if (done > 500 * 1024 * 1024) { req.destroy(new Error('arquivo grande demais')); return; }
        if (total && done % (8 * 1024 * 1024) < c.length) {
          log(`${path.basename(dest)} ${(done / 1048576).toFixed(1)}/${(total / 1048576).toFixed(1)} MB`);
        }
      });
      res.pipe(out);
      out.on('finish', () => out.close(() => {
        try { replaceFileSync(tmp, dest); resolve(); }
        catch (e) { reject(e); }
      }));
      const failDl = (e) => { try { fs.rmSync(tmp, { force: true }); } catch {} reject(e); };
      out.on('error', failDl);
      res.on('error', failDl);
    });
    req.on('error', (e) => {
      try { fs.rmSync(dest + '.part-' + process.pid, { force: true }); } catch {}
      reject(e);
    });
    req.setTimeout(120000, () => { try { req.destroy(new Error('timeout')); } catch {} });
  });
}

async function ensureYtDlp() {
  const dest = path.join(BIN, 'yt-dlp.exe');
  if (await verify(dest, PINS.ytdlp.sha256)) { log('yt-dlp ok'); return; }
  log('baixando yt-dlp', PINS.ytdlp.version);
  await download(PINS.ytdlp.url, dest);
  if (!(await verify(dest, PINS.ytdlp.sha256))) throw new Error('SHA-256 do yt-dlp não confere');
  log('yt-dlp pronto');
}

// 🔒 Valida a listagem do zip ANTES de extrair (zip-slip / link plantado):
// nenhuma entrada absoluta, com drive, com ".." ou com separador invertido
// suspeito; teto de entradas. O zip já é pinado por hash — isto é defesa em
// profundidade contra um zip pinado errado no futuro.
function validateZipEntries(entries) {
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new Error('zip sem entradas');
  }
  if (entries.length > 500) throw new Error('zip com entradas demais: ' + entries.length);
  for (const raw of entries) {
    const name = String(raw || '');
    if (!name || name.includes('\0')) throw new Error('entrada inválida no zip');
    const norm = name.replace(/\\/g, '/');
    if (norm.startsWith('/') || /^[a-zA-Z]:/.test(norm)) {
      throw new Error('entrada absoluta no zip: ' + name);
    }
    if (norm.split('/').some((seg) => seg === '..')) {
      throw new Error('entrada com path traversal no zip: ' + name);
    }
  }
  return true;
}

function tarExePath() {
  // tar.exe existe no Windows 10 1803+ e extrai zip sem PowerShell/ExecutionPolicy.
  return process.platform === 'win32'
    ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe')
    : 'tar';
}

async function ensureFfmpeg() {
  const ff = path.join(BIN, 'ffmpeg.exe');
  const fp = path.join(BIN, 'ffprobe.exe');
  // 🔒 SC-01: exe existente só é reaproveitado se o SHA-256 DELE conferir com
  // o pin. Nenhum marcador em disco dispensa a verificação (marcador antigo é
  // removido: ele era plantável junto com exes falsos).
  try { fs.rmSync(path.join(BIN, '.ffmpeg-zip-sha256'), { force: true }); } catch {}
  if ((await verify(ff, PINS.ffmpeg.exeSha256)) &&
      (await verify(fp, PINS.ffmpeg.ffprobeSha256))) {
    log('ffmpeg/ffprobe ok (hash dos exes confere)');
    return;
  }
  if (!(await verify(FF_ZIP, PINS.ffmpeg.sha256))) {
    log('baixando ffmpeg LGPL', PINS.ffmpeg.version);
    await download(PINS.ffmpeg.url, FF_ZIP);
    if (!(await verify(FF_ZIP, PINS.ffmpeg.sha256))) throw new Error('SHA-256 do ffmpeg não confere');
  }
  const tarExe = tarExePath();
  const listing = execFileSync(tarExe, ['-tf', FF_ZIP], { encoding: 'utf8', windowsHide: true });
  validateZipEntries(listing.split(/\r?\n/).filter(Boolean));
  log('extraindo ffmpeg');
  fs.rmSync(FF_TMP, { recursive: true, force: true });
  fs.mkdirSync(FF_TMP, { recursive: true });
  execFileSync(tarExe, ['-xf', FF_ZIP, '-C', FF_TMP], { stdio: 'inherit', windowsHide: true });
  const found = [];
  const lic = [];
  (function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      // Symlink/junction dentro da extração nunca é copiado.
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) walk(p);
      else if (/^(ffmpeg|ffprobe)\.exe$/i.test(e.name)) found.push({ name: e.name.toLowerCase(), p });
      else if (/license|copying/i.test(e.name)) lic.push(p);
    }
  })(FF_TMP);
  for (const name of ['ffmpeg.exe', 'ffprobe.exe']) {
    const matches = found.filter((f) => f.name === name);
    if (matches.length !== 1) {
      fs.rmSync(FF_TMP, { recursive: true, force: true });
      throw new Error(`esperado exatamente 1 ${name} no zip, achei ${matches.length}`);
    }
  }
  if (!lic[0]) throw new Error('licença do ffmpeg não encontrada no zip');
  for (const f of found) fs.copyFileSync(f.p, path.join(BIN, f.name));
  fs.copyFileSync(lic[0], path.join(BIN, 'ffmpeg-LICENSE.txt'));
  fs.rmSync(FF_TMP, { recursive: true, force: true });
  // 🔒 Confere o hash dos exes DEPOIS de extrair/copiar; divergiu, apaga e falha.
  if (!(await verify(ff, PINS.ffmpeg.exeSha256)) ||
      !(await verify(fp, PINS.ffmpeg.ffprobeSha256))) {
    for (const f of [ff, fp]) { try { fs.rmSync(f, { force: true }); } catch {} }
    throw new Error('SHA-256 do ffmpeg.exe/ffprobe.exe extraído não confere com o pin');
  }
  log('ffmpeg/ffprobe prontos');
}

async function main() {
  fs.mkdirSync(BIN, { recursive: true });
  await ensureYtDlp();
  await ensureFfmpeg();
  const manifest = {
    generatedAt: new Date().toISOString(),
    ytdlp: { version: PINS.ytdlp.version, url: PINS.ytdlp.url, sha256: PINS.ytdlp.sha256 },
    ffmpeg: { version: PINS.ffmpeg.version, url: PINS.ffmpeg.url, sha256: PINS.ffmpeg.sha256, exeSha256: PINS.ffmpeg.exeSha256, ffprobeSha256: PINS.ffmpeg.ffprobeSha256, source: PINS.ffmpeg.source }
  };
  fs.writeFileSync(path.join(BIN, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  const sizes = ['yt-dlp.exe', 'ffmpeg.exe', 'ffprobe.exe'].map(n => {
    const p = path.join(BIN, n);
    return `${n} ${(fs.statSync(p).size / 1048576).toFixed(1)} MB`;
  });
  log('pronto:', sizes.join(' · '));
}

if (require.main === module) {
  main().catch(e => { console.error('[bin] ERRO:', e.message); process.exit(1); });
}
module.exports = { validateZipEntries, verify, replaceFileSync };
