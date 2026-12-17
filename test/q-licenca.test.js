'use strict';

// Frente Q: ativação por licença. O "painel falso" abaixo reproduz o
// contrato real de ~/workspace/zypa-licencas (mesmos endpoints, mesmo
// formato de token Ed25519 corpo.assinatura, mesmo hash de fingerprint,
// mesma chave 1 PC + 1 celular, token de 3 dias) para provar o lado do app sem
// depender do painel no ar. Um teste roda contra HTTP de verdade.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

const lic = require('../lib/license');
const config = require('../lib/license-config');
const { scrub } = require('../lib/logger');

const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.parse('2026-12-13T12:00:00.000Z');

// ---------- painel falso (contrato fiel) ----------
function makePanel() {
  const keys = crypto.generateKeyPairSync('ed25519');
  const panel = {
    nowMs: T0,
    offline: false,
    privateKey: keys.privateKey,
    publicKeyPem: keys.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    licenses: new Map(), // chave normalizada -> registro
    nextId: 1,
    rotateKeys() {
      const k = crypto.generateKeyPairSync('ed25519');
      panel.privateKey = k.privateKey;
      panel.publicKeyPem = k.publicKey.export({ type: 'spki', format: 'pem' }).toString();
    },
    addLicense(key, { plan = 'mes', days = 30, blocked = false } = {}) {
      const rec = {
        id: panel.nextId++, plan, blocked,
        expiresAt: days === null ? null : new Date(panel.nowMs + days * DAY).toISOString(),
        fingerprintHash: null
      };
      panel.licenses.set(lic.normalizeLicenseKey(key), rec);
      return rec;
    },
    sign(payload) {
      const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
      const sig = crypto.sign(null, Buffer.from(body, 'utf8'), panel.privateKey);
      return body + '.' + sig.toString('base64url');
    },
    issue(rec, fingerprintHash) {
      const tokenExpiresAt = new Date(panel.nowMs + 3 * DAY).toISOString();
      return {
        ok: true,
        token: panel.sign({
          licenseId: rec.id, plan: rec.plan,
          licenseExpiresAt: rec.expiresAt, tokenExpiresAt, fingerprintHash
        }),
        plano: rec.plan, licencaVenceEm: rec.expiresAt, tokenVenceEm: tokenExpiresAt
      };
    },
    handle(pathname, body) {
      if (pathname === '/api/chave-publica') {
        return { status: 200, data: { ok: true, algoritmo: 'Ed25519', chavePublica: panel.publicKeyPem } };
      }
      if (pathname === '/api/ativar') {
        const key = lic.normalizeLicenseKey(body && body.chave);
        const rec = key && panel.licenses.get(key);
        if (!rec) return { status: 403, data: { ok: false, error: 'Chave inválida. Confira se digitou certo e tente de novo.' } };
        if (rec.blocked) return { status: 403, data: { ok: false, error: 'Esta licença está bloqueada. Fale com quem te vendeu o ZYPA.' } };
        if (rec.expiresAt && Date.parse(rec.expiresAt) <= panel.nowMs) {
          return { status: 403, data: { ok: false, error: 'Esta licença venceu. Renove para continuar usando o ZYPA.' } };
        }
        const fh = lic.fingerprintHashForToken(body.fingerprint);
        if (rec.fingerprintHash && rec.fingerprintHash !== fh) {
          return { status: 403, data: { ok: false, error: 'Esta licença já está ativada em outro computador. Cada chave vale para um computador só.' } };
        }
        rec.fingerprintHash = fh;
        return { status: 200, data: panel.issue(rec, fh) };
      }
      if (pathname === '/api/validar') {
        const payload = lic.verifyLicenseToken(body && body.token, panel.publicKeyPem);
        if (!payload) return { status: 403, data: { ok: false, error: 'Sessão inválida. Ative a licença de novo.' } };
        if (lic.fingerprintHashForToken(body.fingerprint) !== payload.fingerprintHash) {
          return { status: 403, data: { ok: false, error: 'Esta licença está ativada em outro computador.' } };
        }
        const rec = [...panel.licenses.values()].find((r) => r.id === payload.licenseId);
        if (!rec) return { status: 403, data: { ok: false, error: 'Licença não encontrada.' } };
        if (rec.blocked) return { status: 403, data: { ok: false, error: 'Esta licença está bloqueada. Fale com quem te vendeu o ZYPA.' } };
        if (rec.expiresAt && Date.parse(rec.expiresAt) <= panel.nowMs) {
          return { status: 403, data: { ok: false, error: 'Esta licença venceu. Renove para continuar usando o ZYPA.' } };
        }
        if (rec.fingerprintHash !== payload.fingerprintHash) {
          return { status: 403, data: { ok: false, error: 'Esta licença foi liberada para outro computador. Ative de novo neste PC.' } };
        }
        return { status: 200, data: panel.issue(rec, payload.fingerprintHash) };
      }
      return { status: 404, data: { ok: false, error: 'não encontrado' } };
    },
    fetchImpl: async (url, { method, body } = {}) => {
      if (panel.offline) throw new Error('ENOTFOUND');
      return panel.handle(new URL(url).pathname, body || {});
    }
  };
  return panel;
}

// Cipher de teste no lugar do safeStorage (AES-256-GCM, chave fixa do teste).
function makeCipher() {
  const key = crypto.createHash('sha256').update('cipher-de-teste').digest();
  return {
    available: () => true,
    encrypt: (plain) => {
      const iv = crypto.randomBytes(12);
      const c = crypto.createCipheriv('aes-256-gcm', key, iv);
      const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
      return Buffer.concat([iv, c.getAuthTag(), ct]);
    },
    decrypt: (buf) => {
      const d = crypto.createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12));
      d.setAuthTag(buf.subarray(12, 28));
      return Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString('utf8');
    }
  };
}

const KEY1 = 'ZYPA-ABCDE-FGHJK-MNPQR-STVWX';
const GUID1 = '11111111-2222-3333-4444-555555555555';
const GUID2 = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

function makeManager(t, panel, opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zypa-lic-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const clock = { nowMs: T0, monoMs: 0 };
  const cipher = opts.cipher || makeCipher();
  const file = path.join(dir, 'license.json');
  const build = (over = {}) => lic.createLicenseManager({
    file, cipher,
    fetchImpl: panel.fetchImpl,
    getDevice: async () => ({
      fingerprint: lic.fingerprintFromMachineGuid(opts.guid || GUID1),
      deviceLabel: 'Windows 10.0.26100 · x64'
    }),
    serverUrl: 'https://painel.teste',
    sleepImpl: async () => {},
    pinnedPublicKeyPem: opts.pinnedPublicKeyPem || '',
    now: () => clock.nowMs,
    monotonic: () => clock.monoMs,
    ...over
  });
  return { manager: build(), build, clock, file, cipher, dir };
}

// ---------- formato da chave ----------
test('q: chave normaliza caixa, espaços, O→0 e I/L→1; formato errado é recusado', () => {
  assert.strictEqual(lic.normalizeLicenseKey('zypa-abcde-fghjk-mnpqr-stvwx'), KEY1);
  assert.strictEqual(lic.normalizeLicenseKey('ABCDE FGHJK MNPQR STVWX'), KEY1);
  assert.strictEqual(lic.normalizeLicenseKey('ZYPA-0O1IL-22222-33333-44444'),
    'ZYPA-00111-22222-33333-44444');
  assert.strictEqual(lic.normalizeLicenseKey('ZYPA-CURTA'), null);
  assert.strictEqual(lic.normalizeLicenseKey('ZYPA-ABCDE-FGHJK-MNPQR-STVWU'), null); // U fora do alfabeto
  assert.strictEqual(lic.normalizeLicenseKey(123), null);
});

test('q: chave é extraída de mensagem colada (WhatsApp) sem guardar o resto', () => {
  const msg = 'Oi! Sua chave do ZYPA é ' + KEY1 + ' — ativa em um computador só, tá?';
  assert.strictEqual(lic.extractLicenseKey(msg), KEY1);
  assert.strictEqual(lic.extractLicenseKey('sem chave aqui'), null);
});

// ---------- fingerprint ----------
test('q: fingerprint do MachineGuid é hash estável e não carrega o GUID', () => {
  const a = lic.fingerprintFromMachineGuid(GUID1);
  assert.strictEqual(a, lic.fingerprintFromMachineGuid('{' + GUID1.toUpperCase() + '}'));
  assert.notStrictEqual(a, lic.fingerprintFromMachineGuid(GUID2));
  assert.match(a, /^[0-9a-f]{64}$/);
  assert.ok(!a.includes(GUID1));
  assert.strictEqual(lic.fingerprintFromMachineGuid('não-é-guid'), null);
  const reg = '\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Cryptography\r\n    MachineGuid    REG_SZ    ' + GUID1 + '\r\n';
  assert.strictEqual(lic.parseMachineGuidRegOutput(reg), GUID1);
  assert.strictEqual(lic.parseMachineGuidRegOutput('lixo'), null);
});

// ---------- URL do painel ----------
test('q: URL real do painel configura; env só fora do empacotado; http só localhost dev', () => {
  assert.deepStrictEqual(
    lic.resolveServerUrl({ configUrl: config.LICENSE_SERVER_URL, isPackaged: true }),
    { url: 'https://zypa.lovable.app', configured: true });
  assert.deepStrictEqual(
    lic.resolveServerUrl({ configUrl: 'https://SEU-PAINEL-ZYPA.vercel.app', isPackaged: true }),
    { url: null, configured: false });
  assert.deepStrictEqual(
    lic.resolveServerUrl({ configUrl: 'https://zypa-licencas.vercel.app/', isPackaged: true }),
    { url: 'https://zypa-licencas.vercel.app', configured: true });
  // teste local: env vence em dev, é ignorada no app empacotado
  assert.strictEqual(lic.resolveServerUrl({
    configUrl: config.LICENSE_SERVER_URL, envUrl: 'http://localhost:3000', isPackaged: false
  }).url, 'http://localhost:3000');
  assert.strictEqual(lic.resolveServerUrl({
    configUrl: config.LICENSE_SERVER_URL, envUrl: 'http://localhost:3000', isPackaged: true
  }).url, 'https://zypa.lovable.app');
  assert.strictEqual(lic.resolveServerUrl({
    configUrl: 'http://painel.exemplo.com', isPackaged: false
  }).configured, false);
  assert.strictEqual(lic.resolveServerUrl({
    configUrl: 'https://user:pass@painel.vercel.app', isPackaged: true
  }).configured, false);
});

// ---------- token ----------
test('q: token adulterado (corpo, assinatura ou chave errada) é recusado', () => {
  const panel = makePanel();
  const rec = panel.addLicense(KEY1);
  const { token } = panel.issue(rec, lic.fingerprintHashForToken('fp'));
  assert.ok(lic.verifyLicenseToken(token, panel.publicKeyPem));
  const [body, sig] = token.split('.');
  const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  payload.plan = 'vitalicio';
  payload.licenseExpiresAt = null;
  const forged = Buffer.from(JSON.stringify(payload)).toString('base64url') + '.' + sig;
  assert.strictEqual(lic.verifyLicenseToken(forged, panel.publicKeyPem), null);
  const sigFlip = (sig[0] === 'A' ? 'B' : 'A') + sig.slice(1);
  assert.strictEqual(lic.verifyLicenseToken(body + '.' + sigFlip, panel.publicKeyPem), null);
  const other = crypto.generateKeyPairSync('ed25519');
  assert.strictEqual(lic.verifyLicenseToken(token,
    other.publicKey.export({ type: 'spki', format: 'pem' }).toString()), null);
  assert.strictEqual(lic.verifyLicenseToken(token + '.extra', panel.publicKeyPem), null);
});

test('q: avaliação local separa outro PC, licença vencida, sessão vencida e token do futuro', () => {
  const panel = makePanel();
  const fp = lic.fingerprintFromMachineGuid(GUID1);
  const base = {
    licenseId: 1, plan: 'mes',
    licenseExpiresAt: new Date(T0 + 30 * DAY).toISOString(),
    tokenExpiresAt: new Date(T0 + 3 * DAY).toISOString(),
    fingerprintHash: lic.fingerprintHashForToken(fp)
  };
  const ev = (p, nowMs = T0, lastSeenMs = 0) =>
    lic.evaluateToken(p, { fingerprint: fp, nowMs, lastSeenMs }).state;
  assert.strictEqual(ev(base), 'active');
  assert.strictEqual(ev(base, T0 + 4 * DAY), 'expired-token');
  assert.strictEqual(ev({ ...base, licenseExpiresAt: new Date(T0 + DAY).toISOString() }, T0 + 2 * DAY),
    'expired-license'); // licença vence antes do token: vale a licença
  assert.strictEqual(lic.evaluateToken(base,
    { fingerprint: lic.fingerprintFromMachineGuid(GUID2), nowMs: T0 }).state, 'wrong-device');
  assert.strictEqual(ev({ ...base, tokenExpiresAt: new Date(T0 + 30 * DAY).toISOString() }), 'invalid');
  // relógio atrasado: a âncora (lastSeen) manda, não o relógio de parede
  assert.strictEqual(ev(base, T0, T0 + 4 * DAY), 'expired-token');
  assert.strictEqual(panel.nowMs, T0);
});

// ---------- ativação ponta a ponta (painel falso) ----------
test('q: ativar guarda só token criptografado; chave e token não aparecem no disco', async (t) => {
  const panel = makePanel();
  panel.addLicense(KEY1, { plan: 'ano', days: 365 });
  const { manager, file } = makeManager(t, panel);
  const st = await manager.activate('  ' + KEY1.toLowerCase() + ' ');
  assert.strictEqual(st.active, true);
  assert.strictEqual(st.planLabel, 'Ano');
  assert.strictEqual(st.keyPrefix, 'ZYPA-ABCD');
  const onDisk = fs.readFileSync(file, 'utf8');
  assert.ok(!onDisk.includes(KEY1) && !onDisk.includes('ABCDE'), 'chave fora do disco');
  const stored = manager._load();
  assert.ok(stored.token && !onDisk.includes(stored.token), 'token fora do disco em texto puro');
  assert.ok(!onDisk.includes(GUID1), 'GUID fora do disco');
});

test('q: reabrir offline mantém ativo até o token vencer; depois pede internet', async (t) => {
  const panel = makePanel();
  panel.addLicense(KEY1);
  const ctx = makeManager(t, panel);
  await ctx.manager.activate(KEY1);
  panel.offline = true;
  ctx.clock.nowMs = T0 + 2 * DAY; panel.nowMs = T0 + 2 * DAY;
  const reopened = ctx.build();
  const st = await reopened.checkOnBoot();
  assert.strictEqual(st.active, true);
  assert.strictEqual(st.offline, true);
  ctx.clock.nowMs = T0 + 4 * DAY; panel.nowMs = T0 + 4 * DAY;
  const st2 = await ctx.build().checkOnBoot();
  assert.strictEqual(st2.active, false);
  assert.strictEqual(st2.state, 'expired-session');
  assert.match(st2.message, /sem internet|Validar de novo/i);
  await assert.rejects(() => ctx.build().assertActive(), /vencida/);
});

test('q: sessão vencida renova online sem redigitar a chave', async (t) => {
  const panel = makePanel();
  panel.addLicense(KEY1);
  const ctx = makeManager(t, panel);
  await ctx.manager.activate(KEY1);
  ctx.clock.nowMs = T0 + 10 * DAY; panel.nowMs = T0 + 10 * DAY;
  const st = await ctx.build().checkOnBoot();
  assert.strictEqual(st.active, true);
  assert.strictEqual(Date.parse(st.tokenExpiresAt), T0 + 13 * DAY);
});

test('q: erros claros — inválida, outro PC, bloqueada, vencida, sem internet, não configurado', async (t) => {
  const panel = makePanel();
  panel.addLicense(KEY1);
  panel.addLicense('ZYPA-22222-33333-44444-55555', { blocked: true });
  const vencida = panel.addLicense('ZYPA-66666-77777-88888-99999', { days: 7 });
  vencida.expiresAt = new Date(T0 - DAY).toISOString();
  const ctx = makeManager(t, panel);
  await assert.rejects(() => ctx.manager.activate('ZYPA-00000-00000-00000-00000'),
    (e) => e.code === 'LICENSE_INVALID_KEY' && /Chave inválida/.test(e.message));
  await assert.rejects(() => ctx.manager.activate('formato-errado'),
    (e) => e.code === 'LICENSE_INVALID_KEY' && /fora do formato/.test(e.message));
  await assert.rejects(() => ctx.manager.activate('ZYPA-22222-33333-44444-55555'),
    (e) => e.code === 'LICENSE_BLOCKED');
  await assert.rejects(() => ctx.manager.activate('ZYPA-66666-77777-88888-99999'),
    (e) => e.code === 'LICENSE_EXPIRED');
  // primeiro PC ativa; segundo PC com a mesma chave é negado
  await ctx.manager.activate(KEY1);
  const otherPc = makeManager(t, panel, { guid: GUID2 });
  await assert.rejects(() => otherPc.manager.activate(KEY1),
    (e) => e.code === 'LICENSE_OTHER_PC' && /outro PC/.test(e.message));
  // sem internet (DNS não resolve): causa nomeada, não genérica
  panel.offline = true;
  const semNet = makeManager(t, panel, { guid: GUID2 });
  await assert.rejects(() => semNet.manager.activate(KEY1),
    (e) => e.code === 'LICENSE_OFFLINE' && /Não achei o servidor/.test(e.message) &&
      /Diagnóstico: dns · 3 tentativas/.test(e.details || ''));
  // placeholder: nem tenta rede
  const naoConfig = ctx.build({ serverUrl: null });
  await assert.rejects(() => naoConfig.activate(KEY1),
    (e) => e.code === 'LICENSE_NOT_CONFIGURED');
});

test('q: bloqueio online pega na validação, persiste offline e desbloqueio libera', async (t) => {
  const panel = makePanel();
  const rec = panel.addLicense(KEY1);
  const ctx = makeManager(t, panel);
  await ctx.manager.activate(KEY1);
  rec.blocked = true;
  const st = await ctx.manager.validateOnline();
  assert.strictEqual(st.active, false);
  assert.strictEqual(st.code, 'LICENSE_BLOCKED');
  await assert.rejects(() => ctx.manager.assertActive(), /bloqueada/);
  // reabrir offline: a negação gravada continua valendo
  panel.offline = true;
  const st2 = await ctx.build().checkOnBoot();
  assert.strictEqual(st2.active, false);
  assert.strictEqual(st2.code, 'LICENSE_BLOCKED');
  // desbloqueou: validar de novo libera sem redigitar chave
  panel.offline = false;
  rec.blocked = false;
  const st3 = await ctx.build().status({ force: true });
  assert.strictEqual(st3.active, true);
});

test('q: licença que vence no meio da sessão barra a próxima operação', async (t) => {
  const panel = makePanel();
  panel.addLicense(KEY1, { plan: 'semana', days: 7 });
  const ctx = makeManager(t, panel);
  await ctx.manager.activate(KEY1);
  ctx.clock.nowMs = T0 + 6 * DAY; panel.nowMs = T0 + 6 * DAY;
  await ctx.manager.validateOnline(); // token novo até dia 9, licença até dia 7
  ctx.clock.nowMs = T0 + 7 * DAY + 1000; panel.nowMs = ctx.clock.nowMs;
  panel.offline = true;
  await assert.rejects(() => ctx.manager.assertActive(), /vencida/);
});

test('q: relógio congelado/atrasado não estende — tempo monotônico consome a sessão', async (t) => {
  const panel = makePanel();
  panel.addLicense(KEY1);
  const ctx = makeManager(t, panel);
  await ctx.manager.activate(KEY1);
  // parede congela em T0+1d; o app fica aberto 3 dias de tempo real
  ctx.clock.nowMs = T0 + DAY;
  ctx.clock.monoMs = 3 * DAY;
  panel.offline = true;
  const st = await ctx.manager.status({ force: true });
  assert.strictEqual(st.active, false);
  assert.strictEqual(st.state, 'expired-session');
  ctx.manager.touch();
  // reabrir com o relógio ainda atrasado: a âncora gravada não volta
  ctx.clock.monoMs = 0;
  const st2 = await ctx.build().checkOnBoot();
  assert.strictEqual(st2.active, false);
});

test('q: token de outro PC ou assinado por outra chave não é aceito nem guardado', async (t) => {
  const panel = makePanel();
  const rec = panel.addLicense(KEY1);
  const ctx = makeManager(t, panel);
  const realFetch = panel.fetchImpl;
  // servidor comprometido devolve token amarrado a outro PC
  panel.fetchImpl = async (url, opts) => {
    if (url.endsWith('/api/ativar')) {
      return { status: 200, data: panel.issue(rec, lic.fingerprintHashForToken('outro-pc')) };
    }
    return realFetch(url, opts);
  };
  const m1 = ctx.build({ fetchImpl: panel.fetchImpl });
  await assert.rejects(() => m1.activate(KEY1), (e) => e.code === 'LICENSE_SERVER');
  assert.strictEqual(fs.existsSync(ctx.file), false);
  // chave pública trocada: token não verifica com a chave buscada
  panel.fetchImpl = async (url, opts) => {
    const res = await realFetch(url, opts);
    if (url.endsWith('/api/chave-publica')) {
      const k = crypto.generateKeyPairSync('ed25519');
      res.data = { ...res.data, chavePublica: k.publicKey.export({ type: 'spki', format: 'pem' }).toString() };
    }
    return res;
  };
  const m2 = ctx.build({ fetchImpl: panel.fetchImpl });
  await assert.rejects(() => m2.activate(KEY1), (e) => e.code === 'LICENSE_SERVER');
  assert.strictEqual(fs.existsSync(ctx.file), false);
});

test('q: rotação da chave pública do painel é absorvida; pin no código recusa troca', async (t) => {
  const panel = makePanel();
  panel.addLicense(KEY1);
  const ctx = makeManager(t, panel);
  await ctx.manager.activate(KEY1);
  panel.rotateKeys(); // painel trocou o par: token antigo não verifica mais lá
  // validar com token velho falha no painel (sessão inválida) -> negação;
  // ativar de novo do mesmo PC busca a chave nova e volta a funcionar
  const st = await ctx.manager.validateOnline();
  assert.strictEqual(st.active, false);
  const st2 = await ctx.manager.activate(KEY1);
  assert.strictEqual(st2.active, true);
  // com pin, chave diferente da fixada nunca é aceita
  const ctx2 = makeManager(t, panel, { pinnedPublicKeyPem: panel.publicKeyPem });
  await ctx2.manager.activate(KEY1);
  panel.rotateKeys();
  await assert.rejects(() => ctx2.manager.activate(KEY1), (e) => e.code === 'LICENSE_SERVER');
});

test('q: sem ativação, assertActive barra com instrução; status não vaza token', async (t) => {
  const panel = makePanel();
  panel.addLicense(KEY1);
  const ctx = makeManager(t, panel);
  await assert.rejects(() => ctx.manager.assertActive(),
    (e) => e.code === 'LICENSE_REQUIRED' || /Ative o ZYPA/.test(e.message));
  await ctx.manager.activate(KEY1);
  const st = await ctx.manager.status();
  assert.strictEqual(st.active, true);
  assert.ok(!JSON.stringify(st).includes(ctx.manager._load().token));
  assert.ok(!JSON.stringify(st).includes(KEY1));
});

test('q: blob corrompido ou de outro usuário vira "sem ativação", sem quebrar', async (t) => {
  const panel = makePanel();
  panel.addLicense(KEY1);
  const ctx = makeManager(t, panel);
  await ctx.manager.activate(KEY1);
  fs.writeFileSync(ctx.file, '{"v":1,"blob":"lixo"}');
  const st = await ctx.build().checkOnBoot();
  assert.strictEqual(st.state, 'needs-activation');
  const st2 = await ctx.build().activate(KEY1); // sobrescreve e volta
  assert.strictEqual(st2.active, true);
});

// ---------- HTTP de verdade contra o painel falso ----------
test('q: integração HTTP local — ativar, validar, bloquear', async (t) => {
  const panel = makePanel();
  const rec = panel.addLicense(KEY1, { plan: 'vitalicio', days: null });
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : {};
      const out = panel.handle(req.url, body);
      res.writeHead(out.status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(out.data));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port;
  // mesmo contrato de fetchImpl que main.js injeta
  const fetchImpl = async (url, { method, body } = {}) => {
    const res = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined
    });
    return { status: res.status, data: await res.json().catch(() => null) };
  };
  const ctx = makeManager(t, panel);
  const manager = ctx.build({ serverUrl: base, fetchImpl });
  const st = await manager.activate(KEY1);
  assert.strictEqual(st.active, true);
  assert.strictEqual(st.planLabel, 'Vitalício');
  assert.strictEqual(st.licenseExpiresAt, null);
  rec.blocked = true;
  const st2 = await manager.validateOnline();
  assert.strictEqual(st2.code, 'LICENSE_BLOCKED');
});

// ---------- log e estático ----------
test('q: log nunca guarda chave de licença nem token', () => {
  const panel = makePanel();
  const rec = panel.addLicense(KEY1);
  const { token } = panel.issue(rec, 'x');
  const line = scrub('ativar ' + KEY1 + ' token=' + token + ' solto ' + token);
  assert.ok(!line.includes(KEY1) && !line.includes('ABCDE'));
  assert.ok(!line.includes(token) && !line.includes(token.split('.')[0]));
});

test('q: tela de ativação existe, IPC exposto e operações de valor têm trava no main', () => {
  const root = path.join(__dirname, '..');
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
  const html = read('src/index.html');
  for (const id of ['licenseGate', 'licenseKey', 'btnLicenseActivate', 'btnLicensePaste',
    'licenseMsg', 'btnLicenseRetry', 'licenseFootLabel']) {
    assert.ok(html.includes('id="' + id + '"'), 'index.html tem #' + id);
  }
  const preload = read('preload.js');
  for (const fn of ['getLicenseStatus', 'activateLicense', 'validateLicense', 'onLicenseChanged']) {
    assert.ok(preload.includes(fn), 'preload expõe ' + fn);
  }
  const main = read('main.js');
  assert.ok(main.includes("handle('license-activate'"));
  assert.ok(main.includes("handle('license-status'"));
  assert.ok((main.match(/assertLicensed\(\)/g) || []).length >= 3,
    'analisar/baixar/lote conferem a licença no processo principal');
  assert.ok(main.includes('safeStorage'), 'token guardado via safeStorage');
  assert.ok(!read('lib/license.js').includes('PRIVATE KEY'), 'nenhum segredo no módulo');
  assert.strictEqual(config.LICENSE_SERVER_URL,
    'https://zypa.lovable.app', 'URL real do painel');
  assert.ok(config.LICENSE_PUBLIC_KEY_PEM.includes('BEGIN PUBLIC KEY'),
    'pin da chave pública do painel');
  assert.ok(html.includes('@wanderley.hq'), 'compra pelo WhatsApp/DM na tela de ativação');
});

test('q: ativação preto/branco puro tem contraste AA nos dois temas', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'src', 'styles.css'), 'utf8');
  assert.ok(!css.includes('license-navy'), 'sem azul na ativação');
  const token = (name) => {
    const m = css.match(new RegExp('--' + name + ':(#[0-9a-fA-F]{6})'));
    assert.ok(m, 'token --' + name + ' existe');
    return m[1];
  };
  const lum = (hex) => {
    const lin = [1, 3, 5].map((i) => {
      const c = parseInt(hex.slice(i, i + 2), 16) / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
  };
  const ratio = (a, b) => {
    const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
    return (x + 0.05) / (y + 0.05);
  };
  // botão/logo da ativação = caixa invertida (--txt sobre --bg), 21:1
  assert.ok(ratio(token('txt'), token('bg')) >= 4.5,
    'invertido da ativação: ' + ratio(token('txt'), token('bg')).toFixed(2) + ':1');
  assert.match(css, /\.license-logo\{\s*background:var\(--txt\); color:var\(--bg\)/);
  assert.match(css, /\.btn\.license-primary\{\s*background:var\(--txt\); color:var\(--bg\)/);
});

// ---------- blindagem 2026-12-13: regressões ----------
test('q: id de reserva é aleatório, estável e não colide entre PCs', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zypa-dev-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const f1 = path.join(dir, 'a', 'device-id.json');
  const f2 = path.join(dir, 'b', 'device-id.json');
  const id1 = lic.loadOrCreateFallbackDeviceId(f1);
  assert.match(id1, /^[0-9a-f]{64}$/);
  assert.equal(lic.loadOrCreateFallbackDeviceId(f1), id1, 'mesmo PC, mesmo id');
  assert.notEqual(lic.loadOrCreateFallbackDeviceId(f2), id1, 'outro PC, outro id');
  // Link plantado não é lido nem seguido.
  const link = path.join(dir, 'link.json');
  try { fs.symlinkSync(f1, link); } catch { return; }
  assert.equal(lic.loadOrCreateFallbackDeviceId(link), null);
});

test('q: chave certa depois de candidata inválida na mensagem é encontrada', () => {
  const texto = 'minha chave velha era ZYPA-UUUUU-UUUUU-UUUUU-UUUUU, a nova é ' + KEY1;
  assert.equal(lic.extractLicenseKey(texto), KEY1);
});

test('q: resposta estranha do servidor não grava negação nem derruba o offline', async (t) => {
  const panel = makePanel();
  panel.addLicense(KEY1);
  const { manager, build } = makeManager(t, panel);
  await manager.activate(KEY1);
  // Proxy/WAF devolvendo 403 genérico: não é bloqueio de verdade.
  const estranho = build({
    fetchImpl: async () => ({ status: 403, data: { ok: false, error: 'Forbidden' } })
  });
  const st = await estranho.validateOnline();
  assert.equal(st.active, true, 'token local continua valendo');
  const depois = await build().status();
  assert.equal(depois.active, true, 'nenhuma negação ficou gravada');
});

test('q: ativar durante validação roda na fila com a própria chave', async (t) => {
  const panel = makePanel();
  panel.addLicense(KEY1);
  const KEY2 = 'ZYPA-12345-6789A-BCDEF-GHJKM';
  panel.addLicense(KEY2, { plan: 'ano', days: 365 });
  const { manager } = makeManager(t, panel);
  await manager.activate(KEY1);
  const [val, act] = await Promise.all([
    manager.validateOnline(),
    manager.activate(KEY2)
  ]);
  assert.equal(val.active, true);
  assert.equal(act.active, true);
  assert.equal(act.plan, 'ano', 'ativação não foi coalescida com a validação');
});

// ---------- falha de rede: causa real + retry (bug "sem internet" falso) ----------
test('q: classifyNetworkError separa timeout, DNS, offline, TLS e conexão caída', () => {
  const c = lic.classifyNetworkError;
  assert.equal(c(Object.assign(new Error('timeout'), { code: 'ZYPA_TIMEOUT' })).kind, 'timeout');
  assert.equal(c(new Error('net::ERR_CONNECTION_TIMED_OUT')).kind, 'timeout');
  assert.equal(c(new Error('net::ERR_NAME_NOT_RESOLVED')).kind, 'dns');
  assert.equal(c(new Error('ENOTFOUND')).kind, 'dns');
  assert.equal(c(new Error('net::ERR_INTERNET_DISCONNECTED')).kind, 'offline');
  assert.equal(c(new Error('net::ERR_CERT_DATE_INVALID')).kind, 'tls');
  assert.equal(c(new Error('net::ERR_CONNECTION_RESET')).kind, 'conexao');
  assert.equal(c(Object.assign(new Error('x'), { code: 'ZYPA_RESPONSE_TOO_LARGE' })).kind,
    'resposta-invalida');
  // timeout nunca se chama "sem internet"
  assert.ok(!/Sem internet/.test(c(new Error('net::ERR_TIMED_OUT')).message));
  assert.equal(c(new Error('net::ERR_CERT_AUTHORITY_INVALID')).retryable, false);
});

test('q: ativar tenta de novo em timeout e ativa quando o painel acorda', async (t) => {
  const panel = makePanel();
  panel.addLicense(KEY1);
  let calls = 0;
  const { build } = makeManager(t, panel);
  const manager = build({
    fetchImpl: async (url, opts) => {
      if (url.includes('/api/ativar') && ++calls <= 2) {
        const e = new Error('timeout'); e.code = 'ZYPA_TIMEOUT'; throw e;
      }
      return panel.fetchImpl(url, opts);
    }
  });
  const st = await manager.activate(KEY1);
  assert.equal(st.active, true);
  assert.equal(calls, 3, 'duas falhas + sucesso na terceira');
});

test('q: timeout persistente vira erro de servidor lento, com diagnóstico sem chave', async (t) => {
  const panel = makePanel();
  panel.addLicense(KEY1);
  const { build } = makeManager(t, panel);
  const manager = build({
    fetchImpl: async () => {
      const e = new Error('net::ERR_CONNECTION_TIMED_OUT'); throw e;
    }
  });
  await assert.rejects(() => manager.activate(KEY1), (e) =>
    e.code === 'LICENSE_NETWORK' &&
    /demorou demais/.test(e.message) &&
    !/Sem internet/.test(e.message) &&
    /Diagnóstico: timeout · 3 tentativas · painel\.teste/.test(e.details || '') &&
    !(e.details || '').includes('ABCDE'));
});

test('q: 503 passageiro repete; recusa 403 não repete', async (t) => {
  const panel = makePanel();
  panel.addLicense(KEY1);
  let calls503 = 0;
  const ctx = makeManager(t, panel);
  const acorda = ctx.build({
    fetchImpl: async (url, opts) => {
      if (url.includes('/api/ativar') && ++calls503 === 1) {
        return { status: 503, data: null };
      }
      return panel.fetchImpl(url, opts);
    }
  });
  assert.equal((await acorda.activate(KEY1)).active, true);
  assert.equal(calls503, 2);

  let calls403 = 0;
  const recusa = ctx.build({
    fetchImpl: async (url, opts) => {
      if (url.includes('/api/ativar')) calls403++;
      return panel.fetchImpl(url, opts);
    }
  });
  await assert.rejects(() => recusa.activate('ZYPA-00000-00000-00000-00000'),
    (e) => e.code === 'LICENSE_INVALID_KEY');
  assert.equal(calls403, 1, 'chave inválida não gasta tentativa');
});

test('q: renovar com chave nova depois de vencida volta a ativar', async (t) => {
  const panel = makePanel();
  const rec = panel.addLicense(KEY1, { days: 7 });
  const ctx = makeManager(t, panel);
  await ctx.manager.activate(KEY1);
  rec.expiresAt = new Date(T0 - DAY).toISOString();
  ctx.clock.nowMs = T0 + 8 * DAY; panel.nowMs = T0 + 8 * DAY;
  const vencida = await ctx.build().checkOnBoot();
  assert.equal(vencida.active, false);
  assert.equal(vencida.code, 'LICENSE_EXPIRED');
  const KEY2 = 'ZYPA-12345-6789A-BCDEF-GHJKM';
  panel.addLicense(KEY2, { plan: 'vitalicio', days: null });
  const renovada = await ctx.build().activate(KEY2);
  assert.equal(renovada.active, true);
  assert.equal(renovada.plan, 'vitalicio');
});
