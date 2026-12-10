'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  DEFAULTS,
  normalizeSettings,
  loadSettings,
  saveSettings,
  mergeSettings
} = require('../lib/settings');

test('normalizeSettings usa padrões seguros', () => {
  const s = normalizeSettings({ mode: 'exe', quality: '8k', audioQuality: '999K', outputDir: 42 });
  assert.equal(s.mode, DEFAULTS.mode);
  assert.equal(s.quality, DEFAULTS.quality);
  assert.equal(s.audioQuality, DEFAULTS.audioQuality);
  assert.equal(s.outputDir, '');
});

test('mergeSettings ignora chaves desconhecidas e undefined', () => {
  const base = { outputDir: 'C:\\Download', mode: 'mp4', quality: 'best', audioQuality: '320K' };
  const s = mergeSettings(base, { mode: 'mp3', audioQuality: '192K', hacker: true, quality: undefined });
  assert.equal(s.mode, 'mp3');
  assert.equal(s.audioQuality, '192K');
  assert.equal(s.quality, 'best');
  assert.equal(s.hacker, undefined);
});

test('mergeSettings rejeita valores inválidos', () => {
  const base = { outputDir: '', mode: 'mp4', quality: 'best', audioQuality: '320K' };
  assert.throws(() => mergeSettings(base, { mode: 'avi' }), /formato/i);
  assert.throws(() => mergeSettings(base, { quality: '4k' }), /qualidade/i);
  assert.throws(() => mergeSettings(base, { audioQuality: '1M' }), /áudio/i);
  // outputDir não entra por merge/IPC: é ignorado, mantém o atual
  assert.equal(mergeSettings({ ...base, outputDir: 'C:\\Atual' }, { outputDir: 'C:\\Outra' }).outputDir, 'C:\\Atual');
  assert.throws(() => mergeSettings(base, null), /configurações/i);
});

test('saveSettings grava de forma atômica e loadSettings lê de volta', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zypa-settings-'));
  const file = path.join(dir, 'settings.json');
  try {
    const saved = saveSettings(file, {
      outputDir: 'C:\\Vídeos',
      mode: 'mp3',
      quality: '720',
      audioQuality: '128K'
    });
    assert.equal(saved.mode, 'mp3');
    const loaded = loadSettings(file, DEFAULTS);
    assert.deepEqual(loaded, saved);
    assert.equal(fs.existsSync(file + '.tmp'), false);

    fs.writeFileSync(file, '{quebrado');
    assert.deepEqual(loadSettings(file, { ...DEFAULTS, outputDir: 'C:\\X' }), { ...DEFAULTS, outputDir: 'C:\\X' });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
