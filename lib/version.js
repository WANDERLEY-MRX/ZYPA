'use strict';

const crypto = require('crypto');
const { AppError } = require('./errors');

const VERSION_RE = /^\d{1,6}\.\d{1,6}\.\d{1,6}$/;

function isValidVersion(v) {
  return typeof v === 'string' && VERSION_RE.test(v);
}

function normalizeVersion(v) {
  return String(v == null ? '' : v).trim().replace(/^v/i, '');
}

/** Compara versões x.y.z. Retorna -1, 0 ou 1. */
function compareVersions(a, b) {
  const pa = normalizeVersion(a).split('.').map((n) => parseInt(n, 10) || 0);
  const pb = normalizeVersion(b).split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d !== 0) return d > 0 ? 1 : -1;
  }
  return 0;
}

/** JSON canônico (chaves ordenadas recursivamente) para assinatura estável. */
function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) out[key] = canonicalize(value[key]);
    return out;
  }
  return value;
}

function canonicalJson(value) {
  return JSON.stringify(canonicalize(value));
}

function manifestPayload(manifest) {
  const payload = {};
  for (const [k, v] of Object.entries(manifest || {})) {
    if (k !== 'signature') payload[k] = v;
  }
  return canonicalJson(payload);
}

function isHexSha256(s) {
  return typeof s === 'string' && /^[a-f0-9]{64}$/i.test(s);
}

/**
 * Verifica a assinatura Ed25519 do manifesto. Sem chave pública ou sem
 * assinatura, falha (fail secure).
 */
function verifyManifestSignature(manifest, publicKeyPem) {
  if (!manifest || typeof manifest !== 'object') return false;
  if (typeof publicKeyPem !== 'string' || !publicKeyPem.includes('BEGIN PUBLIC KEY')) return false;
  if (typeof manifest.signature !== 'string' || !manifest.signature) return false;
  let sig;
  try { sig = Buffer.from(manifest.signature, 'base64'); } catch { return false; }
  if (!sig.length || sig.length > 256) return false;
  try {
    return crypto.verify(
      null,
      Buffer.from(manifestPayload(manifest), 'utf8'),
      publicKeyPem,
      sig
    );
  } catch {
    return false;
  }
}

// Teto de validade do manifesto: o gerador emite 365 dias; 366 dá margem
// para renovação anual sem aceitar manifesto "eterno" (sc-03/onda-04).
const MAX_MANIFEST_VALIDITY_MS = 366 * 24 * 60 * 60 * 1000;

function assertValidManifest(manifest, options) {
  // 🔒 Por padrão exige assinatura (caminho do app). Só o assinador, antes
  // de assinar, pode validar o manifesto ainda sem assinatura.
  const requireSignature = !options || options.requireSignature !== false;
  if (!manifest || typeof manifest !== 'object') {
    throw new AppError('INVALID_UPDATE', 'Manifesto de atualização inválido.');
  }
  if (!isValidVersion(manifest.version)) {
    throw new AppError('INVALID_UPDATE', 'Versão do manifesto inválida.');
  }
  if (!isHexSha256(manifest.sha256)) {
    throw new AppError('INVALID_UPDATE', 'Hash do instalador inválido.');
  }
  if (typeof manifest.url !== 'string' || !manifest.url.startsWith('https://')) {
    throw new AppError('INVALID_UPDATE', 'Link do instalador inválido.');
  }
  if (requireSignature && (typeof manifest.signature !== 'string' || !manifest.signature)) {
    throw new AppError('INVALID_UPDATE', 'Manifesto sem assinatura.');
  }
  // size é OBRIGATÓRIO: sem ele o download não tem teto esperado nem
  // conferência de completude (o gerador sempre emite).
  if (!Number.isSafeInteger(manifest.size) || manifest.size <= 0) {
    throw new AppError('INVALID_UPDATE', 'Tamanho do instalador inválido.');
  }
  // 🔒 Frescor (sc-03): expiresAt assinado é OBRIGATÓRIO, em ISO, com teto
  // de validade — manifesto sem validade ou válido "para sempre" é recusado
  // (inclusive pelo assinador: sign-update valida antes de assinar).
  // options.allowExpired existe só para o updater AVISAR de versão nova com
  // manifesto vencido, sem instalar (onda-04); nunca para baixar.
  // options.now permite teste determinístico.
  const now = options && Number.isFinite(options.now) ? options.now : Date.now();
  if (typeof manifest.expiresAt !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(manifest.expiresAt)) {
    throw new AppError('INVALID_UPDATE', 'Manifesto sem validade (expiresAt) válida.');
  }
  const exp = Date.parse(manifest.expiresAt);
  if (!Number.isFinite(exp)) {
    throw new AppError('INVALID_UPDATE', 'Validade do manifesto inválida.');
  }
  // Date.parse "corrige" data impossível (2026-02-30 -> 2026-03-02):
  // os componentes escritos precisam ser os da data resultante.
  {
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})/.exec(manifest.expiresAt);
    const d = new Date(exp);
    if (!m || d.getUTCFullYear() !== Number(m[1]) || d.getUTCMonth() + 1 !== Number(m[2]) ||
        d.getUTCDate() !== Number(m[3]) || d.getUTCHours() !== Number(m[4]) ||
        d.getUTCMinutes() !== Number(m[5]) || d.getUTCSeconds() !== Number(m[6])) {
      throw new AppError('INVALID_UPDATE', 'Validade do manifesto inválida.');
    }
  }
  if (exp - now > MAX_MANIFEST_VALIDITY_MS) {
    throw new AppError('INVALID_UPDATE', 'Validade do manifesto longa demais.');
  }
  if (exp < now && !(options && options.allowExpired === true)) {
    throw new AppError('UPDATE_EXPIRED', 'O manifesto de atualização venceu. Verifique novamente mais tarde.');
  }
  if (manifest.portable != null) {
    const p = manifest.portable;
    if (!p || typeof p !== 'object' || !isHexSha256(p.sha256) ||
        typeof p.url !== 'string' || !p.url.startsWith('https://') ||
        !Number.isSafeInteger(p.size) || p.size <= 0) {
      throw new AppError('INVALID_UPDATE', 'Dados do portátil inválidos no manifesto.');
    }
  }
  return true;
}

/**
 * Artefato certo para o modo de execução (f-10): portátil recebe o bloco
 * portable do manifesto; instalado recebe o Setup. Portátil sem bloco
 * portable retorna null — nunca entrega o instalador a quem é portátil.
 */
function selectUpdateArtifact(manifest, portable) {
  if (!manifest || typeof manifest !== 'object') return null;
  if (portable) {
    const p = manifest.portable;
    if (!p || typeof p !== 'object') return null;
    return {
      kind: 'portable',
      fileName: `ZYPA-Portable-${manifest.version}.exe`,
      url: p.url,
      sha256: String(p.sha256).toLowerCase(),
      size: p.size || 0
    };
  }
  return {
    kind: 'setup',
    fileName: `ZYPA-Setup-${manifest.version}.exe`,
    url: manifest.url,
    sha256: String(manifest.sha256).toLowerCase(),
    size: manifest.size || 0
  };
}

/**
 * Piso anti-replay plausível (sc-04): update-floor.json plantado com
 * 999.0.0 não pode bloquear todo update real (DoS). Sem prova assinada
 * (ver updater: piso novo guarda o manifesto), só aceitamos piso dentro
 * de uma janela razoável à frente da versão instalada: mesmo major com
 * até +24 minors, ou major seguinte com minor <= 24. Piso <= versão
 * instalada é inofensivo e aceito. Formato inválido é ignorado.
 */
function isPlausibleVersionFloor(floor, currentVersion) {
  if (!isValidVersion(floor) || !isValidVersion(normalizeVersion(currentVersion))) return false;
  if (compareVersions(floor, currentVersion) <= 0) return true;
  const [fMaj, fMin, fPat] = floor.split('.').map((n) => parseInt(n, 10));
  const [cMaj, cMin, cPat] = normalizeVersion(currentVersion).split('.').map((n) => parseInt(n, 10));
  if (fMaj === cMaj && fMin === cMin) return fPat - cPat <= 50;
  if (fMaj === cMaj) return fMin - cMin <= 24;
  if (fMaj === cMaj + 1) return fMin <= 24;
  return false;
}

module.exports = {
  VERSION_RE,
  isValidVersion,
  normalizeVersion,
  compareVersions,
  canonicalize,
  canonicalJson,
  manifestPayload,
  isHexSha256,
  verifyManifestSignature,
  assertValidManifest,
  MAX_MANIFEST_VALIDITY_MS,
  selectUpdateArtifact,
  isPlausibleVersionFloor
};
