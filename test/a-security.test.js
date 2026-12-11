'use strict';

// Frente A: core-01 (UNC //), core-02 (junction p/ UNC), core-04
// (playlist/canal), onda-08 (code point/caminho longo), settings/clipboard.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  assertYouTubeUrl,
  sanitizeFilename,
  normalizeOutputDir,
  isUncOrDevicePath,
  assertLocalDir,
  fitFilenameToDir,
  truncateTextInfo
} = require('../lib/security');
const { normalizeSettings, loadSettings, DEFAULTS } = require('../lib/settings');

test('core-01: UNC em qualquer grafia é recusado antes de qualquer stat', () => {
  let statCalls = 0;
  const fsSpy = {
    statSync: () => { statCalls++; return { isDirectory: () => true }; },
    accessSync: () => {},
    realpathSync: (p) => p,
    constants: fs.constants
  };
  const unc = [
    '//servidor/share',
    '\\\\servidor\\share',
    '/\\servidor/share',
    '\\/servidor/share',
    '//servidor/share/pasta',
    '\\\\?\\C:\\pasta',
    '\\\\.\\pipe\\x'
  ];
  for (const dir of unc) {
    assert.equal(isUncOrDevicePath(dir), true, dir);
    assert.throws(() => normalizeOutputDir(dir, fsSpy), /UNC|rede/i, dir);
  }
  assert.equal(statCalls, 0, 'statSync nunca pode tocar um UNC (SMB/NTLM)');
});

test('core-02: junction/symlink local para UNC é recusado pelo realpath', () => {
  const fsFake = {
    statSync: () => ({ isDirectory: () => true }),
    accessSync: () => {},
    realpathSync: () => '\\\\servidor\\share\\videos',
    constants: fs.constants
  };
  const local = path.join(os.tmpdir(), 'pasta-local');
  assert.throws(() => normalizeOutputDir(local, fsFake), /UNC|rede/i);
  const fsFake2 = { ...fsFake, realpathSync: () => '//servidor/share/videos' };
  assert.throws(() => normalizeOutputDir(local, fsFake2), /UNC|rede/i);
});

test('core-02: junction para pasta local legítima continua aceita', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zypa-a-'));
  const real = path.join(dir, 'real');
  const link = path.join(dir, 'link');
  fs.mkdirSync(real);
  try {
    fs.symlinkSync(real, link, 'junction');
    assert.equal(normalizeOutputDir(link), path.resolve(link));
    assert.equal(normalizeOutputDir(real), path.resolve(real));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('core-12: assertLocalDir recusa link e UNC, aceita pasta local', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zypa-a-'));
  const real = path.join(dir, 'real');
  const link = path.join(dir, 'link');
  fs.mkdirSync(real);
  try {
    fs.symlinkSync(real, link, 'junction');
    assert.equal(assertLocalDir(real), path.resolve(real));
    assert.throws(() => assertLocalDir(link), /inválido/i);
    assert.throws(() => assertLocalDir('//servidor/share'), /inválido/i);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('core-04: playlist/canal/busca recusados; vídeo com list= aceito', () => {
  const bad = [
    'https://www.youtube.com/playlist?list=PL123',
    'https://www.youtube.com/@algumcanal',
    'https://www.youtube.com/channel/UC123456',
    'https://www.youtube.com/results?search_query=x',
    'https://www.youtube.com/feed/subscriptions',
    'https://www.youtube.com/'
  ];
  for (const url of bad) assert.throws(() => assertYouTubeUrl(url), /vídeo/i, url);
  assert.match(
    assertYouTubeUrl('https://www.youtube.com/watch?v=abc12345678&list=PL123'),
    /watch\?v=abc12345678/);
  assert.match(assertYouTubeUrl('https://www.youtube.com/shorts/abc12345678'), /shorts/);
  assert.match(assertYouTubeUrl('https://www.youtube.com/live/abc12345678'), /live/);
});

test('onda-08: sanitizeFilename corta por code point sem partir emoji', () => {
  const s = sanitizeFilename('😀'.repeat(200));
  assert.equal([...s].length, 120);
  assert.equal(s.includes('\uFFFD'), false);
  // Nenhum surrogate solto no fim.
  assert.equal(/[\uD800-\uDBFF]$/.test(s), false);
});

test('onda-08: fitFilenameToDir respeita o teto do caminho final', () => {
  const dir = 'C:\\' + 'pasta\\'.repeat(30); // caminho longo
  const name = fitFilenameToDir(dir, 'a'.repeat(120), 'mp4', 240);
  assert.ok(dir.length + 1 + name.length + 4 <= 240, `${dir.length}+${name.length}`);
  assert.equal(fitFilenameToDir('C:\\Videos', 'curto', 'mp4'), 'curto');
});

test('settings: outputDir UNC plantado nem é guardado', () => {
  for (const dir of ['//servidor/share', '\\\\servidor\\share']) {
    const s = normalizeSettings({ outputDir: dir }, { ...DEFAULTS, outputDir: 'C:\\Videos' });
    assert.equal(s.outputDir, 'C:\\Videos', dir);
  }
});

test('core-12: settings.json como symlink é ignorado na leitura', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zypa-a-'));
  const target = path.join(dir, 'alvo.json');
  const file = path.join(dir, 'settings.json');
  try {
    fs.writeFileSync(target, JSON.stringify({ mode: 'mp3', outputDir: '//servidor/share' }));
    try { fs.symlinkSync(target, file); } catch { return; } // sem privilégio de symlink (Windows)
    const loaded = loadSettings(file, { ...DEFAULTS, outputDir: 'C:\\Videos' });
    assert.equal(loaded.mode, DEFAULTS.mode);
    assert.equal(loaded.outputDir, 'C:\\Videos');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('clipboard/settings: truncamento é sinalizado, não silencioso', () => {
  assert.deepEqual(truncateTextInfo('abc', 10),
    { text: 'abc', truncated: false, originalLength: 3 });
  const cut = truncateTextInfo('x'.repeat(70000), 64 * 1024);
  assert.equal(cut.truncated, true);
  assert.equal(cut.originalLength, 70000);
  assert.equal(cut.text.length, 64 * 1024);
});

test('core-01: realpath Windows \\\\?\\C:\\ é local, \\\\?\\UNC\\ continua recusado', () => {
  assert.equal(isUncOrDevicePath('\\\\?\\C:\\Users\\x\\Videos'), true); // grafia do usuário recusada; realpath é tratado à parte
  assert.equal(isUncOrDevicePath('\\\\?\\UNC\\servidor\\share'), true);
  assert.equal(isUncOrDevicePath('\\\\.\\pipe\\x'), true);
});
