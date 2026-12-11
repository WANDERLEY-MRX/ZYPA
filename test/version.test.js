'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const {
  compareVersions,
  canonicalJson,
  manifestPayload,
  verifyManifestSignature,
  assertValidManifest,
  isValidVersion
} = require('../lib/version');

test('compareVersions ordena x.y.z', () => {
  assert.equal(compareVersions('1.5.0', '1.4.9'), 1);
  assert.equal(compareVersions('1.5.0', '1.5.0'), 0);
  assert.equal(compareVersions('v1.5.0', '1.5.1'), -1);
  assert.equal(compareVersions('2.0', '1.9.9'), 1);
});

test('canonicalJson é estável independente da ordem', () => {
  assert.equal(canonicalJson({ b: 1, a: { d: 2, c: 3 } }), canonicalJson({ a: { c: 3, d: 2 }, b: 1 }));
});

test('isValidVersion aceita somente x.y.z', () => {
  assert.equal(isValidVersion('1.5.0'), true);
  assert.equal(isValidVersion('1.5'), false);
  assert.equal(isValidVersion('1.5.0-beta'), false);
  assert.equal(isValidVersion('../1.5.0'), false);
});

test('assinatura Ed25519 valida e detecta alteração', () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' });
  const manifest = {
    version: '1.5.0',
    notes: 'teste',
    url: 'https://github.com/WANDERLEY-MRX/ZYPA/releases/download/v1.5.0/ZYPA-Setup-1.5.0.exe',
    sha256: 'a'.repeat(64),
    size: 100
  };
  const sig = crypto.sign(null, Buffer.from(manifestPayload(manifest), 'utf8'), privateKey);
  manifest.signature = sig.toString('base64');
  assert.equal(verifyManifestSignature(manifest, publicKeyPem), true);
  assert.equal(verifyManifestSignature({ ...manifest, version: '9.9.9' }, publicKeyPem), false);
  assert.equal(verifyManifestSignature({ ...manifest, signature: '' }, publicKeyPem), false);
  assert.equal(verifyManifestSignature(manifest, ''), false);
  assert.equal(verifyManifestSignature(null, publicKeyPem), false);
});

test('assertValidManifest rejeita campos inválidos', () => {
  const good = {
    version: '1.5.0',
    url: 'https://github.com/WANDERLEY-MRX/ZYPA/releases/download/v1.5.0/ZYPA-Setup-1.5.0.exe',
    sha256: 'b'.repeat(64),
    size: 123,
    expiresAt: new Date(Date.now()+180*24*60*60*1000).toISOString(),
    signature: 'c2ln'
  };
  assert.equal(assertValidManifest(good), true);
  assert.throws(() => assertValidManifest({ ...good, version: 'x' }), /versão/i);
  assert.throws(() => assertValidManifest({ ...good, sha256: '123' }), /hash/i);
  assert.throws(() => assertValidManifest({ ...good, url: 'http://x' }), /link/i);
  assert.throws(() => assertValidManifest({ ...good, signature: '' }), /assinatura/i);
  assert.throws(() => assertValidManifest({ ...good, size: 1.5 }), /tamanho/i);
});

test('assertValidManifest sem assinatura só passa para o assinador', () => {
  const unsigned = {
    version: '1.6.0',
    url: 'https://github.com/WANDERLEY-MRX/ZYPA/releases/download/v1.6.0/ZYPA-Setup-1.6.0.exe',
    sha256: 'b'.repeat(64),
    size: 123,
    expiresAt: new Date(Date.now()+180*24*60*60*1000).toISOString()
  };
  // Regressão da release v1.6.0: sign-update validava exigindo a assinatura
  // que ele mesmo ainda ia gerar e o job publish falhava sempre.
  assert.throws(() => assertValidManifest(unsigned), /assinatura/i);
  assert.equal(assertValidManifest(unsigned, { requireSignature: false }), true);
  assert.throws(
    () => assertValidManifest({ ...unsigned, sha256: '123' }, { requireSignature: false }),
    /hash/i
  );
});
