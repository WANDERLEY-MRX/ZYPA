'use strict';

// Ordens 2026-12-13 noite: atualizar nunca depende de licença; licença
// colocada não pede de novo; aceite da privacidade só após rolar até o
// fim; lote parcial com resumo honesto; tela de prazo encerrado.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const main = read('main.js');
const html = read('src/index.html');
const renderer = read('src/renderer.js');
const privacy = require('../src/privacy-scroll');
const lic = require('../lib/license');

function handlerBlock(channel) {
  const i = main.indexOf("handle('" + channel + "'");
  assert.ok(i >= 0, 'handler ' + channel);
  return main.slice(i, i + 700);
}

test('t: verificar/baixar atualização não passa pela trava de licença', () => {
  for (const ch of ['check-for-updates', 'download-update']) {
    assert.doesNotMatch(handlerBlock(ch), /assertLicensed/, ch + ' sem licença');
  }
  // E o uso continua travado: baixar vídeo/analisar exigem licença.
  assert.match(handlerBlock('analyze-url'), /assertLicensed/);
  assert.match(main, /async function startDownload[\s\S]{0,200}assertLicensed/);
});

test('t: botão Verificar atualização visível no início e na tela de licença', () => {
  assert.ok((html.match(/data-check-update/g) || []).length >= 2);
  assert.match(html, /Verificar atualização/);
  assert.match(html, /Atualizar não precisa de licença/);
  assert.match(renderer, /querySelectorAll\('\[data-check-update\]'\)/);
});

test('t: aceite da privacidade só no fim da rolagem, com margem e versão', () => {
  const box = { scrollTop: 0, clientHeight: 400, scrollHeight: 1200 };
  assert.equal(privacy.isScrolledToBottom(box), false);
  box.scrollTop = 776; // 776+400 = 1176 = 1200-24 (margem)
  assert.equal(privacy.isScrolledToBottom(box), true);
  box.scrollTop = 800;
  assert.equal(privacy.isScrolledToBottom(box), true);
  // Conteúdo que já cabe inteiro libera sem rolar.
  assert.equal(privacy.isScrolledToBottom({ scrollTop: 0, clientHeight: 500, scrollHeight: 480 }), true);
  assert.equal(privacy.scrollProgress({ scrollTop: 400, clientHeight: 400, scrollHeight: 1200 }), 0.5);
  // Versão mudou, pede de novo; mesma versão, não.
  assert.equal(privacy.needsAcceptance(privacy.PRIVACY_VERSION), false);
  assert.equal(privacy.needsAcceptance('2026-12-13.1'), true);
  assert.equal(privacy.needsAcceptance(''), true);
  // UI: botão nasce desabilitado, caixa rolável focável, aceite registrado.
  assert.match(html, /id="btnPrivacyClose" disabled/);
  assert.match(html, /id="privacyScroll"[^>]*tabindex="0"/);
  assert.match(html, /Role até o fim para aceitar/);
  assert.match(renderer, /zypa-privacy-accepted-version/);
  assert.match(renderer, /privacyNeedsAcceptance\(\)\) openPrivacy\(\)/);
});

test('t: licença ativada persiste entre aberturas e não pede de novo', async () => {
  const keys = crypto.generateKeyPairSync('ed25519');
  const publicKeyPem = keys.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const nowMs = Date.parse('2026-12-13T12:00:00.000Z');
  const fingerprint = 'fingerprint-persistencia-123';
  const sign = (payload) => {
    const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    return body + '.' + crypto.sign(null, Buffer.from(body, 'utf8'), keys.privateKey).toString('base64url');
  };
  const fetchImpl = async (url, { body } = {}) => {
    if (url.endsWith('/api/chave-publica')) {
      return { status: 200, data: { ok: true, chavePublica: publicKeyPem } };
    }
    const tokenExpiresAt = new Date(nowMs + 3 * 864e5).toISOString();
    const licenseExpiresAt = new Date(nowMs + 30 * 864e5).toISOString();
    return { status: 200, data: { ok: true, token: sign({
      licenseId: 1, plan: 'mes', licenseExpiresAt, tokenExpiresAt,
      fingerprintHash: lic.fingerprintHashForToken(fingerprint)
    }), plano: 'mes', licencaVenceEm: licenseExpiresAt, tokenVenceEm: tokenExpiresAt } };
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zypa-persist-'));
  const file = path.join(dir, 'license.json');
  const cipher = {
    available: () => true,
    encrypt: (s) => Buffer.from(s, 'utf8'),
    decrypt: (b) => b.toString('utf8')
  };
  const deps = {
    file, cipher, fetchImpl,
    getDevice: async () => ({ fingerprint, deviceLabel: 'Windows teste · x64' }),
    serverUrl: 'https://painel.invalid', pinnedPublicKeyPem: publicKeyPem,
    now: () => nowMs
  };
  const first = lic.createLicenseManager(deps);
  const st1 = await first.activate('ZYPA-AAAAA-BBBBB-CCCCC-DDDDD');
  assert.equal(st1.active, true);
  // Reabrir o app: gerente novo, mesmo arquivo, sem digitar chave.
  const reopened = lic.createLicenseManager(deps);
  const st2 = await reopened.status();
  assert.equal(st2.active, true, 'não pede a chave de novo');
  await reopened.assertActive();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('t: prazo encerrado tem tela própria com preços e contato', () => {
  assert.match(renderer, /Seu prazo acabou/);
  assert.match(renderer, /R\$ 7,90/);
  assert.match(renderer, /R\$ 37,00/);
  assert.match(renderer, /@wanderley\.hq/);
  assert.match(read('src/styles.css'), /data-state="expired"/);
});

test('t: lote parcial resume baixados e falhados, sem prometer perfeição', () => {
  assert.match(renderer, /de \$\{total\} baixaram/);
  assert.match(renderer, /ficou\(aram\) na fila com o motivo/);
  const dlg = html.slice(html.indexOf('id="privacyDialog"'), html.indexOf('id="toasts"'));
  assert.match(dlg, /Nada aqui promete que todo download vai dar certo/);
  assert.match(dlg, /180 dias/);
  assert.match(dlg, /Atualizar não precisa de licença/);
});
