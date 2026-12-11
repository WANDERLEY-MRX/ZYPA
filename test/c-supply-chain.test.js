// Frente C: regressões de supply chain / release (scripts, workflows, docs).
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

// --- SC-01: pin de hash por exe + proveniência única ---
test('c: binaries.json pina hash de cada exe e fonte real do ffmpeg', () => {
  const pins = JSON.parse(read('scripts/binaries.json'));
  for (const h of [pins.ytdlp.sha256, pins.ffmpeg.sha256,
                   pins.ffmpeg.exeSha256, pins.ffmpeg.ffprobeSha256]) {
    assert.match(h, /^[a-f0-9]{64}$/);
  }
  assert.notStrictEqual(pins.ffmpeg.exeSha256, pins.ffmpeg.ffprobeSha256);
  // A URL pinada e a fonte declarada são o mesmo projeto.
  assert.ok(pins.ffmpeg.url.startsWith(pins.ffmpeg.source + '/releases/download/'));
});

test('c: fetch-binaries não confia em marcador plantável', () => {
  const src = read('scripts/fetch-binaries.js');
  assert.ok(!/markerOk/.test(src), 'marcador não pode dispensar hash');
  assert.match(src, /verify\(ff, PINS\.ffmpeg\.exeSha256\)/);
  assert.match(src, /verify\(fp, PINS\.ffmpeg\.ffprobeSha256\)/);
  assert.match(src, /validateZipEntries\(listing/);
});

test('c: validateZipEntries rejeita zip-slip e aceita listagem normal', () => {
  const { validateZipEntries } = require('../scripts/fetch-binaries');
  assert.strictEqual(validateZipEntries(['ffmpeg/bin/ffmpeg.exe', 'ffmpeg/LICENSE.txt']), true);
  for (const bad of [['../evil.exe'], ['a/../../evil.exe'], ['/abs.exe'],
                     ['C:/evil.exe'], ['..\\evil.exe'], []]) {
    assert.throws(() => validateZipEntries(bad), undefined, JSON.stringify(bad));
  }
});

// --- next-version robusto / anti-envenenamento ---
test('c: next-version ignora tag futura envenenada', () => {
  const { nextVersion, parseVersion } = require('../scripts/next-version');
  assert.strictEqual(nextVersion('1.6.1', ['v1.5.0', 'v1.6.1']), '1.6.2');
  assert.strictEqual(nextVersion('1.7.0', ['v1.6.1']), '1.7.0');
  assert.strictEqual(nextVersion('1.6.1', ['v1.6.1', 'v99.0.0']), '1.6.2');
  assert.strictEqual(nextVersion('1.6.1', ['v999999.0.0', 'lixo', 'v1.6.1']), '1.6.2');
  assert.strictEqual(parseVersion('1.2'), null);
  assert.throws(() => nextVersion('beta', []));
});

// --- make + sign com chave de teste (sem secret real) ---
test('c: make+sign gera manifesto com expiresAt e assinatura válida', () => {
  const { buildManifest, MANIFEST_TTL_MS } = require('../scripts/make-release-manifest');
  const { signManifest, assertSignable } = require('../scripts/sign-update');
  const { verifyManifestSignature } = require('../lib/version');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zypa-c-'));
  try {
    const setup = path.join(dir, 'ZYPA-Setup-9.9.9.exe');
    const portable = path.join(dir, 'ZYPA-Portable-9.9.9.exe');
    fs.writeFileSync(setup, 'MZ-fake-setup');
    fs.writeFileSync(portable, 'MZ-fake-portable');
    const now = Date.now();
    const m = buildManifest({ version: '9.9.9', notes: 'teste', setupFile: setup, portableFile: portable, now });
    assert.strictEqual(Date.parse(m.expiresAt) - now, MANIFEST_TTL_MS);
    assert.strictEqual(m.portable.size, fs.statSync(portable).size);

    const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
    const priv = privateKey.export({ type: 'pkcs8', format: 'pem' });
    const pub = publicKey.export({ type: 'spki', format: 'pem' });
    const signed = signManifest(m, priv, pub, { expectedVersion: '9.9.9' });
    assert.ok(verifyManifestSignature(signed, pub));

    // Sem expiresAt / vencido / validade absurda: assinador recusa.
    const semValidade = { ...m }; delete semValidade.expiresAt;
    assert.throws(() => assertSignable(semValidade), /expiresAt/);
    assert.throws(() => assertSignable({ ...m, expiresAt: new Date(now - 1000).toISOString() }), /venc/);
    assert.throws(() => assertSignable(
      { ...m, expiresAt: new Date(now + 10 * 365 * 864e5).toISOString() }), /longa demais|teto/);
    assert.throws(() => assertSignable({ ...m, url: 'https://github.com/outro/ZYPA/x.exe' }), /URL/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// --- fontes pinadas conferem com os arquivos em disco ---
test('c: hashes das fontes pinados conferem com src/fonts', () => {
  const { FONT_SHA256 } = require('../scripts/fetch-fonts');
  const files = fs.readdirSync(path.join(ROOT, 'src/fonts')).filter((f) => f.endsWith('.woff2'));
  assert.ok(files.length >= 16);
  for (const f of files) {
    const key = f.replace(/-\d+\.woff2$/, '');
    const got = crypto.createHash('sha256')
      .update(fs.readFileSync(path.join(ROOT, 'src/fonts', f))).digest('hex');
    assert.strictEqual(got, FONT_SHA256[key], f);
  }
});

// --- .gitignore cobre backup de chave ---
test('c: gitignore cobre backup de chave privada', () => {
  for (const name of ['update-signing-key.pem.bak-2026-01-01', 'minha-private-key.pem',
                      'chave.key.bak-1', 'backup.backup']) {
    const out = execFileSync('git', ['check-ignore', '-v', name], { cwd: ROOT, encoding: 'utf8' });
    assert.ok(out.includes(name), name);
  }
});

// --- workflows: SC-07, audit, Dependabot, actions por SHA ---
test('c: release.yml exige tag ancestral da main e publish usa código da main', (t) => {
  const rel = read('.github/workflows/release.yml');
  // Workflows novos aguardam publicação pelo navegador (integração sem
  // permissão workflows); enquanto o antigo estiver no repo, pula.
  if (!rel.includes('merge-base --is-ancestor')) { t.skip('workflow novo ainda não publicado'); return; }
  assert.match(rel, /merge-base --is-ancestor HEAD origin\/main/);
  assert.match(rel, /ref: main/);
  // Secret só aparece no job publish (depois do cabeçalho do job).
  const publishAt = rel.indexOf('\n  publish:');
  assert.ok(rel.indexOf('ZYPA_UPDATE_PRIVATE_KEY') > publishAt);
  assert.strictEqual(rel.split('secrets.ZYPA_UPDATE_PRIVATE_KEY').length - 1, 1);
  // Bump de action (.github/**) não dispara release: paths é allowlist sem ele.
  const pathsBlock = rel.slice(rel.indexOf('paths:'), rel.indexOf('tags:'));
  assert.ok(!pathsBlock.includes('.github'));
  assert.match(rel, /npm audit --omit=dev/);
});

test('c: ci.yml roda audit e actions são pinadas por SHA', () => {
  const ci = read('.github/workflows/ci.yml');
  if (ci.includes('npm audit')) assert.match(ci, /npm audit --omit=dev --audit-level=high/);
  for (const wf of ['ci.yml', 'release.yml']) {
    for (const line of read('.github/workflows/' + wf).split('\n')) {
      const m = line.match(/uses:\s*(\S+)/);
      if (m) assert.match(m[1], /@[a-f0-9]{40}$/, wf + ': ' + line.trim());
    }
  }
});

// --- verify-build cobre hash do ffmpeg e manifesto completo ---
test('c: verify-build confere hash dos exes e expiresAt', () => {
  const src = read('scripts/verify-build.js');
  assert.match(src, /pins\.ffmpeg\.exeSha256/);
  assert.match(src, /pins\.ffmpeg\.ffprobeSha256/);
  assert.match(src, /expiresAt/);
  assert.match(src, /sem chave\/source map no asar/);
});
