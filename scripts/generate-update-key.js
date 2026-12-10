// Gera (uma vez) o par Ed25519 usado para assinar o versao.json.
// A chave PRIVADA fica fora do repositório, em ~/.zypa/update-signing-key.pem.
// A chave PÚBLICA vai para lib/update-pubkey.js e é embutida no app.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const dir = path.join(os.homedir(), '.zypa');
const privFile = path.join(dir, 'update-signing-key.pem');
const pubFile = path.join(__dirname, '..', 'lib', 'update-pubkey.js');
const force = process.argv.includes('--force');

fs.mkdirSync(dir, { recursive: true });

let privateKeyPem;
if (!force && fs.existsSync(privFile)) {
  privateKeyPem = fs.readFileSync(privFile, 'utf8');
  console.log('Usando chave existente:', privFile);
} else {
  if (fs.existsSync(privFile)) {
    const backup = privFile + '.bak-' + new Date().toISOString().replace(/[:.]/g, '-');
    fs.copyFileSync(privFile, backup);
    console.log('Backup da chave antiga em:', backup);
    console.log('ATENÇÃO: apps já instalados confiam na chave antiga; siga a rotação em docs/ATUALIZACOES.md.');
  }
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
  privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  fs.writeFileSync(privFile, privateKeyPem, { mode: 0o600 });
  console.log('Chave privada criada:', privFile);
}

const priv = crypto.createPrivateKey(privateKeyPem);
const pub = crypto.createPublicKey(priv);
const publicKeyPem = pub.export({ type: 'spki', format: 'pem' });

const js = `'use strict';\n\n// Chave PÚBLICA de verificação do manifesto de atualização (Ed25519).\n// A chave privada NUNCA fica no repositório; veja docs/ATUALIZACOES.md.\nmodule.exports = {\n  publicKey: ${JSON.stringify(publicKeyPem)}\n};\n`;
fs.writeFileSync(pubFile, js);
console.log('Chave pública gravada em:', pubFile);
console.log('Guarde a chave privada e cadastre o conteúdo dela em GitHub Secrets (ZYPA_UPDATE_PRIVATE_KEY).');
