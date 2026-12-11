'use strict';

// Frente A: f-02 (ffprobe no allOk), f-03 (portátil com embutido corrompido
// usa gravável verificado por hash registrado), sc-02 (piso yt-dlp antes
// de baixar/executar), trava de operação de binário.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { loadLib } = require('./a-electron-stub');

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

// Executável falso >100KB (tamanho mínimo do probe) que imprime a versão.
function fakeExe(file, versionLine, { broken = false } = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (broken) {
    fs.writeFileSync(file, 'x'.repeat(110 * 1024));
    return file;
  }
  if (process.platform !== 'win32') {
    const pad = '#'.repeat(110 * 1024);
    fs.writeFileSync(file, `#!/bin/sh\necho "${versionLine}"\n#${pad}\n`);
    fs.chmodSync(file, 0o755);
    return file;
  }
  // Windows: executável real que imprime e sai 0 com qualquer argumento
  // (hostname.exe ignora args; node.exe rejeita -version do ffmpeg).
  // Script #!/bin/sh não executa como .exe e quebrava o CI.
  fs.copyFileSync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'hostname.exe'), file);
  // hostname.exe tem ~20KB < mínimo de 100KB do probe: overlay de zeros no
  // fim do PE (Windows ignora) só p/ passar do tamanho mínimo.
  const size = fs.statSync(file).size;
  if (size < 110 * 1024) fs.appendFileSync(file, Buffer.alloc(110 * 1024 - size));
  fs.chmodSync(file, 0o755);
  return file;
}

function setup({ portable = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zypa-a-bin-'));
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
    downloadGate: null,
    async fetchTextWithFinalUrl() { return net.fetchResult; },
    async downloadToFile(url, dest) {
      net.downloadCalls.push(url);
      if (net.downloadGate) await net.downloadGate;
      fs.writeFileSync(dest, 'conteudo');
      return { path: dest, bytes: 8, sha256: 'x' };
    },
    sha256File: async (file) => sha256(file)
  };
  const binaries = loadLib('binaries.js', {
    electron: {
      app: { isPackaged: true, getPath: () => userData }
    },
    netDownload: net
  });
  return { root, bundled, userData, writable: path.join(userData, 'bin'), net, binaries };
}

function record(ctx, name, file, version) {
  const recFile = path.join(ctx.writable, 'installed.json');
  let rec = {};
  try { rec = JSON.parse(fs.readFileSync(recFile, 'utf8')); } catch {}
  rec[name] = { sha256: sha256(file), version, at: new Date().toISOString() };
  fs.writeFileSync(recFile, JSON.stringify(rec));
}

test('f-02: allOk exige ffprobe (ausente/corrompido não passa)', async () => {
  const ctx = setup();
  try {
    fakeExe(path.join(ctx.bundled, 'yt-dlp.exe'), '2026.12.06');
    fakeExe(path.join(ctx.bundled, 'ffmpeg.exe'), 'ffmpeg version 7.0');
    // ffprobe ausente: antes allOk era true e o merge falhava depois.
    let deps = await ctx.binaries.checkDependencies();
    assert.equal(deps.ytDlp.exists, true);
    assert.equal(deps.ffmpeg.exists, true);
    assert.equal(deps.ffprobe.exists, false);
    assert.equal(deps.allOk, false);
    fakeExe(path.join(ctx.bundled, 'ffprobe.exe'), 'ffprobe version 7.0');
    deps = await ctx.binaries.checkDependencies();
    assert.equal(deps.allOk, true);
  } finally {
    fs.rmSync(ctx.root, { recursive: true, force: true });
  }
});

test('f-03: portátil com embutido corrompido usa gravável verificado por hash', async () => {
  const ctx = setup({ portable: true });
  try {
    fakeExe(path.join(ctx.bundled, 'yt-dlp.exe'), '', { broken: true });
    const repaired = fakeExe(path.join(ctx.writable, 'yt-dlp.exe'), '2026.12.06');
    record(ctx, 'yt-dlp.exe', repaired, '2026.12.06');
    // R2: reparo portátil só executa com hash = pin do manifesto embutido.
    fs.writeFileSync(path.join(ctx.bundled, 'manifest.json'), JSON.stringify({
      ytdlp: { version: '2026.12.06', url: 'https://github.com/yt-dlp/yt-dlp/releases/download/2026.12.06/yt-dlp.exe', sha256: sha256(repaired) }
    }));
    const r = await ctx.binaries.resolveExeVerified('yt-dlp.exe');
    assert.equal(r.path, repaired);
    assert.equal(r.source, 'atualizado');
    const deps = await ctx.binaries.checkDependencies();
    assert.equal(deps.ytDlp.exists, true, 'sai do loop de boot');
  } finally {
    delete process.env.PORTABLE_EXECUTABLE_DIR;
    fs.rmSync(ctx.root, { recursive: true, force: true });
  }
});

test('f-03: gravável desconhecido nunca executa no portátil', async () => {
  const ctx = setup({ portable: true });
  try {
    // Embutido corrompido + gravável plantado SEM registro de instalação.
    const bundled = fakeExe(path.join(ctx.bundled, 'yt-dlp.exe'), '', { broken: true });
    fakeExe(path.join(ctx.writable, 'yt-dlp.exe'), '2026.12.06');
    let r = await ctx.binaries.resolveExeVerified('yt-dlp.exe');
    assert.equal(r.path, bundled, 'sem hash registrado, não executa o gravável');
    // Registro com hash que não confere também não executa.
    fs.writeFileSync(path.join(ctx.writable, 'installed.json'),
      JSON.stringify({ 'yt-dlp.exe': { sha256: 'a'.repeat(64), version: 'x' } }));
    r = await ctx.binaries.resolveExeVerified('yt-dlp.exe');
    assert.equal(r.path, bundled);
  } finally {
    delete process.env.PORTABLE_EXECUTABLE_DIR;
    fs.rmSync(ctx.root, { recursive: true, force: true });
  }
});

test('f-03: embutido saudável vence gravável verificado no portátil', async () => {
  const ctx = setup({ portable: true });
  try {
    const bundled = fakeExe(path.join(ctx.bundled, 'yt-dlp.exe'), '2026.12.06');
    const planted = fakeExe(path.join(ctx.writable, 'yt-dlp.exe'), '2026.12.06');
    record(ctx, 'yt-dlp.exe', planted, '2026.12.06');
    const r = await ctx.binaries.resolveExeVerified('yt-dlp.exe');
    assert.equal(r.path, bundled, 'pasta plantada não ganha execução com embutido são');
  } finally {
    delete process.env.PORTABLE_EXECUTABLE_DIR;
    fs.rmSync(ctx.root, { recursive: true, force: true });
  }
});

test('sc-02: piso anti-downgrade antes de baixar/executar o yt-dlp novo', async () => {
  const ctx = setup();
  try {
    fakeExe(path.join(ctx.bundled, 'yt-dlp.exe'), '2026.12.06');
    fs.writeFileSync(path.join(ctx.bundled, 'manifest.json'), JSON.stringify({
      ytdlp: {
        version: '2026.12.06',
        url: 'https://github.com/yt-dlp/yt-dlp/releases/download/2026.12.06/yt-dlp.exe',
        sha256: 'a'.repeat(64)
      }
    }));
    // latest apontando para versão antiga: recusa sem baixar nada.
    ctx.net.fetchResult = {
      text: `${'b'.repeat(64)}  yt-dlp.exe\n`,
      finalUrl: 'https://github.com/yt-dlp/yt-dlp/releases/download/2025.01.01/SHA2-256SUMS'
    };
    await assert.rejects(() => ctx.binaries.updateYtDlp(), /mais antiga/i);
    assert.equal(ctx.net.downloadCalls.length, 0, 'não baixou (logo, não executou) o binário novo');
    // Redirect sem versão identificável: fail-closed, também sem baixar.
    ctx.net.fetchResult = {
      text: `${'b'.repeat(64)}  yt-dlp.exe\n`,
      finalUrl: 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/SHA2-256SUMS'
    };
    await assert.rejects(() => ctx.binaries.updateYtDlp(), /confirmar a versão/i);
    assert.equal(ctx.net.downloadCalls.length, 0);
  } finally {
    fs.rmSync(ctx.root, { recursive: true, force: true });
  }
});

test('sc-02: parse de versão da URL e piso puros', () => {
  const ctx = setup();
  try {
    const { parseYtDlpVersionFromUrl, assertYtDlpNotDowngrade } = ctx.binaries;
    assert.equal(parseYtDlpVersionFromUrl(
      'https://github.com/yt-dlp/yt-dlp/releases/download/2026.12.08/yt-dlp.exe'), '2026.12.08');
    assert.equal(parseYtDlpVersionFromUrl('https://github.com/x'), '');
    assert.equal(assertYtDlpNotDowngrade('2026.12.08', '2026.12.06', '2026.12.06'), '2026.12.08');
    assert.throws(() => assertYtDlpNotDowngrade('2026.12.01', '2026.12.06', ''), /antiga/i);
    assert.throws(() => assertYtDlpNotDowngrade('', '2026.12.06', ''), /confirmar/i);
  } finally {
    fs.rmSync(ctx.root, { recursive: true, force: true });
  }
});

test('trava: segunda operação de binário concorrente é recusada', async () => {
  const ctx = setup();
  try {
    fs.writeFileSync(path.join(ctx.bundled, 'manifest.json'), JSON.stringify({
      ytdlp: {
        version: '2026.12.06',
        url: 'https://github.com/yt-dlp/yt-dlp/releases/download/2026.12.06/yt-dlp.exe',
        sha256: 'a'.repeat(64)
      }
    }));
    let release;
    ctx.net.downloadGate = new Promise((resolve) => { release = resolve; });
    const first = ctx.binaries.installYtDlp();
    first.catch(() => {}); // vai falhar no hash depois do gate; aqui importa a trava
    await assert.rejects(() => ctx.binaries.installFfmpeg(), /aguarde/i);
    await assert.rejects(() => ctx.binaries.updateYtDlp(), /aguarde/i);
    release();
    await assert.rejects(first, /verificação/i);
  } finally {
    fs.rmSync(ctx.root, { recursive: true, force: true });
  }
});
