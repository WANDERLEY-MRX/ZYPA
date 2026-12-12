// Assina update/versao.json com Ed25519.
// A chave privada vem de ZYPA_UPDATE_PRIVATE_KEY (PEM) ou ~/.zypa/update-signing-key.pem.
// Uso: node scripts/sign-update.js [arquivo]
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { manifestPayload, verifyManifestSignature, assertValidManifest } = require('../lib/version');

// Teto de validade: manifesto assinado vale no máximo ~13 meses. Sem
// expiresAt, vencido ou com validade absurda, o assinador RECUSA assinar
// (o app ainda aceita manifesto legado sem validade; nenhum novo nasce assim).
const MAX_TTL_MS = 366 * 24 * 60 * 60 * 1000;

function loadPrivateKey() {
  const fromEnv = process.env.ZYPA_UPDATE_PRIVATE_KEY;
  if (fromEnv && fromEnv.includes('BEGIN PRIVATE KEY')) {
    return fromEnv.replace(/\\n/g, '\n');
  }
  const keyFile = path.join(os.homedir(), '.zypa', 'update-signing-key.pem');
  if (!fs.existsSync(keyFile)) {
    throw new Error('Chave privada não encontrada. Rode "node scripts/generate-update-key.js" ou defina ZYPA_UPDATE_PRIVATE_KEY.');
  }
  return fs.readFileSync(keyFile, 'utf8');
}

function assertSignable(manifest, { expectedVersion, now = Date.now() } = {}) {
  assertValidManifest(manifest, { requireSignature: false });
  const expectedUrl = 'https://github.com/WANDERLEY-MRX/ZYPA/releases/download/v' +
    manifest.version + '/ZYPA-Setup-' + manifest.version + '.exe';
  if (manifest.url !== expectedUrl) throw new Error('URL do manifesto não confere com o repositório/versão.');
  if (expectedVersion && manifest.version !== expectedVersion) {
    throw new Error('Versão do manifesto (' + manifest.version + ') difere do package.json (' + expectedVersion + ').');
  }
  // expiresAt obrigatório, no futuro e dentro do teto.
  if (!manifest.expiresAt) throw new Error('Manifesto sem expiresAt: gere de novo com make:manifest.');
  const exp = Date.parse(manifest.expiresAt);
  if (!Number.isFinite(exp)) throw new Error('expiresAt inválido no manifesto.');
  if (exp <= now) throw new Error('Manifesto já vencido: gere de novo com make:manifest.');
  if (exp - now > MAX_TTL_MS) throw new Error('expiresAt longe demais (teto de 366 dias).');
  if (manifest.portable != null) {
    const expectedPortable = 'https://github.com/WANDERLEY-MRX/ZYPA/releases/download/v' +
      manifest.version + '/ZYPA-Portable-' + manifest.version + '.exe';
    if (manifest.portable.url !== expectedPortable) {
      throw new Error('URL do portátil não confere com o repositório/versão.');
    }
  }
  return true;
}

function signManifest(manifest, privateKeyPem, publicKeyPem, opts = {}) {
  assertSignable(manifest, opts);
  const privateKey = crypto.createPrivateKey(privateKeyPem);
  const sig = crypto.sign(null, Buffer.from(manifestPayload(manifest), 'utf8'), privateKey);
  const signed = { ...manifest, signature: sig.toString('base64') };
  if (!verifyManifestSignature(signed, publicKeyPem)) {
    throw new Error('A assinatura gerada não confere com a chave pública embutida no app.');
  }
  assertValidManifest(signed);
  return signed;
}

function main() {
  const pkg = require('../package.json');
  const { publicKey } = require('../lib/update-pubkey');
  const file = path.resolve(process.argv[2] || path.join(__dirname, '..', 'update', 'versao.json'));
  if (!fs.existsSync(file)) throw new Error('Manifesto não encontrado: ' + file);
  let manifest;
  try { manifest = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch { throw new Error('Manifesto não é um JSON válido.'); }
  // Não é oráculo de assinatura: só assina manifesto são, deste repo, desta
  // versão, com hash conferindo com o instalador em dist/ (se houver).
  assertSignable(manifest, { expectedVersion: pkg.version });
  // Assinador NÃO assina manifesto sem conferir com o arquivo real:
  // sem o instalador em dist/ não há o que assinar (hash no papel
  // qualquer um escreve).
  const setupFile = path.join(__dirname, '..', 'dist', 'ZYPA-Setup-' + manifest.version + '.exe');
  if (!fs.existsSync(setupFile)) {
    throw new Error('Instalador não encontrado em dist/ para conferir o manifesto: ' + setupFile);
  }
  {
    const digest = crypto.createHash('sha256').update(fs.readFileSync(setupFile)).digest('hex');
    if (digest !== String(manifest.sha256).toLowerCase()) throw new Error('SHA-256 do manifesto não confere com o instalador em dist/.');
    if (manifest.size !== fs.statSync(setupFile).size) {
      throw new Error('Tamanho do manifesto não confere com o instalador em dist/.');
    }
  }
  const portableFile = path.join(__dirname, '..', 'dist', 'ZYPA-Portable-' + manifest.version + '.exe');
  if (manifest.portable) {
    if (!fs.existsSync(portableFile)) {
      throw new Error('Portátil não encontrado em dist/ para conferir o manifesto: ' + portableFile);
    }
    const digest = crypto.createHash('sha256').update(fs.readFileSync(portableFile)).digest('hex');
    if (digest !== String(manifest.portable.sha256).toLowerCase()) throw new Error('SHA-256 do portátil não confere com dist/.');
    if (manifest.portable.size !== fs.statSync(portableFile).size) {
      throw new Error('Tamanho do portátil não confere com dist/.');
    }
  }
  const signed = signManifest(manifest, loadPrivateKey(), publicKey, { expectedVersion: pkg.version });
  fs.writeFileSync(file, JSON.stringify(signed, null, 2) + '\n');
  const distCopy = path.join(__dirname, '..', 'dist', 'versao.json');
  if (fs.existsSync(path.dirname(distCopy))) fs.copyFileSync(file, distCopy);
  console.log('Assinado:', file);
  console.log('  signature', signed.signature.slice(0, 24) + '…');
}

if (require.main === module) {
  try { main(); } catch (e) { console.error('ERRO:', e.message); process.exit(1); }
}
module.exports = { assertSignable, signManifest, MAX_TTL_MS };
