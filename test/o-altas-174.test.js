'use strict';

// Frente 2 (1.7.4): achados altos A1–A4 + declarados de
// lib/binaries.js e lib/updater.js. Cada teste é a regressão de um item.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { loadLib } = require('./a-electron-stub');
const { manifestPayload } = require('../lib/version');
const ytdlp = require('../lib/ytdlp');

function sha256buf(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}
function sha256(file) {
  return sha256buf(fs.readFileSync(file));
}

// Exe falso: 'MZ' (looksLikeExe) + versão na 2ª linha (runner mockado
// devolve a 2ª linha) + tamanho acima dos mínimos de probe/verificação.
function fakeExeContent(versionLine, size = 110 * 1024) {
  const head = Buffer.from('MZ\n' + versionLine + '\n');
  return Buffer.concat([head, Buffer.alloc(Math.max(0, size - head.length), 0x23)]);
}
function fakeExe(file, versionLine, size) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, fakeExeContent(versionLine, size));
  return file;
}

function setupBinaries({ portable = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zypa-o-bin-'));
  const resources = path.join(root, 'resources');
  const bundled = path.join(resources, 'bin');
  const userData = path.join(root, 'userData');
  fs.mkdirSync(bundled, { recursive: true });
  fs.mkdirSync(path.join(userData, 'bin'), { recursive: true });
  process.resourcesPath = resources;
  if (portable) process.env.PORTABLE_EXECUTABLE_DIR = root;
  else delete process.env.PORTABLE_EXECUTABLE_DIR;

  const net = {
    downloadCalls: [],
    fetchResult: null,
    nextContent: null,
    async fetchTextWithFinalUrl() { return net.fetchResult; },
    async downloadToFile(url, dest) {
      net.downloadCalls.push(url);
      fs.writeFileSync(dest, net.nextContent);
      return { path: dest, bytes: net.nextContent.length, sha256: 'x' };
    },
    sha256File: async (file) => sha256(file)
  };
  const runner = {
    probeFailuresLeft: 0,
    tarListing: '',
    tarExtract: null,
    extractCalls: 0,
    async runCapture(file, args) {
      if (String(file).endsWith('tar.exe')) {
        if (args[0] === '-tvf') return { code: 0, out: runner.tarListing, err: '' };
        runner.extractCalls++;
        if (runner.tarExtract) runner.tarExtract(args[args.indexOf('-C') + 1]);
        return { code: 0, out: '', err: '' };
      }
      if (runner.probeFailuresLeft > 0) {
        runner.probeFailuresLeft--;
        return { code: 1, out: '', err: 'transient' };
      }
      const lines = fs.readFileSync(file, 'utf8').slice(0, 200).split('\n');
      if (!lines[1]) return { code: 1, out: '', err: 'broken' };
      return { code: 0, out: lines[1] + '\n', err: '' };
    },
    systemExe: (name) => name
  };
  const binaries = loadLib('binaries.js', {
    electron: { app: { isPackaged: true, getPath: () => userData } },
    netDownload: net,
    runner
  });
  return { root, bundled, userData, writable: path.join(userData, 'bin'), net, runner, binaries };
}

function cleanupBin(ctx) {
  delete process.env.PORTABLE_EXECUTABLE_DIR;
  fs.rmSync(ctx.root, { recursive: true, force: true });
}

function record(ctx, name, file, version) {
  const recFile = path.join(ctx.writable, 'installed.json');
  let rec = {};
  try { rec = JSON.parse(fs.readFileSync(recFile, 'utf8')); } catch {}
  rec[name] = { sha256: sha256(file), version, at: new Date().toISOString() };
  fs.writeFileSync(recFile, JSON.stringify(rec));
}

function writeManifest(ctx, manifest) {
  fs.writeFileSync(path.join(ctx.bundled, 'manifest.json'), JSON.stringify(manifest));
}

// ---------- A1: portátil sem embutido não executa gravável sem pin ----------

test('A1: portátil SEM embutido ignora gravável com registro plantado (sem pin)', async () => {
  const ctx = setupBinaries({ portable: true });
  try {
    const planted = fakeExe(path.join(ctx.writable, 'yt-dlp.exe'), '2026.12.06');
    record(ctx, 'yt-dlp.exe', planted, '2026.12.06');
    // Sem manifesto/pin: registro na mesma pasta gravável não basta.
    const r = await ctx.binaries.resolveExeVerified('yt-dlp.exe');
    assert.equal(r.source, 'ausente');
    assert.notEqual(r.path, planted);
    const sync = ctx.binaries.resolveExe('yt-dlp.exe');
    assert.equal(sync.source, 'ausente');
    assert.notEqual(sync.path, planted);
    const deps = await ctx.binaries.checkDependencies();
    assert.equal(deps.ytDlp.exists, false);
  } finally { cleanupBin(ctx); }
});

test('A1: portátil sem embutido aceita reparo que confere com o pin', async () => {
  const ctx = setupBinaries({ portable: true });
  try {
    const repaired = fakeExe(path.join(ctx.writable, 'yt-dlp.exe'), '2026.12.06');
    record(ctx, 'yt-dlp.exe', repaired, '2026.12.06');
    writeManifest(ctx, {
      ytdlp: {
        version: '2026.12.06',
        url: 'https://github.com/yt-dlp/yt-dlp/releases/download/2026.12.06/yt-dlp.exe',
        sha256: sha256(repaired)
      }
    });
    const r = await ctx.binaries.resolveExeVerified('yt-dlp.exe');
    assert.equal(r.path, repaired);
    assert.equal(r.source, 'atualizado');
  } finally { cleanupBin(ctx); }
});

// ---------- A3: extensão final por modo ----------

test('A3: MP3 não conclui com capa .webp nem com .mp4/.mkv; acha o .mp3', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zypa-o-a3-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const startedAt = Date.now() - 1000;
  const cover = path.join(dir, 'musica.webp');
  fs.writeFileSync(cover, 'capa');
  assert.equal(ytdlp.validateDownloadedFile(
    { candidate: cover, folder: dir, base: 'musica', mode: 'mp3', startedAt }, fs), '',
    'só a capa na pasta: nada conclui');
  const mp4 = path.join(dir, 'musica.mp4');
  fs.writeFileSync(mp4, 'video');
  assert.equal(ytdlp.validateDownloadedFile(
    { candidate: mp4, folder: dir, base: 'musica', mode: 'mp3', startedAt }, fs), '');
  const mp3 = path.join(dir, 'musica.mp3');
  fs.writeFileSync(mp3, 'audio');
  assert.equal(ytdlp.validateDownloadedFile(
    { candidate: cover, folder: dir, base: 'musica', mode: 'mp3', startedAt }, fs),
    fs.realpathSync(mp3), 'candidato capa cai para o mp3 real da pasta');
});

test('A3: MP4 não conclui com .m4a/.mp3/capa; sem modo, capa também não', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zypa-o-a3-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const startedAt = Date.now() - 1000;
  for (const ext of ['.m4a', '.mp3', '.webp', '.jpg', '.ytdl']) {
    const f = path.join(dir, 'video' + ext);
    fs.writeFileSync(f, 'x');
    assert.equal(ytdlp.validateDownloadedFile(
      { candidate: f, folder: dir, base: 'video', mode: 'mp4', startedAt }, fs), '', ext);
  }
  fs.writeFileSync(path.join(dir, 'capa.webp'), 'x');
  assert.equal(ytdlp.validateDownloadedFile(
    { candidate: path.join(dir, 'capa.webp'), folder: dir, base: 'capa', startedAt }, fs), '',
    'sem modo informado, capa continua recusada');
  const mkv = path.join(dir, 'video.mkv');
  fs.writeFileSync(mkv, 'video');
  assert.equal(ytdlp.validateDownloadedFile(
    { candidate: mkv, folder: dir, base: 'video', mode: 'mp4', startedAt }, fs),
    fs.realpathSync(mkv), 'container conversível do modo certo segue p/ conversão');
});

// ---------- A4: update do yt-dlp pela cadeia de redirects ----------

test('A4: tag vem do redirect intermediário; exe baixa da mesma release', async () => {
  const ctx = setupBinaries();
  try {
    fakeExe(path.join(ctx.bundled, 'yt-dlp.exe'), '2026.12.01');
    const newExe = fakeExeContent('2026.12.08', 1100 * 1024);
    ctx.net.nextContent = newExe;
    // Cadeia real do GitHub: latest -> download/<tag>/ -> release-assets
    // (assinada, sem tag). Antes só a final era lida: update sempre falhava.
    ctx.net.fetchResult = {
      text: `${sha256buf(newExe)}  yt-dlp.exe\n`,
      finalUrl: 'https://release-assets.githubusercontent.com/github-production-release-asset/1/abc?sig=xyz',
      redirectUrls: [
        'https://github.com/yt-dlp/yt-dlp/releases/download/2026.12.08/SHA2-256SUMS',
        'https://release-assets.githubusercontent.com/github-production-release-asset/1/abc?sig=xyz'
      ]
    };
    const r = await ctx.binaries.updateYtDlp();
    assert.equal(r.ok, true);
    assert.equal(r.version, '2026.12.08');
    assert.deepEqual(ctx.net.downloadCalls, [
      'https://github.com/yt-dlp/yt-dlp/releases/download/2026.12.08/yt-dlp.exe'
    ]);
    assert.equal(sha256(path.join(ctx.writable, 'yt-dlp.exe')), sha256buf(newExe));
  } finally { cleanupBin(ctx); }
});

test('A4: parse de versão só aceita a URL marcada do repositório oficial', () => {
  const ctx = setupBinaries();
  try {
    const parse = ctx.binaries.parseYtDlpVersionFromUrl;
    assert.equal(parse('https://github.com/yt-dlp/yt-dlp/releases/download/2026.12.08.1/yt-dlp.exe'),
      '2026.12.08.1');
    assert.equal(parse('https://release-assets.githubusercontent.com/x/releases/download/2026.12.08/yt-dlp.exe'), '');
    assert.equal(parse('https://github.com/outro/repo/releases/download/2026.12.08/yt-dlp.exe'), '');
    assert.equal(parse('https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe'), '');
  } finally { cleanupBin(ctx); }
});

// ---------- binaries: declarados ----------

test('binaries: downgrade no mesmo dia (sufixo .n) é recusado', () => {
  const ctx = setupBinaries();
  try {
    const assertFloor = ctx.binaries.assertYtDlpNotDowngrade;
    assert.throws(() => assertFloor('2026.12.06', '2026.12.06.2', ''), /antiga/i);
    assert.throws(() => assertFloor('2026.12.06.1', '2026.12.06.2', ''), /antiga/i);
    assert.equal(assertFloor('2026.12.06.2', '2026.12.06.2', ''), '2026.12.06.2');
    assert.equal(assertFloor('2026.12.06.3', '2026.12.06', ''), '2026.12.06.3');
  } finally { cleanupBin(ctx); }
});

test('binaries: checkDependencies reporta ausente em vez de lançar (bin é junction)', async () => {
  const ctx = setupBinaries();
  try {
    fakeExe(path.join(ctx.bundled, 'yt-dlp.exe'), '2026.12.06');
    fakeExe(path.join(ctx.bundled, 'ffmpeg.exe'), 'ffmpeg version 7.0');
    fakeExe(path.join(ctx.bundled, 'ffprobe.exe'), 'ffprobe version 7.0');
    // userData/bin vira symlink plantado: writableBinDir lança.
    fs.rmSync(ctx.writable, { recursive: true, force: true });
    const elsewhere = path.join(ctx.root, 'elsewhere');
    fs.mkdirSync(elsewhere);
    fs.symlinkSync(elsewhere, ctx.writable, 'junction');
    const deps = await ctx.binaries.checkDependencies();
    assert.equal(deps.ytDlp.exists, true, 'embutido continua reportado');
    assert.equal(deps.allOk, true);
  } finally { cleanupBin(ctx); }
});

test('binaries: falha transitória do probe não fica cacheada', async () => {
  const ctx = setupBinaries({ portable: true });
  try {
    const bundled = fakeExe(path.join(ctx.bundled, 'yt-dlp.exe'), '2026.12.06');
    const repaired = fakeExe(path.join(ctx.writable, 'yt-dlp.exe'), '2026.12.06');
    record(ctx, 'yt-dlp.exe', repaired, '2026.12.06');
    writeManifest(ctx, {
      ytdlp: {
        version: '2026.12.06',
        url: 'https://github.com/yt-dlp/yt-dlp/releases/download/2026.12.06/yt-dlp.exe',
        sha256: sha256(repaired)
      }
    });
    ctx.runner.probeFailuresLeft = 1; // antivírus/timeout uma vez
    let r = await ctx.binaries.resolveExeVerified('yt-dlp.exe');
    assert.equal(r.path, repaired, 'probe falhou: reparo verificado assume');
    r = await ctx.binaries.resolveExeVerified('yt-dlp.exe');
    assert.equal(r.path, bundled, 're-probe: embutido saudável volta a vencer');
  } finally { cleanupBin(ctx); }
});

test('binaries: troca com falha no registro restaura binário e registro antigos', async () => {
  const ctx = setupBinaries();
  try {
    const oldExe = fakeExe(path.join(ctx.writable, 'yt-dlp.exe'), '2026.12.01', 1100 * 1024);
    record(ctx, 'yt-dlp.exe', oldExe, '2026.12.01');
    const oldHash = sha256(oldExe);
    const newExe = fakeExeContent('2026.12.08', 1100 * 1024);
    writeManifest(ctx, {
      ytdlp: {
        version: '2026.12.08',
        url: 'https://github.com/yt-dlp/yt-dlp/releases/download/2026.12.08/yt-dlp.exe',
        sha256: sha256buf(newExe)
      }
    });
    ctx.net.nextContent = newExe;
    // Registro impossível de gravar: installed.json é uma pasta.
    fs.rmSync(path.join(ctx.writable, 'installed.json'));
    fs.mkdirSync(path.join(ctx.writable, 'installed.json'));
    await assert.rejects(() => ctx.binaries.installYtDlp(), /registrar/i);
    assert.equal(sha256(oldExe), oldHash, 'binário antigo restaurado, não o novo sem registro');
    assert.equal(fs.readdirSync(ctx.writable).filter((n) => n.includes('.old-')).length, 0,
      'sem backup esquecido');
  } finally { cleanupBin(ctx); }
});

test('binaries: par ffmpeg/ffprobe não fica metade novo em falha', async () => {
  const ctx = setupBinaries();
  try {
    const oldFf = fakeExe(path.join(ctx.writable, 'ffmpeg.exe'), 'ffmpeg version 6.0', 600 * 1024);
    const oldFp = fakeExe(path.join(ctx.writable, 'ffprobe.exe'), 'ffprobe version 6.0', 600 * 1024);
    record(ctx, 'ffmpeg.exe', oldFf, '6.0');
    record(ctx, 'ffprobe.exe', oldFp, '6.0');
    const oldFfHash = sha256(oldFf);
    const oldFpHash = sha256(oldFp);
    const zipContent = Buffer.from('zip-falso');
    writeManifest(ctx, {
      ffmpeg: {
        url: 'https://github.com/BtbN/FFmpeg-Builds/releases/download/x/ffmpeg.zip',
        sha256: sha256buf(zipContent)
      }
    });
    ctx.net.nextContent = zipContent;
    ctx.runner.tarListing = [
      '-rw-r--r-- 0 user group 700000 Jan 01 2026 bin/ffmpeg.exe',
      '-rw-r--r-- 0 user group 700000 Jan 01 2026 bin/ffprobe.exe',
      '-rw-r--r-- 0 user group 100 Jan 01 2026 LICENSE.txt'
    ].join('\n');
    ctx.runner.tarExtract = (dest) => {
      fakeExe(path.join(dest, 'bin', 'ffmpeg.exe'), 'ffmpeg version 7.0', 600 * 1024);
      fakeExe(path.join(dest, 'bin', 'ffprobe.exe'), 'ffprobe version 7.0', 600 * 1024);
      fs.writeFileSync(path.join(dest, 'LICENSE.txt'), 'LGPL');
    };
    // Falha no registro depois dos renames: par antigo volta inteiro.
    fs.rmSync(path.join(ctx.writable, 'installed.json'));
    fs.mkdirSync(path.join(ctx.writable, 'installed.json'));
    await assert.rejects(() => ctx.binaries.installFfmpeg(), /registrar/i);
    assert.equal(sha256(oldFf), oldFfHash);
    assert.equal(sha256(oldFp), oldFpHash);
  } finally { cleanupBin(ctx); }
});

test('binaries: extração recusa linha ilegível (não subconta o teto)', async () => {
  const ctx = setupBinaries();
  try {
    ctx.runner.tarListing = [
      '-rw-r--r-- 0 user group 100 Jan 01 2026 bin/ffmpeg.exe',
      '??? entrada sem formato bsdtar'
    ].join('\n');
    const dest = path.join(ctx.root, 'extract');
    await assert.rejects(() => ctx.binaries.extractZipSafe('x.zip', dest), /ilegível/i);
    assert.equal(ctx.runner.extractCalls, 0, 'nem extrai');
  } finally { cleanupBin(ctx); }
});

test('binaries: extração confere o disco depois (listagem pode mentir)', async () => {
  const ctx = setupBinaries();
  try {
    ctx.runner.tarListing = '-rw-r--r-- 0 user group 10 Jan 01 2026 bin/ffmpeg.exe';
    ctx.runner.tarExtract = (dest) => {
      fs.mkdirSync(path.join(dest, 'bin'), { recursive: true });
      fs.writeFileSync(path.join(dest, 'bin', 'ffmpeg.exe'), Buffer.alloc(4096));
    };
    const dest = path.join(ctx.root, 'extract');
    await assert.rejects(
      () => ctx.binaries.extractZipSafe('x.zip', dest, { maxBytes: 1024 }),
      /grande demais/i);
    assert.equal(fs.existsSync(dest), false, 'árvore recusada é apagada');
  } finally { cleanupBin(ctx); }
});

// ---------- updater: A2 + declarados ----------

const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' });

function signedManifest(version, overrides = {}) {
  const setupContent = Buffer.from(`setup-${version}`);
  const portableContent = Buffer.from(`portable-${version}`);
  const manifest = {
    version,
    notes: 'teste',
    url: `https://github.com/WANDERLEY-MRX/ZYPA/releases/download/v${version}/ZYPA-Setup-${version}.exe`,
    sha256: sha256buf(setupContent),
    size: setupContent.length,
    expiresAt: new Date(Date.now() + 180 * 86400000).toISOString(),
    portable: {
      url: `https://github.com/WANDERLEY-MRX/ZYPA/releases/download/v${version}/ZYPA-Portable-${version}.exe`,
      sha256: sha256buf(portableContent),
      size: portableContent.length
    },
    ...overrides
  };
  manifest.signature = crypto.sign(
    null, Buffer.from(manifestPayload(manifest), 'utf8'), privateKey).toString('base64');
  return manifest;
}

function setupUpdater({ portable = false, portableDirName = 'portable' } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zypa-o-upd-'));
  const userData = path.join(root, 'userData');
  const portableDir = path.join(root, portableDirName);
  fs.mkdirSync(userData, { recursive: true });
  fs.mkdirSync(portableDir, { recursive: true });
  if (portable) process.env.PORTABLE_EXECUTABLE_DIR = portableDir;
  else delete process.env.PORTABLE_EXECUTABLE_DIR;
  const net = {
    manifest: null,
    downloads: [],
    destExistedAtDownload: [],
    async fetchJson() { return net.manifest; },
    async downloadToFile(url, dest) {
      net.downloads.push(url);
      net.destExistedAtDownload.push(fs.existsSync(dest));
      const content = url.includes('Portable')
        ? Buffer.from(`portable-${url.match(/Portable-([\d.]+)\.exe/)[1]}`)
        : Buffer.from(`setup-${url.match(/Setup-([\d.]+)\.exe/)[1]}`);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, content);
      return { path: dest, bytes: content.length, sha256: 'x' };
    },
    sha256File: async (file) => sha256(file)
  };
  const opened = [];
  const updater = loadLib('updater.js', {
    electron: {
      app: {
        isPackaged: true,
        getPath: () => userData,
        getVersion: () => '1.6.1',
        quit: () => {}
      },
      shell: { openPath: async (p) => { opened.push(p); return ''; } }
    },
    netDownload: net,
    updatePubkey: { publicKey: publicKeyPem }
  });
  return { root, userData, portableDir, net, opened, updater };
}

function cleanupUpd(ctx) {
  delete process.env.PORTABLE_EXECUTABLE_DIR;
  fs.rmSync(ctx.root, { recursive: true, force: true });
}

test('A2: lançamento portátil não injeta comando com pasta com & e espaços', () => {
  const ctx = setupUpdater({ portable: true });
  const savedRoot = process.env.SystemRoot;
  const savedPath = process.env.PATH;
  try {
    process.env.SystemRoot = '\\\\atacante\\share';
    process.env.PATH = 'C:\\pasta-plantada;' + (savedPath || '');
    const dest = 'C:\\Meus Apps & calc\\ZYPA-Portable-1.7.0.exe';
    const launch = ctx.updater.buildPortableLaunch(dest);
    assert.equal(launch.cmd, 'C:\\Windows\\System32\\cmd.exe',
      'SystemRoot plantado (UNC) cai para C:\\Windows');
    const joined = launch.args.join(' ');
    assert.ok(!joined.includes(dest), 'destino não entra no texto do comando');
    assert.ok(joined.includes('"%ZYPA_UPDATE_DEST%"'), 'variável entre aspas');
    assert.ok(joined.includes('"C:\\Windows\\System32\\timeout.exe"'),
      'timeout por caminho absoluto');
    assert.equal(launch.options.env.ZYPA_UPDATE_DEST, dest);
    assert.equal(launch.options.env.SystemRoot, 'C:\\Windows');
    assert.ok(!launch.options.env.PATH.includes('pasta-plantada'),
      'PATH herdado não resolve executável');
    assert.equal(launch.options.env.ComSpec, undefined);
    assert.equal(launch.options.cwd, 'C:\\Windows\\System32');
    assert.equal(launch.options.windowsVerbatimArguments, true);
  } finally {
    if (savedRoot === undefined) delete process.env.SystemRoot;
    else process.env.SystemRoot = savedRoot;
    process.env.PATH = savedPath;
    cleanupUpd(ctx);
  }
});

test('A2: update portátil em pasta com & baixa para o lugar certo', async () => {
  const ctx = setupUpdater({ portable: true, portableDirName: 'pasta & teste' });
  try {
    ctx.net.manifest = signedManifest('1.7.0');
    assert.equal((await ctx.updater.checkForUpdates('1.6.1')).status, 'available');
    const result = await ctx.updater.downloadPendingUpdate();
    assert.equal(result.ok, true);
    assert.equal(path.dirname(result.path), ctx.portableDir);
    assert.equal(fs.readFileSync(result.path, 'utf8'), 'portable-1.7.0');
  } finally { cleanupUpd(ctx); }
});

test('updater: piso com prova vencida não trava update legítimo menor', async () => {
  const ctx = setupUpdater();
  try {
    const expiredProof = signedManifest('1.8.0', {
      expiresAt: new Date(Date.now() - 86400000).toISOString()
    });
    fs.writeFileSync(path.join(ctx.userData, 'update-floor.json'),
      JSON.stringify({ highestSeen: '1.8.0', manifest: expiredProof }));
    ctx.net.manifest = signedManifest('1.7.0');
    assert.equal((await ctx.updater.checkForUpdates('1.6.1')).status, 'available');
  } finally { cleanupUpd(ctx); }
});

test('updater: piso legado plantado à frente não bloqueia a linha real', async () => {
  const ctx = setupUpdater();
  try {
    fs.writeFileSync(path.join(ctx.userData, 'update-floor.json'),
      JSON.stringify({ highestSeen: '1.20.0' }));
    ctx.net.manifest = signedManifest('1.7.0');
    assert.equal((await ctx.updater.checkForUpdates('1.6.1')).status, 'available');
  } finally { cleanupUpd(ctx); }
});

test('updater: manifesto não oferecido não sobe o piso', async () => {
  const ctx = setupUpdater({ portable: true });
  try {
    const noPortable = signedManifest('1.7.0');
    delete noPortable.portable;
    noPortable.signature = crypto.sign(
      null, Buffer.from(manifestPayload(noPortable), 'utf8'), privateKey).toString('base64');
    ctx.net.manifest = noPortable;
    assert.equal((await ctx.updater.checkForUpdates('1.6.1')).code, 'UPDATE_PORTABLE_MISSING');
    assert.equal(fs.existsSync(path.join(ctx.userData, 'update-floor.json')), false);
    // Correção menor publicada depois continua oferecível.
    ctx.net.manifest = signedManifest('1.6.5');
    assert.equal((await ctx.updater.checkForUpdates('1.6.1')).status, 'available');
  } finally { cleanupUpd(ctx); }
});

test('updater: downloadPendingUpdate revalida o piso anti-replay', async () => {
  const ctx = setupUpdater();
  try {
    ctx.net.manifest = signedManifest('1.7.0');
    assert.equal((await ctx.updater.checkForUpdates('1.6.1')).status, 'available');
    // Piso sobe depois da checagem (outra checagem viu 1.8.0 assinada).
    fs.writeFileSync(path.join(ctx.userData, 'update-floor.json'),
      JSON.stringify({ highestSeen: '1.8.0', manifest: signedManifest('1.8.0') }));
    await assert.rejects(() => ctx.updater.downloadPendingUpdate(), /mais antiga/i);
    assert.equal(ctx.net.downloads.length, 0, 'nada baixou');
    assert.equal(ctx.updater.getPending(), null);
  } finally { cleanupUpd(ctx); }
});

test('updater: destino reservado não sobrescreve arquivo alheio', async () => {
  const ctx = setupUpdater();
  try {
    const updates = path.join(ctx.userData, 'updates');
    fs.mkdirSync(updates, { recursive: true });
    const alheio = path.join(updates, 'ZYPA-Setup-1.7.0.exe');
    fs.writeFileSync(alheio, 'arquivo-do-usuario');
    ctx.net.manifest = signedManifest('1.7.0');
    await ctx.updater.checkForUpdates('1.6.1');
    const result = await ctx.updater.downloadPendingUpdate();
    assert.notEqual(result.path, alheio);
    assert.equal(fs.readFileSync(alheio, 'utf8'), 'arquivo-do-usuario', 'intacto');
    assert.equal(fs.readFileSync(result.path, 'utf8'), 'setup-1.7.0');
    assert.deepEqual(ctx.net.destExistedAtDownload, [true],
      'destino já estava reservado (placeholder) quando o download começou');
  } finally { cleanupUpd(ctx); }
});
