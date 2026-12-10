'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  assertYouTubeUrl,
  sanitizeFilename,
  isPathInside,
  normalizeOutputDir,
  asString,
  asBoolean
} = require('../lib/security');

test('assertYouTubeUrl aceita links válidos', () => {
  const cases = [
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    'https://youtu.be/dQw4w9WgXcQ',
    'https://music.youtube.com/watch?v=abc',
    'https://m.youtube.com/watch?v=abc&t=10',
    'https://youtube.com/shorts/abc'
  ];
  for (const url of cases) {
    assert.match(assertYouTubeUrl(url), /^https:\/\//);
  }
});

test('assertYouTubeUrl bloqueia links perigosos', () => {
  const bad = [
    'http://www.youtube.com/watch?v=x',
    'javascript:alert(1)',
    'https://www.youtube.com.evil.com/watch?v=x',
    'https://evil.com/youtube.com',
    'https://user:pass@youtube.com/watch?v=x',
    'https://youtube.com:8443/watch?v=x',
    'file:///C:/Windows/System32/calc.exe',
    '',
    '   '
  ];
  for (const url of bad) {
    assert.throws(() => assertYouTubeUrl(url), /./, url);
  }
});

test('sanitizeFilename preserva acentos e remove caracteres proibidos', () => {
  assert.equal(sanitizeFilename('  Ação: 100% "legal"  '), 'Ação 100 legal');
  assert.equal(sanitizeFilename('CON'), '_CON');
  assert.equal(sanitizeFilename('nul.mp4'), '_nul.mp4');
  assert.equal(sanitizeFilename('...   '), 'zypa-video');
  assert.equal(sanitizeFilename('a'.repeat(300)).length, 120);
  assert.equal(sanitizeFilename('nome.  '), 'nome');
  assert.equal(sanitizeFilename('a/b\\c'), 'abc');
  assert.equal(sanitizeFilename('ok\u202Egnp.exe'), 'okgnp.exe');
});

test('isPathInside detecta traversal', () => {
  const base = path.resolve('C:/Users/test/Downloads');
  assert.equal(isPathInside(base, path.join(base, 'video.mp4')), true);
  assert.equal(isPathInside(base, base), true);
  assert.equal(isPathInside(base, path.join(base, '..', 'secret.txt')), false);
  assert.equal(isPathInside(base, 'C:/Windows/System32'), false);
  assert.equal(isPathInside(base, path.join(base, 'sub', '..', 'ok.mp4')), true);
});

test('normalizeOutputDir valida pasta existente e gravável', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zypa-test-'));
  try {
    assert.equal(normalizeOutputDir(dir), path.resolve(dir));
    assert.throws(() => normalizeOutputDir(path.join(dir, 'nao-existe')), /não existe/i);
    const file = path.join(dir, 'arquivo.txt');
    fs.writeFileSync(file, 'x');
    assert.throws(() => normalizeOutputDir(file), /não é uma pasta/i);
    assert.throws(() => normalizeOutputDir('relativa/pasta'), /válida/i);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('asString e asBoolean normalizam entradas', () => {
  assert.equal(asString('abc'), 'abc');
  assert.equal(asString(123), '');
  assert.equal(asString('abcdef', 3), 'abc');
  assert.equal(asBoolean(true), true);
  assert.equal(asBoolean('true'), false);
});
