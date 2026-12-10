// Baixa e valida os binários embutidos no instalador.
// - yt-dlp.exe: release fixada + SHA-256 do SHA2-256SUMS oficial
// - ffmpeg/ffprobe: build LGPL fixado + SHA-256 do zip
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
  if (got !== expected) {
    log('hash inválido:', path.basename(p), got.slice(0, 12), '≠', expected.slice(0, 12));
    return false;
  }
  return true;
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
        try { fs.renameSync(tmp, dest); resolve(); }
        catch (e) { reject(e); }
      }));
      out.on('error', reject);
    });
    req.on('error', reject);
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

async function ensureFfmpeg() {
  const ff = path.join(BIN, 'ffmpeg.exe');
  const fp = path.join(BIN, 'ffprobe.exe');
  // 🔒 Só reaproveita exe existente se o marcador provar que ele saiu do zip
  // com o hash pinado; senão baixa/extrai de novo (exe plantado não embarca).
  const marker = path.join(BIN, '.ffmpeg-zip-sha256');
  const markerOk = fs.existsSync(marker) &&
    fs.readFileSync(marker, 'utf8').trim() === PINS.ffmpeg.sha256;
  if (markerOk && fs.existsSync(ff) && fs.existsSync(fp)) { log('ffmpeg/ffprobe ok'); return; }
  if (!(await verify(FF_ZIP, PINS.ffmpeg.sha256))) {
    log('baixando ffmpeg LGPL', PINS.ffmpeg.version);
    await download(PINS.ffmpeg.url, FF_ZIP);
    if (!(await verify(FF_ZIP, PINS.ffmpeg.sha256))) throw new Error('SHA-256 do ffmpeg não confere');
  }
  log('extraindo ffmpeg');
  fs.rmSync(FF_TMP, { recursive: true, force: true });
  fs.mkdirSync(FF_TMP, { recursive: true });
  // tar.exe existe no Windows 10 1803+ e extrai zip sem PowerShell/ExecutionPolicy.
  const tarExe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
  execFileSync(tarExe, ['-xf', FF_ZIP, '-C', FF_TMP], { stdio: 'inherit', windowsHide: true });
  const found = [];
  (function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/^(ffmpeg|ffprobe)\.exe$/i.test(e.name)) found.push({ name: e.name.toLowerCase(), p });
    }
  })(FF_TMP);
  for (const f of found) fs.copyFileSync(f.p, path.join(BIN, f.name));
  const lic = [];
  (function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/license|copying/i.test(e.name)) lic.push(p);
    }
  })(FF_TMP);
  if (lic[0]) fs.copyFileSync(lic[0], path.join(BIN, 'ffmpeg-LICENSE.txt'));
  fs.rmSync(FF_TMP, { recursive: true, force: true });
  if (!fs.existsSync(ff) || !fs.existsSync(fp)) throw new Error('ffmpeg.exe/ffprobe.exe não encontrados no zip');
  fs.writeFileSync(marker, PINS.ffmpeg.sha256 + '\n');
  log('ffmpeg/ffprobe prontos');
}

async function main() {
  fs.mkdirSync(BIN, { recursive: true });
  await ensureYtDlp();
  await ensureFfmpeg();
  const manifest = {
    generatedAt: new Date().toISOString(),
    ytdlp: { version: PINS.ytdlp.version, url: PINS.ytdlp.url, sha256: PINS.ytdlp.sha256 },
    ffmpeg: { version: PINS.ffmpeg.version, url: PINS.ffmpeg.url, sha256: PINS.ffmpeg.sha256, source: PINS.ffmpeg.source }
  };
  fs.writeFileSync(path.join(BIN, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  const sizes = ['yt-dlp.exe', 'ffmpeg.exe', 'ffprobe.exe'].map(n => {
    const p = path.join(BIN, n);
    return `${n} ${(fs.statSync(p).size / 1048576).toFixed(1)} MB`;
  });
  log('pronto:', sizes.join(' · '));
}

main().catch(e => { console.error('[bin] ERRO:', e.message); process.exit(1); });
