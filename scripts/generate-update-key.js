// Gera (uma vez) o par Ed25519 usado para assinar o versao.json.
// A chave PRIVADA fica fora do repositório, em ~/.zypa/update-signing-key.pem.
// A chave PÚBLICA vai para lib/update-pubkey.js e é embutida no app.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

// No Windows, mode 0600 não vira ACL: restringe pasta/arquivo ao usuário
// atual com icacls (melhor esforço; avisa se falhar, sem apagar nada).
function restrictAcl(target, isDir) {
  if (process.platform !== 'win32') return;
  try {
    const user = process.env.USERNAME;
    if (!user) throw new Error('USERNAME ausente');
    execFileSync('icacls', [target, '/inheritance:r', '/grant:r',
      user + ':' + (isDir ? '(OI)(CI)F' : 'F')], { stdio: 'pipe', windowsHide: true });
  } catch (e) {
    console.log('AVISO: não consegui restringir a ACL de ' + target + ' (' + e.message +
      '). Restrinja manualmente: só o seu usuário deve ler a chave privada.');
  }
}

const dir = path.join(os.homedir(), '.zypa');
const privFile = path.join(dir, 'update-signing-key.pem');
const pubFile = path.join(__dirname, '..', 'lib', 'update-pubkey.js');
const force = process.argv.includes('--force');

fs.mkdirSync(dir, { recursive: true });
restrictAcl(dir, true);

let privateKeyPem;
if (!force && fs.existsSync(privFile)) {
  privateKeyPem = fs.readFileSync(privFile, 'utf8');
  console.log('Usando chave existente:', privFile);
} else {
  if (fs.existsSync(privFile)) {
    const backup = privFile + '.bak-' + new Date().toISOString().replace(/[:.]/g, '-');
    fs.copyFileSync(privFile, backup);
    try { fs.chmodSync(backup, 0o600); } catch {}
    restrictAcl(backup, false);
    console.log('Backup da chave antiga em:', backup);
    console.log('ATENÇÃO: apps já instalados confiam na chave antiga; siga a rotação em docs/ATUALIZACOES.md.');
  }
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
  privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  // wx + rename: nunca escrever através de symlink plantado no destino.
  const tmpPriv = privFile + '.tmp-' + crypto.randomBytes(6).toString('hex');
  fs.writeFileSync(tmpPriv, privateKeyPem, { mode: 0o600, flag: 'wx' });
  fs.renameSync(tmpPriv, privFile);
  restrictAcl(privFile, false);
  console.log('Chave privada criada:', privFile);
}

const priv = crypto.createPrivateKey(privateKeyPem);
const pub = crypto.createPublicKey(priv);
const publicKeyPem = pub.export({ type: 'spki', format: 'pem' });

const js = `'use strict';\n\n// Chave PÚBLICA de verificação do manifesto de atualização (Ed25519).\n// A chave privada NUNCA fica no repositório; veja docs/ATUALIZACOES.md.\nmodule.exports = {\n  publicKey: ${JSON.stringify(publicKeyPem)}\n};\n`;
fs.writeFileSync(pubFile, js);
console.log('Chave pública gravada em:', pubFile);
console.log('Guarde a chave privada e cadastre o conteúdo dela em GitHub Secrets (ZYPA_UPDATE_PRIVATE_KEY).');
