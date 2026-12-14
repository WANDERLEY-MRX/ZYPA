'use strict';
// Rede da licença em duas pilhas + classificação completa + Colar da
// licença com reserva e diagnóstico (falha real no Windows, 1.8.6).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { createLicenseFetch, errorCodeOf } = require('../lib/license-net');
const lic = require('../lib/license');

const ROOT = path.join(__dirname, '..');

function fakeElectronNet(behavior) {
  // behavior: 'ok' | Error | 'timeout-never'
  return (opts) => {
    const handlers = {};
    const req = {
      setHeader() {},
      write() {},
      abort() { if (handlers.abort) handlers.abort(); },
      on(ev, fn) { handlers[ev] = fn; },
      end() {
        if (behavior === 'ok') {
          const resHandlers = {};
          const res = { statusCode: 200, on(ev, fn) { resHandlers[ev] = fn; } };
          handlers.response(res);
          resHandlers.data(Buffer.from(JSON.stringify({ ok: true })));
          resHandlers.end();
        } else if (behavior instanceof Error) {
          handlers.error(behavior);
        }
        // 'timeout-never': nunca responde; o timer do fetch aborta.
      }
    };
    return req;
  };
}

function fakeHttps(behavior) {
  return (opts, cb) => {
    const handlers = {};
    const req = {
      on(ev, fn) { handlers[ev] = fn; },
      write() {},
      destroy() {},
      end() {
        if (behavior === 'ok') {
          const resHandlers = {};
          const res = { statusCode: 200, on(ev, fn) { resHandlers[ev] = fn; } };
          cb(res);
          resHandlers.data(Buffer.from(JSON.stringify({ ok: true, via: 'node' })));
          resHandlers.end();
        } else if (behavior instanceof Error) {
          handlers.error(behavior);
        }
      }
    };
    return req;
  };
}

test('u: pilha Electron ok não usa a reserva', async () => {
  let nodeCalled = false;
  const fetchImpl = createLicenseFetch({
    netRequest: fakeElectronNet('ok'),
    httpsRequest: (...a) => { nodeCalled = true; return fakeHttps('ok')(...a); },
    userAgent: 'ZYPA/teste'
  });
  const res = await fetchImpl('https://painel.teste/api/ativar', { method: 'POST', body: {}, timeoutMs: 1000 });
  assert.strictEqual(res.status, 200);
  assert.strictEqual(nodeCalled, false);
});

test('u: Electron barrado (ERR_FAILED) cai pra pilha Node e ativa', async () => {
  const fetchImpl = createLicenseFetch({
    netRequest: fakeElectronNet(new Error('net::ERR_FAILED')),
    httpsRequest: fakeHttps('ok'),
    userAgent: 'ZYPA/teste'
  });
  const res = await fetchImpl('https://painel.teste/api/ativar', { method: 'POST', body: {}, timeoutMs: 1000 });
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.data.via, 'node');
});

test('u: duas pilhas falhando guardam os dois códigos, sem segredo', async () => {
  const fetchImpl = createLicenseFetch({
    netRequest: fakeElectronNet(new Error('net::ERR_PROXY_CONNECTION_FAILED')),
    httpsRequest: fakeHttps(Object.assign(new Error('getaddrinfo ENOTFOUND painel.teste'), { code: 'ENOTFOUND' })),
    userAgent: 'ZYPA/teste'
  });
  await assert.rejects(
    fetchImpl('https://painel.teste/api/ativar', { method: 'POST', body: { chave: 'ZYPA-XXXXX' }, timeoutMs: 1000 }),
    (e) => e.primaryCode === 'ERR_PROXY_CONNECTION_FAILED' &&
      e.fallbackCode === 'ENOTFOUND' && !/ZYPA-XXXXX/.test(e.message)
  );
});

test('u: timeout não troca de pilha (servidor lento é lento nas duas)', async () => {
  let nodeCalled = false;
  const fetchImpl = createLicenseFetch({
    netRequest: fakeElectronNet('timeout-never'),
    httpsRequest: (...a) => { nodeCalled = true; return fakeHttps('ok')(...a); },
    userAgent: 'ZYPA/teste'
  });
  await assert.rejects(
    fetchImpl('https://painel.teste/api/ativar', { method: 'POST', body: {}, timeoutMs: 30 }),
    (e) => e.code === 'ZYPA_TIMEOUT'
  );
  assert.strictEqual(nodeCalled, false);
});

test('u: reserva Node recusa http puro', async () => {
  const fetchImpl = createLicenseFetch({ httpsRequest: fakeHttps('ok'), userAgent: 'ZYPA/teste' });
  await assert.rejects(
    fetchImpl('http://painel.teste/api/ativar', { method: 'POST', body: {}, timeoutMs: 1000 }),
    (e) => e.code === 'ZYPA_BAD_URL'
  );
});

test('u: classificação cobre os erros reais do Chromium', () => {
  const c = lic.classifyNetworkError;
  assert.strictEqual(c(new Error('net::ERR_FAILED')).kind, 'bloqueado');
  assert.strictEqual(c(new Error('net::ERR_ACCESS_DENIED')).kind, 'bloqueado');
  assert.strictEqual(c(new Error('net::ERR_PROXY_CONNECTION_FAILED')).kind, 'proxy');
  assert.strictEqual(c(new Error('net::ERR_TUNNEL_CONNECTION_FAILED')).kind, 'proxy');
  assert.strictEqual(c(new Error('net::ERR_ADDRESS_UNREACHABLE')).kind, 'conexao');
  assert.strictEqual(c(new Error('net::ERR_CONNECTION_FAILED')).kind, 'conexao');
  assert.strictEqual(c(new Error('net::ERR_CERT_AUTHORITY_INVALID')).kind, 'tls');
  assert.match(c(new Error('net::ERR_FAILED')).message, /antivírus ou firewall/);
  assert.strictEqual(errorCodeOf(new Error('net::ERR_FAILED')), 'ERR_FAILED');
});

test('u: main usa a rede de duas pilhas; Colar da licença tem reserva e diagnóstico', () => {
  const main = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
  assert.match(main, /createLicenseFetch/);
  assert.match(main, /netRequest: \(o\) => net\.request\(o\)/);
  const renderer = fs.readFileSync(path.join(ROOT, 'src', 'renderer.js'), 'utf8');
  const pasteBlock = renderer.slice(renderer.indexOf("$('btnLicensePaste')"));
  assert.match(pasteBlock.slice(0, 2600), /navigator\.clipboard\.readText/);
  assert.match(pasteBlock.slice(0, 2600), /Diagnóstico colar/);
  assert.match(renderer, /getData\('text\/html'\)/);
});
