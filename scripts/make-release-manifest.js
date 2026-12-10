// Gera update/versao.json (sem assinatura) a partir do instalador em dist/.
// Uso:
//   node scripts/make-release-manifest.js
//   node scripts/make-release-manifest.js --notes "Correções e melhorias"
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const pkg = require(path.join(ROOT, 'package.json'));
const OWNER_REPO = 'WANDERLEY-MRX/ZYPA';

function arg(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : '';
}

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function main() {
  const version = pkg.version;
  const setup = path.join(ROOT, 'dist', `ZYPA-Setup-${version}.exe`);
  if (!fs.existsSync(setup)) {
    throw new Error(`Instalador não encontrado: ${setup}. Rode "npm run build" antes.`);
  }
  const size = fs.statSync(setup).size;
  const notes = arg('--notes') || pkg.description || `ZYPA v${version}`;
  const tag = `v${version}`;
  const url = `https://github.com/${OWNER_REPO}/releases/download/${tag}/ZYPA-Setup-${version}.exe`;

  const manifest = {
    version,
    notes: String(notes).slice(0, 1000),
    url,
    sha256: sha256(setup),
    size,
    // 🔒 Validade assinada: manifesto velho não pode ser replayado depois.
    expiresAt: new Date(Date.now() + 180 * 24 * 60 * 60 * 1000).toISOString()
  };
  const portable = path.join(ROOT, 'dist', `ZYPA-Portable-${version}.exe`);
  if (fs.existsSync(portable)) {
    manifest.portable = {
      url: `https://github.com/${OWNER_REPO}/releases/download/${tag}/ZYPA-Portable-${version}.exe`,
      sha256: sha256(portable),
      size: fs.statSync(portable).size
    };
  }

  const outDir = path.join(ROOT, 'update');
  fs.mkdirSync(outDir, { recursive: true });
  const out = path.join(outDir, 'versao.json');
  fs.writeFileSync(out, JSON.stringify(manifest, null, 2) + '\n');
  fs.copyFileSync(out, path.join(ROOT, 'dist', 'versao.json'));
  console.log('Manifesto gerado:', out);
  console.log(`  versão  ${version}`);
  console.log(`  tamanho ${(size / 1048576).toFixed(1)} MB`);
  console.log(`  sha256  ${manifest.sha256}`);
  console.log(`  url     ${url}`);
  console.log('Agora assine com: npm run sign:update');
}

try {
  main();
} catch (e) {
  console.error('ERRO:', e.message);
  process.exit(1);
}
