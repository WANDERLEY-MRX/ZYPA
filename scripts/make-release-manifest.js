// Gera update/versao.json (sem assinatura) a partir do instalador em dist/.
// Uso:
//   node scripts/make-release-manifest.js
//   node scripts/make-release-manifest.js --notes "Correções e melhorias"
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const OWNER_REPO = 'WANDERLEY-MRX/ZYPA';
// Validade assinada: manifesto velho não pode ser replayado depois.
// 365 dias (era 180): um ano sem release nova não pode matar o canal de
// update. O assinador recusa manifesto sem expiresAt ou com validade absurda.
const MANIFEST_TTL_MS = 300 * 24 * 60 * 60 * 1000;

function arg(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : '';
}
function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}
function buildManifest({ version, notes, setupFile, portableFile, now = Date.now() }) {
  if (!/^\d+\.\d+\.\d+$/.test(String(version || ''))) {
    throw new Error('Versão inválida para o manifesto: ' + version);
  }
  if (!setupFile || !fs.existsSync(setupFile)) {
    throw new Error('Instalador não encontrado: ' + setupFile + '. Rode "npm run build" antes.');
  }
  const tag = 'v' + version;
  const manifest = {
    version,
    notes: String(notes || ('ZYPA v' + version)).slice(0, 1000),
    url: 'https://github.com/' + OWNER_REPO + '/releases/download/' + tag + '/ZYPA-Setup-' + version + '.exe',
    sha256: sha256(setupFile),
    size: fs.statSync(setupFile).size,
    // expiresAt SEMPRE presente e coerente (o assinador exige).
    expiresAt: new Date(now + MANIFEST_TTL_MS).toISOString()
  };
  if (portableFile && fs.existsSync(portableFile)) {
    manifest.portable = {
      url: 'https://github.com/' + OWNER_REPO + '/releases/download/' + tag + '/ZYPA-Portable-' + version + '.exe',
      sha256: sha256(portableFile),
      size: fs.statSync(portableFile).size
    };
  }
  return manifest;
}
function main() {
  const pkg = require(path.join(ROOT, 'package.json'));
  const version = pkg.version;
  const manifest = buildManifest({
    version,
    notes: arg('--notes') || pkg.description,
    setupFile: path.join(ROOT, 'dist', 'ZYPA-Setup-' + version + '.exe'),
    portableFile: path.join(ROOT, 'dist', 'ZYPA-Portable-' + version + '.exe')
  });
  const outDir = path.join(ROOT, 'update');
  fs.mkdirSync(outDir, { recursive: true });
  const out = path.join(outDir, 'versao.json');
  fs.writeFileSync(out, JSON.stringify(manifest, null, 2) + '\n');
  fs.copyFileSync(out, path.join(ROOT, 'dist', 'versao.json'));
  console.log('Manifesto gerado:', out);
  console.log('  versão  ' + version);
  console.log('  tamanho ' + (manifest.size / 1048576).toFixed(1) + ' MB');
  console.log('  sha256  ' + manifest.sha256);
  console.log('  url     ' + manifest.url);
  console.log('  validade até ' + manifest.expiresAt);
  console.log('Agora assine com: npm run sign:update');
}
if (require.main === module) {
  try { main(); } catch (e) { console.error('ERRO:', e.message); process.exit(1); }
}
module.exports = { buildManifest, MANIFEST_TTL_MS, OWNER_REPO };
