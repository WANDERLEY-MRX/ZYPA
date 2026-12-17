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
    'mesma chave em 1 PC e 1 celular',
    'segundo PC ou um segundo celular',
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

test('s: regra da chave é a mesma em todo texto (1 PC + 1 celular)', () => {
  // Regressão 2026-12-17: ativação, privacidade e comentários diziam
  // "1 chave = 1 PC", mas o painel sempre aceitou 1 PC + 1 celular com
  // a mesma chave. Texto que volta a dizer só PC reprova aqui.
  const readme = read('README.md');
  const privacy = require('../src/privacy-scroll.js');
  for (const src of [html, renderer, license, main, readme]) {
    assert.doesNotMatch(src, /1 chave = 1 (PC|computador)/);
    assert.doesNotMatch(src, /1 licen[çc]a = 1 PC/);
    assert.doesNotMatch(src, /vale para um computador só/);
    assert.doesNotMatch(src, /vale pra um só/);
  }
  assert.match(html, /mesma chave vale para <strong>1 PC e 1 celular<\/strong>/);
  assert.match(renderer, /mesma chave vale para <strong>1 PC e 1 celular<\/strong>/);
  assert.match(license, /Cada chave vale pra 1 PC e 1 celular/);
  assert.match(readme, /mesma chave vale para 1 PC e 1 celular/);
  // Política mudou de texto: versão nova obriga aceite novo, e a data
  // mostrada na tela bate com a versão guardada.
  assert.equal(privacy.PRIVACY_VERSION, '2026-12-17.1');
  assert.equal(privacy.needsAcceptance('2026-12-13.2'), true);
  assert.match(html, /Versão de 17\/12\/2026/);
});
