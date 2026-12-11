'use strict';

// Frente A: sc-03 (expiresAt obrigatório com teto), f-10 (artefato
// portátil), sc-04 (piso plausível), onda-04 (expirado só com allowExpired).

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  assertValidManifest,
  selectUpdateArtifact,
  isPlausibleVersionFloor,
  MAX_MANIFEST_VALIDITY_MS
} = require('../lib/version');

const NOW = Date.parse('2026-12-10T00:00:00.000Z');
const good = {
  version: '1.6.1',
  url: 'https://github.com/WANDERLEY-MRX/ZYPA/releases/download/v1.6.1/ZYPA-Setup-1.6.1.exe',
  sha256: 'a'.repeat(64),
  size: 210000000,
  signature: 'assinatura',
  // Manifesto real da 1.6.1: expiresAt 2027-06-08 (180 dias).
  expiresAt: '2027-06-08T00:00:00.000Z',
  portable: {
    url: 'https://github.com/WANDERLEY-MRX/ZYPA/releases/download/v1.6.1/ZYPA-Portable-1.6.1.exe',
    sha256: 'b'.repeat(64),
    size: 205000000
  }
};

test('sc-03: manifesto atual (1.6.1, expiresAt 2027-06-08) continua válido', () => {
  assert.equal(assertValidManifest(good, { now: NOW }), true);
  assert.equal(assertValidManifest(good), true);
});

test('sc-03: sem expiresAt é recusado (inclusive para o assinador)', () => {
  const { expiresAt, ...semValidade } = good;
  assert.throws(() => assertValidManifest(semValidade, { now: NOW }), /validade/i);
  assert.throws(
    () => assertValidManifest(semValidade, { now: NOW, requireSignature: false }),
    /validade/i);
  assert.throws(() => assertValidManifest({ ...good, expiresAt: 'amanhã' }, { now: NOW }),
    /validade/i);
  assert.throws(() => assertValidManifest({ ...good, expiresAt: 123 }, { now: NOW }),
    /validade/i);
});

test('sc-03: validade sem teto (eterna) é recusada', () => {
  assert.throws(
    () => assertValidManifest({ ...good, expiresAt: '2999-01-01T00:00:00.000Z' }, { now: NOW }),
    /longa demais/i);
  const noTeto = new Date(NOW + MAX_MANIFEST_VALIDITY_MS).toISOString();
  assert.equal(assertValidManifest({ ...good, expiresAt: noTeto }, { now: NOW }), true);
  const alem = new Date(NOW + MAX_MANIFEST_VALIDITY_MS + 86400000).toISOString();
  assert.throws(() => assertValidManifest({ ...good, expiresAt: alem }, { now: NOW }),
    /longa demais/i);
});

test('onda-04: expirado é recusado; allowExpired só valida estrutura', () => {
  const vencido = { ...good, expiresAt: '2026-01-01T00:00:00.000Z' };
  assert.throws(() => assertValidManifest(vencido, { now: NOW }), /venceu/i);
  assert.equal(assertValidManifest(vencido, { now: NOW, allowExpired: true }), true);
});

test('f-10: bloco portable inválido é recusado', () => {
  assert.throws(() => assertValidManifest(
    { ...good, portable: { url: 'https://x', sha256: '123' } }, { now: NOW }), /portátil/i);
  assert.throws(() => assertValidManifest(
    { ...good, portable: { ...good.portable, size: -1 } }, { now: NOW }), /portátil/i);
  assert.throws(() => assertValidManifest(
    { ...good, portable: { ...good.portable, size: 1.5 } }, { now: NOW }), /portátil/i);
});

test('f-10: selectUpdateArtifact entrega Portable ao portátil e Setup ao instalado', () => {
  const port = selectUpdateArtifact(good, true);
  assert.equal(port.kind, 'portable');
  assert.equal(port.fileName, 'ZYPA-Portable-1.6.1.exe');
  assert.equal(port.sha256, 'b'.repeat(64));
  const setup = selectUpdateArtifact(good, false);
  assert.equal(setup.kind, 'setup');
  assert.equal(setup.fileName, 'ZYPA-Setup-1.6.1.exe');
  const { portable, ...semPortable } = good;
  assert.equal(selectUpdateArtifact(semPortable, true), null,
    'portátil sem bloco portable nunca recebe o Setup');
});

test('sc-04: piso plantado absurdo é implausível; piso real é aceito', () => {
  assert.equal(isPlausibleVersionFloor('999.0.0', '1.6.1'), false);
  assert.equal(isPlausibleVersionFloor('3.0.0', '1.6.1'), false);
  assert.equal(isPlausibleVersionFloor('1.7.0', '1.6.1'), true);
  assert.equal(isPlausibleVersionFloor('1.30.0', '1.6.1'), true);
  assert.equal(isPlausibleVersionFloor('1.31.0', '1.6.1'), false);
  assert.equal(isPlausibleVersionFloor('2.0.0', '1.6.1'), true);
  assert.equal(isPlausibleVersionFloor('1.6.1', '1.6.1'), true);
  assert.equal(isPlausibleVersionFloor('lixo', '1.6.1'), false);
});
