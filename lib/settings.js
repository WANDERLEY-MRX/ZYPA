'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { AppError } = require('./errors');
const { isUncOrDevicePath } = require('./security');

const DEFAULTS = Object.freeze({
  outputDir: '',
  mode: 'mp4',
  quality: 'best',
  audioQuality: '320K'
});

const MODES = new Set(['mp4', 'mp3']);
const QUALITIES = new Set(['best', '2160', '1440', '1080', '720', '480', '360']);
const AUDIO_QUALITIES = new Set(['320K', '256K', '192K', '128K', '96K', '64K']);

function pickEnum(value, allowed, fallback) {
  return allowed.has(value) ? value : fallback;
}

function normalizeSettings(raw, base) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const b = base || DEFAULTS;
  // UNC/dispositivo nem é guardado (core-01): settings plantado com
  // //servidor/share cai para o padrão antes de qualquer stat.
  const outputDir = typeof r.outputDir === 'string' && r.outputDir.length <= 1024 &&
      !isUncOrDevicePath(r.outputDir) && !/[\u0000-\u001f\u007f]/.test(r.outputDir)
    ? r.outputDir
    : (typeof b.outputDir === 'string' && !isUncOrDevicePath(b.outputDir) ? b.outputDir : '');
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
    // 🔒 SEGURANÇA: lstat (não segue link): settings.json como symlink/
    // junction para UNC/outro lugar é ignorado sem tocar o destino
    // (core-12); teto de leitura contra settings plantado gigante.
    const lst = fs.lstatSync(file);
    if (!lst.isSymbolicLink() && lst.isFile() && lst.size <= 64 * 1024) {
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
    // Se settings.json for um link plantado, remove o LINK (nunca escreve
    // através dele); o rename abaixo cria arquivo regular novo.
    try { if (fs.lstatSync(file).isSymbolicLink()) fs.rmSync(file, { force: true }); } catch {}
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
      // altura real detectada (2160/1440/240...) mapeia p/ opção suportada
      const q = String(patch.quality);
      if (QUALITIES.has(q)) clean.quality = q;
      else if (/^\d+$/.test(q)) {
        const n = Number(q);
        // teto pedido é teto: 1440 não vira 'best' (2160) nem 2160 vira outra coisa
        clean.quality = n >= 2160 ? '2160' : n >= 1440 ? '1440' : n >= 1080 ? '1080' : n >= 720 ? '720' : n >= 480 ? '480' : '360';
      } else throw new AppError('INVALID_SETTINGS', 'Qualidade inválida.');
    } else if (key === 'audioQuality') {
      const aq = String(patch.audioQuality).toUpperCase();
      if (!AUDIO_QUALITIES.has(aq)) throw new AppError('INVALID_SETTINGS', 'Qualidade de áudio inválida.');
      clean.audioQuality = aq;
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
