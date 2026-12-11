'use strict';

// Frente A: f-10 (portátil recebe Portable), sc-04 (piso plantado não é
// DoS; piso com prova assinada bloqueia replay), sc-13 (trava de
// concorrência), onda-04 (manifesto expirado avisa sem instalar),
// onda-05 (limpeza de instaladores antigos).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { loadLib } = require('./a-electron-stub');
const { manifestPayload } = require('../lib/version');

const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' });

function signedManifest(version, overrides = {}) {
  const setupContent = Buffer.from(`setup-${version}`);
  const portableContent = Buffer.from(`portable-${version}`);
  const manifest = {
    version,
    notes: 'teste',
    url: `https://github.com/WANDERLEY-MRX/ZYPA/releases/download/v${version}/ZYPA-Setup-${version}.exe`,
    sha256: crypto.createHash('sha256').update(setupContent).digest('hex'),
    size: setupContent.length,
    expiresAt: new Date(Date.now() + 180 * 86400000).toISOString(),
    portable: {
      url: `https://github.com/WANDERLEY-MRX/ZYPA/releases/download/v${version}/ZYPA-Portable-${version}.exe`,
      sha256: crypto.createHash('sha256').update(portableContent).digest('hex'),
      size: portableContent.length
    },
    ...overrides
  };
  manifest.signature = crypto.sign(
    null, Buffer.from(manifestPayload(manifest), 'utf8'), privateKey).toString('base64');
  return { manifest, setupContent, portableContent };
}

function setup({ portable = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zypa-a-upd-'));
  const userData = path.join(root, 'userData');
  const portableDir = path.join(root, 'portable');
  fs.mkdirSync(userData, { recursive: true });
  fs.mkdirSync(portableDir, { recursive: true });
  if (portable) process.env.PORTABLE_EXECUTABLE_DIR = portableDir;
  else delete process.env.PORTABLE_EXECUTABLE_DIR;

  const net = {
    manifest: null,
    downloadGate: null,
    downloads: [],
    async fetchJson() { return net.manifest; },
    async downloadToFile(url, dest) {
      net.downloads.push(url);
      if (net.downloadGate) await net.downloadGate;
      const content = url.includes('Portable')
        ? Buffer.from(`portable-${url.match(/Portable-([\d.]+)\.exe/)[1]}`)
        : Buffer.from(`setup-${url.match(/Setup-([\d.]+)\.exe/)[1]}`);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, content);
      return { path: dest, bytes: content.length, sha256: 'x' };
    },
    sha256File: async (file) =>
      crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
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

function cleanup(ctx) {
  delete process.env.PORTABLE_EXECUTABLE_DIR;
  fs.rmSync(ctx.root, { recursive: true, force: true });
}

test('f-10: portátil baixa o Portable ao lado do exe, não o Setup', async () => {
  const ctx = setup({ portable: true });
  try {
    const { manifest } = signedManifest('1.7.0');
    ctx.net.manifest = manifest;
    const check = await ctx.updater.checkForUpdates('1.6.1');
    assert.equal(check.status, 'available');
    assert.equal(check.kind, 'portable');
    assert.equal(check.size, manifest.portable.size);
    const result = await ctx.updater.downloadPendingUpdate();
    assert.equal(result.kind, 'portable');
    assert.equal(path.dirname(result.path), ctx.portableDir,
      'ao lado do exe: compartilha a mesma ZYPA-Dados');
    assert.equal(path.basename(result.path), 'ZYPA-Portable-1.7.0.exe');
    assert.match(ctx.net.downloads[0], /ZYPA-Portable-1\.7\.0\.exe$/);
    // R3: portátil abre após esta instância sair (spawn atrasado), não via
    // shell.openPath imediato — lock single-instance não mata a nova.
    assert.deepEqual(ctx.opened, []);
  } finally { cleanup(ctx); }
});

test('f-10: instalado baixa o Setup em userData/updates', async () => {
  const ctx = setup();
  try {
    const { manifest } = signedManifest('1.7.0');
    ctx.net.manifest = manifest;
    const check = await ctx.updater.checkForUpdates('1.6.1');
    assert.equal(check.kind, 'setup');
    const result = await ctx.updater.downloadPendingUpdate();
    assert.equal(result.kind, 'setup');
    assert.equal(path.basename(result.path), 'ZYPA-Setup-1.7.0.exe');
    assert.equal(path.dirname(result.path), path.join(ctx.userData, 'updates'));
  } finally { cleanup(ctx); }
});

test('f-10: portátil sem bloco portable não recebe o Setup', async () => {
  const ctx = setup({ portable: true });
  try {
    const { manifest } = signedManifest('1.7.0', { portable: undefined });
    delete manifest.portable;
    manifest.signature = crypto.sign(
      null, Buffer.from(manifestPayload(manifest), 'utf8'), privateKey).toString('base64');
    ctx.net.manifest = manifest;
    const check = await ctx.updater.checkForUpdates('1.6.1');
    assert.equal(check.status, 'error');
    assert.equal(check.code, 'UPDATE_PORTABLE_MISSING');
    assert.equal(ctx.updater.getPending(), null);
    await assert.rejects(() => ctx.updater.downloadPendingUpdate(), /nenhuma atualização/i);
  } finally { cleanup(ctx); }
});

test('sc-13: download-update concorrente é recusado pela trava', async () => {
  const ctx = setup();
  try {
    const { manifest } = signedManifest('1.7.0');
    ctx.net.manifest = manifest;
    await ctx.updater.checkForUpdates('1.6.1');
    let release;
    ctx.net.downloadGate = new Promise((resolve) => { release = resolve; });
    const first = ctx.updater.downloadPendingUpdate();
    await assert.rejects(() => ctx.updater.downloadPendingUpdate(), /já existe/i);
    release();
    const result = await first;
    assert.equal(result.ok, true);
    assert.equal(ctx.net.downloads.length, 1, 'um download só');
  } finally { cleanup(ctx); }
});

test('sc-04: piso plantado 999.0.0 não bloqueia update real', async () => {
  const ctx = setup();
  try {
    fs.writeFileSync(path.join(ctx.userData, 'update-floor.json'),
      JSON.stringify({ highestSeen: '999.0.0' }));
    const { manifest } = signedManifest('1.7.0');
    ctx.net.manifest = manifest;
    const check = await ctx.updater.checkForUpdates('1.6.1');
    assert.equal(check.status, 'available');
  } finally { cleanup(ctx); }
});

test('sc-04: piso com prova assinada bloqueia replay de versão menor', async () => {
  const ctx = setup();
  try {
    ctx.net.manifest = signedManifest('1.7.0').manifest;
    assert.equal((await ctx.updater.checkForUpdates('1.6.1')).status, 'available');
    // O piso gravado guarda o manifesto assinado da 1.7.0...
    const floor = JSON.parse(fs.readFileSync(
      path.join(ctx.userData, 'update-floor.json'), 'utf8'));
    assert.equal(floor.highestSeen, '1.7.0');
    assert.equal(floor.manifest.version, '1.7.0');
    // ...e um manifesto assinado mais antigo (replay) é recusado.
    ctx.net.manifest = signedManifest('1.6.5').manifest;
    const replay = await ctx.updater.checkForUpdates('1.6.1');
    assert.equal(replay.status, 'error');
    assert.equal(replay.code, 'UPDATE_REPLAY');
  } finally { cleanup(ctx); }
});

test('onda-04: manifesto expirado avisa a versão nova sem instalar', async () => {
  const ctx = setup();
  try {
    const { manifest } = signedManifest('1.8.0', {
      expiresAt: new Date(Date.now() - 86400000).toISOString()
    });
    ctx.net.manifest = manifest;
    const check = await ctx.updater.checkForUpdates('1.6.1');
    assert.equal(check.status, 'error');
    assert.equal(check.code, 'UPDATE_EXPIRED');
    assert.equal(check.availableVersion, '1.8.0');
    assert.equal(ctx.updater.getPending(), null, 'nada instalável pelo canal vencido');
    await assert.rejects(() => ctx.updater.downloadPendingUpdate(), /nenhuma atualização/i);
  } finally { cleanup(ctx); }
});

test('onda-05: instaladores antigos são limpos no próximo download', async () => {
  const ctx = setup();
  try {
    const updates = path.join(ctx.userData, 'updates');
    fs.mkdirSync(updates, { recursive: true });
    fs.writeFileSync(path.join(updates, 'ZYPA-Setup-1.5.0-abc123.exe'), 'velho');
    fs.writeFileSync(path.join(updates, 'outro-arquivo.txt'), 'fica');
    ctx.net.manifest = signedManifest('1.7.0').manifest;
    await ctx.updater.checkForUpdates('1.6.1');
    await ctx.updater.downloadPendingUpdate();
    assert.equal(fs.existsSync(path.join(updates, 'ZYPA-Setup-1.5.0-abc123.exe')), false);
    assert.equal(fs.existsSync(path.join(updates, 'outro-arquivo.txt')), true);
  } finally { cleanup(ctx); }
});
