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
  if (manifest.size != null && (!Number.isSafeInteger(manifest.size) || manifest.size <= 0)) {
    throw new AppError('INVALID_UPDATE', 'Tamanho do instalador inválido.');
  }
  // 🔒 Frescor: manifesto novo traz expiresAt assinado; vencido é recusado
  // (replay de manifesto antigo). Ausente = manifesto legado, aceito.
  if (manifest.expiresAt != null) {
    const exp = Date.parse(manifest.expiresAt);
    if (!Number.isFinite(exp)) {
      throw new AppError('INVALID_UPDATE', 'Validade do manifesto inválida.');
    }
    if (exp < Date.now()) {
      throw new AppError('UPDATE_EXPIRED', 'O manifesto de atualização venceu. Verifique novamente mais tarde.');
    }
  }
  if (manifest.portable != null) {
    const p = manifest.portable;
    if (!p || typeof p !== 'object' || !isHexSha256(p.sha256) ||
        typeof p.url !== 'string' || !p.url.startsWith('https://')) {
      throw new AppError('INVALID_UPDATE', 'Dados do portátil inválidos no manifesto.');
    }
  }
  return true;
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
  assertValidManifest
};
