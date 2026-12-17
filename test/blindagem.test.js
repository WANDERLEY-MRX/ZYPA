'use strict';

// Regressões da blindagem v4.0.0 (2026-12-10).
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildAnalyzeArgs, buildDownloadArgs } = require('../lib/ytdlp');
const { assertYouTubeUrl, normalizeOutputDir } = require('../lib/security');
const { toPublicError, AppError } = require('../lib/errors');
const { scrub } = require('../lib/logger');
const { assertValidManifest } = require('../lib/version');
const batch = require('../src/batch-links');
const { nextVersion } = require('../scripts/next-version');

test('yt-dlp roda hermético: --ignore-config e --no-plugin-dirs', () => {
  const a = buildAnalyzeArgs('https://youtu.be/abc12345678');
  assert.equal(a[0], '--ignore-config');
  assert.equal(a[1], '--no-plugin-dirs');
  const d = buildDownloadArgs({
    url: 'https://youtu.be/abc12345678', mode: 'mp4', quality: '720',
    audioQuality: '192K', filename: 'x', folder: 'C:\\Videos',
    ffmpegDir: 'C:\\App\\bin', full: true
  });
  assert.ok(d.includes('--ignore-config'));
  assert.ok(d.includes('--no-plugin-dirs'));
});

test('pasta com % não vira campo do template do yt-dlp', () => {
  const d = buildDownloadArgs({
    url: 'https://youtu.be/abc12345678', mode: 'mp3', quality: 'best',
    audioQuality: '192K', filename: 'x', folder: 'C:\\100%(title)s',
    ffmpegDir: 'C:\\App\\bin', full: true
  });
  const tpl = d[d.indexOf('-o') + 1];
  assert.ok(tpl.includes('100%%(title)s'), tpl);
});

test('URL do YouTube perde parâmetros de rastreio', () => {
  assert.equal(
    assertYouTubeUrl('https://www.youtube.com/watch?v=abc12345678&si=segredo&feature=shared&t=42'),
    'https://www.youtube.com/watch?v=abc12345678&t=42');
  assert.equal(
    batch.normalizeYouTubeUrl('https://youtu.be/abc12345678?si=segredo'),
    'https://youtu.be/abc12345678');
});

test('pasta UNC é recusada', () => {
  assert.throws(() => normalizeOutputDir('\\\\servidor\\share'), /pasta/i);
});

test('erro do Node não atravessa cru para o renderer', () => {
  const fsErr = Object.assign(new Error('EPERM: C:\\Users\\alguem\\segredo'), { code: 'EPERM' });
  const pub = toPublicError(fsErr);
  assert.equal(pub.code, 'INTERNAL');
  assert.doesNotMatch(pub.message, /Users/);
  assert.equal(toPublicError(new AppError('X', 'mensagem segura')).message, 'mensagem segura');
});

test('scrub remove caminho local do log', () => {
  assert.doesNotMatch(scrub('falhou em C:\\Users\\alguem\\Videos\\x.mp4'), /alguem/);
});

test('manifesto vencido ou sem validade é recusado (SC-03)', () => {
  const base = {
    version: '1.6.0', sha256: 'a'.repeat(64), size: 210000000,
    url: 'https://github.com/WANDERLEY-MRX/ZYPA/releases/download/v1.6.0/ZYPA-Setup-1.6.0.exe',
    signature: 'assinatura'
  };
  assert.throws(() => assertValidManifest({ ...base, expiresAt: '2020-01-01T00:00:00Z' }), /venceu/i);
  assert.throws(() => assertValidManifest(base), /validade/i);
  assert.throws(() => assertValidManifest({ ...base, expiresAt: '2999-01-01T00:00:00Z' }), /longa demais/i);
  assert.equal(assertValidManifest({ ...base, expiresAt: new Date(Date.now()+180*24*60*60*1000).toISOString() }), true);
});

test('fila tem teto de 1000 links', () => {
  const links = Array.from({ length: 1500 }, (_, i) => 'https://youtu.be/' + String(i).padStart(11, '0'));
  const r = batch.parseBatchLinks(links.join('\n'));
  assert.equal(r.links.length, 1000);
  assert.ok(r.truncated > 0);
});

test('nextVersion: bump manual vence; senão maior tag + patch', () => {
  assert.equal(nextVersion('1.6.0', ['v1.5.0']), '1.6.0');
  assert.equal(nextVersion('1.6.0', ['v1.6.0']), '1.6.1');
  assert.equal(nextVersion('1.6.0', ['v1.6.1', 'v1.5.0']), '1.6.2');
  assert.equal(nextVersion('2.0.0', ['v1.9.9']), '2.0.0');
  assert.equal(nextVersion('1.6.0', []), '1.6.0');
});

test('licença: sem identidade do PC, falha fechado (nunca fingerprint constante)', () => {
  const fs = require('fs');
  const path = require('path');
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  // Fingerprint igual em todo PC quebraria o lugar do PC (1 PC + 1 celular por chave).
  assert.doesNotMatch(main, /sem-identidade/);
  assert.match(main, /LICENSE_DEVICE/);
  // reg.exe só pelo caminho absoluto do System32, nunca pelo PATH.
  assert.doesNotMatch(main, /execFile\([^)]*'reg\.exe'/);
  assert.match(main, /System32\\\\reg\.exe/);
});
