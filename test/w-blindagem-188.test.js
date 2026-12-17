'use strict';
/* Blindagem USO TOTAL 2026-12-17 (v1.8.8): regressão dos achados
 * confirmed corrigidos — tag fora da main, symlink write-through,
 * npm audit no pipeline, prepare-pack destrutivo, clipboard sem teto,
 * fila de licença sem teto, allowlist do asar, thumbnail com credencial. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

test('w: release recusa tag fora da main e publish assina da main', () => {
  const yml = read('.github/workflows/release.yml');
  assert.match(yml, /git merge-base --is-ancestor HEAD origin\/main/);
  assert.match(yml, /if: github\.ref_type == 'tag'/);
  const publish = yml.slice(yml.indexOf('  publish:'));
  assert.match(publish, /ref: main/);
});

test('w: npm audit bloqueante no CI e no release', () => {
  for (const f of ['.github/workflows/ci.yml', '.github/workflows/release.yml']) {
    const yml = read(f);
    assert.match(yml, /npm audit --omit=dev/, f);
    assert.match(yml, /npm audit --audit-level=high/, f);
  }
});

test('w: temporários de binário são aleatórios e exclusivos (wx)', () => {
  const js = read('lib/binaries.js');
  assert.doesNotMatch(js, /\.tmp-' \+ process\.pid/);
  assert.doesNotMatch(js, /\.novo-' \+ process\.pid/);
  assert.match(js, /flag: 'wx'/);
  const key = read('scripts/generate-update-key.js');
  assert.match(key, /flag: 'wx'/);
});

test('w: copyFileExclusive recusa destino existente e não atravessa symlink', (t) => {
  const { copyFileExclusive } = require('../lib/binaries');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zypa-wx-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const src = path.join(dir, 'origem.bin');
  const victim = path.join(dir, 'vitima.txt');
  const staged = path.join(dir, 'ffmpeg.exe.novo-teste');
  fs.writeFileSync(src, 'NOVO');
  fs.writeFileSync(victim, 'ORIGINAL');
  try { fs.symlinkSync(victim, staged); } catch { t.skip('sem symlink neste ambiente'); return; }
  assert.throws(() => copyFileExclusive(src, staged), /EEXIST/);
  assert.equal(fs.readFileSync(victim, 'utf8'), 'ORIGINAL', 'alvo do link intacto');
  const okDest = path.join(dir, 'livre.bin');
  copyFileExclusive(src, okDest);
  assert.equal(fs.readFileSync(okDest, 'utf8'), 'NOVO');
});

test('w: prepare-pack recusa destino com conteúdo estranho, sem apagar', async (t) => {
  const { preparePack } = require('../scripts/prepare-pack');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zypa-pack-w-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const keep = path.join(dir, 'importante.txt');
  fs.writeFileSync(keep, 'não apaga');
  await assert.rejects(() => preparePack(dir), /conteúdo estranho/);
  assert.equal(fs.readFileSync(keep, 'utf8'), 'não apaga');
});

test('w: clipboard gigante é cortado antes do parse (teto 2MB)', async () => {
  const { readClipboardMultiFormat } = require('../lib/clipboard-text');
  const huge = '<p>' + 'a'.repeat(20 * 1024 * 1024) + '</p>';
  const clip = {
    availableFormats: () => ['text/html'],
    readText: () => '',
    readHTML: () => huge,
    readRTF: () => ''
  };
  const started = Date.now();
  const r = await readClipboardMultiFormat(clip, { sleep: async () => {} });
  assert.ok(r.lengths.html <= 2 * 1024 * 1024, 'html cortado: ' + r.lengths.html);
  assert.ok(Date.now() - started < 5000, 'sem travar o processo principal');
});

test('w: fila de licença tem teto e excedente falha na hora', async (t) => {
  const lic = require('../lib/license');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zypa-lic-w-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let releaseFetch;
  const hanging = new Promise((resolve) => { releaseFetch = resolve; });
  const manager = lic.createLicenseManager({
    file: path.join(dir, 'license.json'),
    cipher: { available: () => true, encrypt: (b) => b, decrypt: (b) => b },
    fetchImpl: () => hanging,
    getDevice: async () => ({ fingerprint: 'f'.repeat(64), deviceLabel: 'teste' }),
    serverUrl: 'https://painel.teste',
    sleepImpl: async () => {}
  });
  const key = 'ZYPA-ABCDE-FGHJK-MNPQR-STVWX';
  const pending = [manager.activate(key), manager.activate(key), manager.activate(key)];
  pending.forEach((p) => p.catch(() => {}));
  await assert.rejects(() => manager.activate(key), (e) => e && e.code === 'LICENSE_BUSY');
  releaseFetch({ status: 403, data: { ok: false } });
  await Promise.allSettled(pending);
});

test('w: verify-build tem allowlist exata do asar', () => {
  const js = read('scripts/verify-build.js');
  assert.match(js, /Allowlist exata/);
  assert.match(js, /asar sem arquivo extra/);
  // Regressão release #43: entradas de diretório do asar (/assets, /lib,
  // /src, /src/fonts, sem barra final) não são arquivo extra.
  assert.match(js, /dirs\.has\(e\)/);
  const pack = read('scripts/prepare-pack.js');
  assert.match(pack, /woff2\|txt/);
  assert.match(pack, /ico\|svg\|png\|webp/);
});

test('w: safeThumbnail remove credenciais, porta e query', () => {
  const { safeThumbnail } = require('../lib/ytdlp');
  const out = safeThumbnail('https://user:pass@i.ytimg.com:8443/vi/abc/hq.jpg?token=segredo#x');
  assert.equal(out, 'https://i.ytimg.com/vi/abc/hq.jpg');
  assert.equal(safeThumbnail('https://i.ytimg.com/vi/abc/hq.jpg'),
    'https://i.ytimg.com/vi/abc/hq.jpg');
});
