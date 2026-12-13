// Frente S: privacidade/LGPD no app — o texto da tela precisa bater com
// o que o código realmente coleta. Se a coleta mudar, este teste obriga
// a política a mudar junto.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const html = read('src/index.html');
const renderer = read('src/renderer.js');
const main = read('main.js');
const license = read('lib/license.js');

test('s: tela de privacidade existe e abre do rodapé e da ativação', () => {
  for (const id of ['privacyDialog', 'btnPrivacy', 'btnPrivacyLicense', 'btnPrivacyClose']) {
    assert.ok(html.includes('id="' + id + '"'), 'index.html tem #' + id);
  }
  assert.match(renderer, /\$\('btnPrivacy'\)\.onclick = openPrivacy/);
  assert.match(renderer, /\$\('btnPrivacyLicense'\)\.onclick = openPrivacy/);
  assert.match(html, /Privacidade, sem enrolação/);
});

test('s: política declara coleta real, finalidade, base legal, retenção, direitos e contato', () => {
  const dlg = html.slice(html.indexOf('id="privacyDialog"'), html.indexOf('id="toasts"'));
  for (const trecho of [
    'hash', 'identificador do Windows', 'nunca sai daqui',
    'IP', 'só como hash',
    '1 chave em 1 PC',
    'art. 7º, V', 'art. 7º, IX',
    'histórico de downloads', 'Sem conta, sem rastreamento',
    'criptografada pelo Windows', 'chave não fica guardada',
    'enquanto sua licença existir',
    'pedir pra apagar', 'ANPD', '@wanderley.hq'
  ]) {
    assert.ok(dlg.includes(trecho), 'política menciona: ' + trecho);
  }
  // Nada inventado: sem CNPJ, sem endereço, sem empresa fictícia.
  assert.doesNotMatch(dlg, /CNPJ|\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}/);
  assert.doesNotMatch(dlg, /\bRua\b|\bAvenida\b|CEP \d/);
});

test('s: o código coleta só o que a política diz', () => {
  // Fingerprint é hash do MachineGuid (ou de id aleatório de reserva);
  // o identificador bruto nunca é enviado.
  assert.match(license, /function fingerprintFromMachineGuid/);
  assert.match(license, /sha256Hex\('zypa-fingerprint-v1:' \+ String\(rawId\)\)/);
  assert.match(license, /body: \{ chave: key, fingerprint, deviceLabel: deviceLabel \|\| null \}/);
  assert.match(license, /body: \{ token: s\.token, fingerprint \}/);
  // Rótulo do aparelho: só plataforma + versão + arquitetura.
  assert.match(main, /platformLabel \+ ' ' \+ os\.release\(\) \+ ' · ' \+ process\.arch/);
  assert.doesNotMatch(main, /os\.hostname\(\)|os\.userInfo\(\)/);
  // Sem telemetria/analytics no app.
  for (const src of [main, renderer, license]) {
    assert.doesNotMatch(src, /analytics|telemetry|telemetria|sentry|mixpanel|gtag/i);
  }
  // Chave de licença não é persistida: só token criptografado + prefixo.
  assert.match(license, /keyPrefix/);
  assert.doesNotMatch(license, /stored = \{[^}]*\bkey:/);
});
