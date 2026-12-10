// Assina update/versao.json com Ed25519.
// A chave privada vem de ZYPA_UPDATE_PRIVATE_KEY (PEM) ou ~/.zypa/update-signing-key.pem.
// Uso: node scripts/sign-update.js [arquivo]
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { manifestPayload, verifyManifestSignature, assertValidManifest } = require('../lib/version');
const pkg = require('../package.json');
const { publicKey } = require('../lib/update-pubkey');

const file = path.resolve(process.argv[2] || path.join(__dirname, '..', 'update', 'versao.json'));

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

function main() {
  if (!fs.existsSync(file)) throw new Error('Manifesto não encontrado: ' + file);
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    throw new Error('Manifesto não é um JSON válido.');
  }
  // 🔒 Não é oráculo de assinatura: só assina manifesto são, deste repo,
  // desta versão, com hash conferindo com o instalador em dist/ (se houver).
  assertValidManifest(manifest, { requireSignature: false });
  const expectedUrl = `https://github.com/WANDERLEY-MRX/ZYPA/releases/download/v${manifest.version}/ZYPA-Setup-${manifest.version}.exe`;
  if (manifest.url !== expectedUrl) throw new Error('URL do manifesto não confere com o repositório/versão.');
  if (manifest.version !== pkg.version) {
    throw new Error(`Versão do manifesto (${manifest.version}) difere do package.json (${pkg.version}).`);
  }
  const setupFile = path.join(__dirname, '..', 'dist', `ZYPA-Setup-${manifest.version}.exe`);
  if (fs.existsSync(setupFile)) {
    const digest = crypto.createHash('sha256').update(fs.readFileSync(setupFile)).digest('hex');
    if (digest !== manifest.sha256) throw new Error('SHA-256 do manifesto não confere com o instalador em dist/.');
    if (manifest.size && manifest.size !== fs.statSync(setupFile).size) {
      throw new Error('Tamanho do manifesto não confere com o instalador em dist/.');
    }
  }
  const privateKey = crypto.createPrivateKey(loadPrivateKey());
  const sig = crypto.sign(null, Buffer.from(manifestPayload(manifest), 'utf8'), privateKey);
  manifest.signature = sig.toString('base64');
  if (!verifyManifestSignature(manifest, publicKey)) {
    throw new Error('A assinatura gerada não confere com a chave pública embutida no app.');
  }
  assertValidManifest(manifest);
  fs.writeFileSync(file, JSON.stringify(manifest, null, 2) + '\n');
  const distCopy = path.join(__dirname, '..', 'dist', 'versao.json');
  if (fs.existsSync(path.dirname(distCopy))) fs.copyFileSync(file, distCopy);
  console.log('Assinado:', file);
  console.log('  signature', manifest.signature.slice(0, 24) + '…');
}

try {
  main();
} catch (e) {
  console.error('ERRO:', e.message);
  process.exit(1);
}
