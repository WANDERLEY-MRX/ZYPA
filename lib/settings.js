'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { AppError } = require('./errors');

const DEFAULTS = Object.freeze({
  outputDir: '',
  mode: 'mp4',
  quality: 'best',
  audioQuality: '320K'
});

const MODES = new Set(['mp4', 'mp3']);
const QUALITIES = new Set(['best', '1080', '720', '480', '360']);
const AUDIO_QUALITIES = new Set(['320K', '256K', '192K', '128K', '96K', '64K']);

function pickEnum(value, allowed, fallback) {
  return allowed.has(value) ? value : fallback;
}

function normalizeSettings(raw, base) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const b = base || DEFAULTS;
  const outputDir = typeof r.outputDir === 'string' && r.outputDir.length <= 1024
    ? r.outputDir
    : (typeof b.outputDir === 'string' ? b.outputDir : '');
  return {
    outputDir,
    mode: pickEnum(r.mode, MODES, b.mode || DEFAULTS.mode),
    quality: pickEnum(r.quality, QUALITIES, b.quality || DEFAULTS.quality),
    audioQuality: pickEnum(r.audioQuality, AUDIO_QUALITIES, b.audioQuality || DEFAULTS.audioQuality)
  };
}

function loadSettings(file, defaults) {
  let raw = {};
  try {
    // 🔒 SEGURANÇA: teto de leitura (settings plantado gigante não trava o boot)
    if (fs.statSync(file).size <= 64 * 1024) {
      raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    }
  } catch {}
  return normalizeSettings(raw, defaults);
}

function saveSettings(file, settings) {
  const clean = normalizeSettings(settings, DEFAULTS);
  const tmp = file + '.tmp-' + crypto.randomBytes(6).toString('hex');
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(clean, null, 2) + '\n', { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    fs.renameSync(tmp, file);
  } catch {
    try { fs.rmSync(tmp, { force: true }); } catch {}
    throw new AppError('SETTINGS_WRITE', 'Não foi possível salvar as configurações.');
  }
  return clean;
}

/** Atualização vinda do renderer: só aceita chaves conhecidas e valores válidos. */
function mergeSettings(current, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new AppError('INVALID_SETTINGS', 'Configurações inválidas.');
  }
  // 🔒 SEGURANÇA: outputDir NÃO entra por IPC — só o diálogo nativo
  // (select-folder) define a pasta de destino.
  const allowed = ['mode', 'quality', 'audioQuality'];
  const clean = { ...normalizeSettings(current, DEFAULTS) };
  for (const key of Object.keys(patch)) {
    if (!allowed.includes(key)) continue;
    if (patch[key] === undefined) continue;
    if (key === 'mode') {
      if (!MODES.has(patch.mode)) throw new AppError('INVALID_SETTINGS', 'Formato inválido.');
      clean.mode = patch.mode;
    } else if (key === 'quality') {
      if (!QUALITIES.has(patch.quality)) throw new AppError('INVALID_SETTINGS', 'Qualidade inválida.');
      clean.quality = patch.quality;
    } else if (key === 'audioQuality') {
      if (!AUDIO_QUALITIES.has(patch.audioQuality)) throw new AppError('INVALID_SETTINGS', 'Qualidade de áudio inválida.');
      clean.audioQuality = patch.audioQuality;
    }
  }
  return clean;
}

module.exports = {
  DEFAULTS,
  MODES,
  QUALITIES,
  AUDIO_QUALITIES,
  normalizeSettings,
  loadSettings,
  saveSettings,
  mergeSettings
};
