'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  assertAllowedDownloadUrl,
  resolveRedirect,
  parseHttpsUrl,
  isAllowedHost,
  DOWNLOAD_HOSTS
} = require('../lib/urls');

test('assertAllowedDownloadUrl aceita hosts do GitHub', () => {
  const urls = [
    'https://github.com/WANDERLEY-MRX/ZYPA/releases/download/v1.5.0/ZYPA-Setup-1.5.0.exe',
    'https://objects.githubusercontent.com/abc',
    'https://release-assets.githubusercontent.com/abc'
  ];
  for (const u of urls) assert.equal(assertAllowedDownloadUrl(u), new URL(u).toString());
});

test('assertAllowedDownloadUrl bloqueia hosts e protocolos perigosos', () => {
  assert.throws(() => assertAllowedDownloadUrl('https://evil.com/x'), /servidor não permitido/i);
  assert.throws(() => assertAllowedDownloadUrl('http://github.com/x'), /HTTPS/i);
  assert.throws(() => assertAllowedDownloadUrl('https://user:pass@github.com/x'), /credenciais/i);
  assert.throws(() => assertAllowedDownloadUrl('https://github.com:8443/x'), /porta/i);
  assert.throws(() => assertAllowedDownloadUrl('ftp://github.com/x'), /HTTPS/i);
});

test('resolveRedirect resolve relativo e valida host', () => {
  assert.equal(
    resolveRedirect('https://github.com/a', '/b'),
    'https://github.com/b'
  );
  assert.throws(() => resolveRedirect('https://github.com/a', 'https://evil.com/x'), /não permitido/i);
});

test('isAllowedHost é case-insensitive e remove ponto final', () => {
  assert.equal(isAllowedHost('GitHub.com.', DOWNLOAD_HOSTS), true);
  assert.equal(isAllowedHost('github.com.evil.com', DOWNLOAD_HOSTS), false);
});

test('parseHttpsUrl rejeita string vazia', () => {
  assert.throws(() => parseHttpsUrl(''), /inválido/i);
});
