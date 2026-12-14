'use strict';

// Rede da licença com DUAS pilhas, porque uma só já falhou no PC real:
// 1) net.request do Electron (Chromium): respeita proxy, certificado e
//    política do sistema — é a pilha do navegador.
// 2) https do Node: ignora proxy do sistema; salva quando o proxy/
//    antivírus quebra a pilha do Chromium (ERR_FAILED/ERR_ACCESS_DENIED)
//    mas a conexão direta funciona.
// As duas verificam TLS de verdade e não seguem redirect: a URL do
// painel é final, 3xx volta como resposta e quem chama decide.
// O pin da chave pública do token continua valendo por cima disso.

const https = require('https');

const MAX_RESPONSE_BYTES = 64 * 1024;

function codedError(code, message) {
  const e = new Error(message || code);
  e.code = code;
  return e;
}

function parseJsonBody(chunks) {
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return null; }
}

// Pilha 1: Electron net.request (injetável p/ teste).
function electronFetch(netRequest, userAgent) {
  return function fetchViaElectron(url, { method = 'GET', body = null, timeoutMs = 10000 } = {}) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const done = (fn, v) => { if (!settled) { settled = true; clearTimeout(timer); fn(v); } };
      let req;
      try {
        req = netRequest({ method, url, redirect: 'manual' });
      } catch (e) {
        return reject(e);
      }
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        try { req.abort(); } catch {}
        done(reject, codedError('ZYPA_TIMEOUT', 'timeout'));
      }, timeoutMs);
      req.setHeader('Accept', 'application/json');
      if (userAgent) req.setHeader('User-Agent', userAgent);
      let payload = null;
      if (body != null) {
        payload = JSON.stringify(body);
        req.setHeader('Content-Type', 'application/json');
        req.setHeader('Content-Length', Buffer.byteLength(payload));
      }
      req.on('response', (res) => {
        const chunks = [];
        let size = 0;
        res.on('data', (chunk) => {
          size += chunk.length;
          if (size > MAX_RESPONSE_BYTES) {
            try { req.abort(); } catch {}
            done(reject, codedError('ZYPA_RESPONSE_TOO_LARGE', 'resposta grande demais'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => done(resolve, { status: res.statusCode || 0, data: parseJsonBody(chunks) }));
        res.on('error', (e) => done(reject, e));
      });
      req.on('error', (e) => done(reject, e));
      req.on('abort', () => {
        if (!timedOut) done(reject, codedError('ZYPA_ABORTED', 'abortado'));
      });
      if (payload != null) req.write(payload);
      req.end();
    });
  };
}

// Pilha 2: https do Node (só https, TLS verificado, sem redirect).
function nodeFetch(userAgent, httpsRequest) {
  const request = httpsRequest || https.request;
  return function fetchViaNode(url, { method = 'GET', body = null, timeoutMs = 10000 } = {}) {
    return new Promise((resolve, reject) => {
      let target;
      try {
        target = new URL(url);
      } catch {
        return reject(codedError('ZYPA_BAD_URL', 'url inválida'));
      }
      if (target.protocol !== 'https:') {
        return reject(codedError('ZYPA_BAD_URL', 'só https'));
      }
      const payload = body != null ? JSON.stringify(body) : null;
      const headers = { Accept: 'application/json' };
      if (userAgent) headers['User-Agent'] = userAgent;
      if (payload != null) {
        headers['Content-Type'] = 'application/json';
        headers['Content-Length'] = Buffer.byteLength(payload);
      }
      let settled = false;
      const done = (fn, v) => { if (!settled) { settled = true; fn(v); } };
      let req;
      try {
        req = request({
          method,
          hostname: target.hostname,
          port: target.port || 443,
          path: target.pathname + target.search,
          headers,
          timeout: timeoutMs
        }, (res) => {
          const chunks = [];
          let size = 0;
          res.on('data', (chunk) => {
            size += chunk.length;
            if (size > MAX_RESPONSE_BYTES) {
              try { req.destroy(); } catch {}
              done(reject, codedError('ZYPA_RESPONSE_TOO_LARGE', 'resposta grande demais'));
              return;
            }
            chunks.push(chunk);
          });
          res.on('end', () => done(resolve, { status: res.statusCode || 0, data: parseJsonBody(chunks) }));
          res.on('error', (e) => done(reject, e));
        });
      } catch (e) {
        return reject(e);
      }
      req.on('timeout', () => {
        try { req.destroy(); } catch {}
        done(reject, codedError('ZYPA_TIMEOUT', 'timeout'));
      });
      req.on('error', (e) => done(reject, e));
      if (payload != null) req.write(payload);
      req.end();
    });
  };
}

function errorCodeOf(err) {
  const raw = String((err && (err.code || err.message)) || '');
  const m = raw.toUpperCase().match(/(?:NET::)?(ERR_[A-Z0-9_]+|ZYPA_[A-Z0-9_]+|E[A-Z]{3,})/);
  return m ? m[1] : '';
}

/**
 * fetchImpl da licença: tenta a pilha do Electron; se ela falhar na hora
 * (proxy/antivírus/firewall), tenta a pilha do Node antes de desistir.
 * Timeout NÃO troca de pilha: servidor lento é lento nas duas, e o
 * retry de quem chama já cobre. O erro final carrega os dois códigos
 * (sem chave/token) pra classificação e diagnóstico honestos.
 */
function createLicenseFetch({ netRequest, httpsRequest, userAgent } = {}) {
  const viaElectron = netRequest ? electronFetch(netRequest, userAgent) : null;
  const viaNode = nodeFetch(userAgent, httpsRequest);
  return async function licenseFetch(url, opts = {}) {
    if (!viaElectron) return viaNode(url, opts);
    try {
      return await viaElectron(url, opts);
    } catch (primaryErr) {
      const code = errorCodeOf(primaryErr);
      if (code === 'ZYPA_TIMEOUT' || code === 'ZYPA_RESPONSE_TOO_LARGE') throw primaryErr;
      try {
        return await viaNode(url, opts);
      } catch (fallbackErr) {
        const err = codedError(
          errorCodeOf(fallbackErr) || code || 'ZYPA_NETWORK',
          'electron:' + (code || 'erro') + ' node:' + (errorCodeOf(fallbackErr) || 'erro')
        );
        err.primaryCode = code;
        err.fallbackCode = errorCodeOf(fallbackErr);
        throw err;
      }
    }
  };
}

module.exports = { createLicenseFetch, electronFetch, nodeFetch, errorCodeOf, MAX_RESPONSE_BYTES };
