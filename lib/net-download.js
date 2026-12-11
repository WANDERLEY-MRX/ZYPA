'use strict';

const { net } = require('electron');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { AppError } = require('./errors');
const { assertAllowedDownloadUrl, DOWNLOAD_HOSTS } = require('./urls');

const DEFAULT_UA = 'ZYPA/1.7 (+https://github.com/WANDERLEY-MRX/ZYPA)';

function humanDiskError(e) {
  const code = e && e.code;
  if (code === 'ENOSPC') return new AppError('DISK_SPACE', 'Disco cheio: libere espaço ou escolha outra pasta e tente novamente.');
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') {
    return new AppError('DISK_PERMISSION', 'Sem permissão para gravar na pasta de destino. Escolha outra pasta e tente novamente.');
  }
  return humanNetworkError(e);
}
function humanNetworkError(e) {
  const s = String((e && e.message) || e || '').toLowerCase();
  if (/timeout|timed out/.test(s)) return new AppError('NETWORK_TIMEOUT', 'A conexão demorou demais. Tente novamente.');
  if (/enotfound|econnrefused|econnreset|network|internet|offline/.test(s)) {
    return new AppError('NETWORK', 'Sem conexão com a internet. Verifique sua rede e tente novamente.');
  }
  return new AppError('NETWORK', 'Falha de rede. Tente novamente.');
}

function makeRequest(url, { timeoutMs = 30000, maxRedirects = 5, headers = {}, onRedirect } = {}) {
  assertAllowedDownloadUrl(url, DOWNLOAD_HOSTS);
  return new Promise((resolve, reject) => {
    let settled = false;
    let redirects = 0;
    let timer = null;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      try { req.abort(); } catch {}
      reject(err);
    };
    let req;
    try {
      req = net.request({
        method: 'GET',
        url,
        redirect: 'manual',
        headers: {
          'User-Agent': DEFAULT_UA,
          'Accept': '*/*',
          ...headers
        }
      });
    } catch (e) {
      return reject(humanNetworkError(e));
    }

    req.on('redirect', (_status, _method, redirectUrl) => {
      redirects++;
      if (redirects > maxRedirects) {
        return fail(new AppError('TOO_MANY_REDIRECTS', 'O servidor redirecionou demais. Tente novamente.'));
      }
      try {
        assertAllowedDownloadUrl(redirectUrl, DOWNLOAD_HOSTS);
      } catch (e) {
        return fail(e);
      }
      if (onRedirect) { try { onRedirect(redirectUrl); } catch {} }
      try { req.followRedirect(); } catch (e) { fail(humanNetworkError(e)); }
    });

    req.on('response', (res) => {
      if (timer) clearTimeout(timer);
      if (settled) { try { res.resume(); } catch {} return; }
      settled = true;
      resolve(res);
    });

    req.on('error', (e) => fail(humanNetworkError(e)));
    req.on('abort', () => fail(new AppError('NETWORK_ABORTED', 'Download cancelado.')));

    timer = setTimeout(() => fail(new AppError('NETWORK_TIMEOUT', 'A conexão demorou demais. Tente novamente.')), timeoutMs);
    try { req.end(); } catch (e) { fail(humanNetworkError(e)); }
  });
}

/** Lê uma resposta pequena (JSON/texto) com limite de bytes. */
async function fetchBuffer(url, opts = {}) {
  const { buffer } = await fetchBufferWithFinalUrl(url, opts);
  return buffer;
}

/**
 * Como fetchBuffer, mas devolve também a URL final após redirects já
 * validados pela allowlist. Usado para saber a versão do yt-dlp pelo
 * destino de releases/latest/download/... ANTES de baixar/executar (sc-02).
 */
async function fetchBufferWithFinalUrl(url, { timeoutMs = 20000, maxBytes = 512 * 1024, headers } = {}) {
  let finalUrl = url;
  const res = await makeRequest(url, {
    timeoutMs,
    headers,
    onRedirect: (u) => { finalUrl = u; }
  });
  if (res.statusCode !== 200) {
    try { res.resume(); } catch {}
    throw new AppError('HTTP_' + res.statusCode, 'O servidor respondeu com erro (' + res.statusCode + ').');
  }
  const len = parseInt(res.headers['content-length'] || '0', 10);
  if (len && len > maxBytes) {
    try { res.resume(); } catch {}
    throw new AppError('RESPONSE_TOO_LARGE', 'Resposta grande demais.');
  }
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      fn(value);
    };
    const deadline = setTimeout(() => {
      try { res.destroy(); } catch {}
      finish(reject, new AppError('NETWORK_TIMEOUT', 'A conexão demorou demais. Tente novamente.'));
    }, Math.max(1000, timeoutMs));
    res.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        try { res.destroy(); } catch {}
        finish(reject, new AppError('RESPONSE_TOO_LARGE', 'Resposta grande demais.'));
        return;
      }
      chunks.push(chunk);
    });
    res.on('end', () => finish(resolve, { buffer: Buffer.concat(chunks), finalUrl }));
    res.on('error', (e) => finish(reject, humanNetworkError(e)));
    res.on('aborted', () => finish(reject, new AppError('NETWORK_ABORTED', 'Conexão interrompida.')));
  });
}

async function fetchText(url, opts) {
  const buf = await fetchBuffer(url, opts);
  return buf.toString('utf8');
}

async function fetchTextWithFinalUrl(url, opts) {
  const { buffer, finalUrl } = await fetchBufferWithFinalUrl(url, opts);
  return { text: buffer.toString('utf8'), finalUrl };
}

async function fetchJson(url, opts) {
  const text = await fetchText(url, opts);
  try {
    return JSON.parse(text);
  } catch {
    throw new AppError('INVALID_JSON', 'O servidor devolveu uma resposta inválida.');
  }
}

/**
 * Baixa para um arquivo temporário, calcula SHA-256 e só então renomeia.
 * @returns {Promise<{path:string, bytes:number, sha256:string}>}
 */
// Um download por destino de cada vez (sc-13): duas chamadas para o mesmo
// arquivo disputariam o .part e o rename final.
const downloadsInFlight = new Set();

async function downloadToFile(url, dest, opts = {}) {
  const key = path.resolve(String(dest || ''));
  if (downloadsInFlight.has(key)) {
    throw new AppError('DOWNLOAD_BUSY', 'Já existe um download para este arquivo em andamento.');
  }
  downloadsInFlight.add(key);
  try {
    let lastErr = null;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        return await downloadToFileInner(url, dest, opts);
      } catch (e) {
        lastErr = e;
        const code = (e && e.code) || '';
        const transient = /^(NETWORK|NETWORK_TIMEOUT|NETWORK_ABORTED|INCOMPLETE_DOWNLOAD)$/.test(code);
        if (!transient || attempt === 3) throw e;
        await new Promise((r) => setTimeout(r, attempt * 2000));
      }
    }
    throw lastErr;
  } finally {
    downloadsInFlight.delete(key);
  }
}

async function downloadToFileInner(url, dest, { onProgress, timeoutMs = 15 * 60 * 1000, maxBytes = 600 * 1024 * 1024, headers } = {}) {
  const res = await makeRequest(url, { timeoutMs, headers });
  if (res.statusCode !== 200) {
    try { res.resume(); } catch {}
    throw new AppError('HTTP_' + res.statusCode, 'O servidor respondeu com erro (' + res.statusCode + ').');
  }
  const total = parseInt(res.headers['content-length'] || '0', 10);
  if (total && total > maxBytes) {
    try { res.resume(); } catch {}
    throw new AppError('FILE_TOO_LARGE', 'O arquivo é grande demais.');
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const tmp = dest + '.part-' + process.pid + '-' + crypto.randomBytes(6).toString('hex');
  const out = fs.createWriteStream(tmp, { flags: 'wx', mode: 0o600 });
  const hash = crypto.createHash('sha256');
  let done = 0;
  let failed = false;
  let lastProgressAt = 0;
  let idleTimer = null;

  // 🔒 Deadline total do corpo (não só headers/idle): slow-drip não segura
  // install/update para sempre.
  let failRef = null;
  const deadlineTimer = setTimeout(() => {
    if (failRef) failRef(new AppError('NETWORK_TIMEOUT', 'O download demorou demais e foi interrompido.'));
  }, Math.max(1000, timeoutMs));
  const cleanup = () => {
    clearTimeout(deadlineTimer);
    if (idleTimer) clearTimeout(idleTimer);
    try { out.destroy(); } catch {}
    try { fs.rmSync(tmp, { force: true }); } catch {}
  };

  return new Promise((resolve, reject) => {
    const fail = (err) => {
      if (failed) return;
      failed = true;
      cleanup();
      try { res.destroy(); } catch {}
      reject(err);
    };
    failRef = fail;

    // Se o corpo parar de chegar, não deixa o download pendurado para sempre.
    const armIdle = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        fail(new AppError('NETWORK_TIMEOUT', 'O download parou de responder. Tente novamente.'));
      }, 120000);
    };
    armIdle();

    res.on('data', (chunk) => {
      armIdle();
      done += chunk.length;
      if (done > maxBytes) {
        fail(new AppError('FILE_TOO_LARGE', 'O arquivo é grande demais.'));
        return;
      }
      hash.update(chunk);
      const now = Date.now();
      if (onProgress && (now - lastProgressAt > 250 || (total && done === total))) {
        lastProgressAt = now;
        try { onProgress(done, total); } catch {}
      }
    });
    res.on('error', (e) => fail(humanNetworkError(e)));
    res.on('aborted', () => fail(new AppError('NETWORK_ABORTED', 'Download interrompido.')));
    out.on('error', (e) => fail(humanDiskError(e)));
    out.on('finish', () => {
      if (failed) return;
      if (total && done !== total) {
        return fail(new AppError('INCOMPLETE_DOWNLOAD', 'O download ficou incompleto. Tente novamente.'));
      }
      if (idleTimer) clearTimeout(idleTimer);
      clearTimeout(deadlineTimer);
      const digest = hash.digest('hex');
      try {
        fs.renameSync(tmp, dest);
      } catch (e) {
        return fail(humanDiskError(e));
      }
      resolve({ path: dest, bytes: done, sha256: digest });
    });
    res.pipe(out);
  });
}

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    const s = fs.createReadStream(file);
    s.on('error', reject);
    s.on('data', (d) => h.update(d));
    s.on('end', () => resolve(h.digest('hex')));
  });
}

module.exports = {
  DEFAULT_UA,
  makeRequest,
  fetchBuffer,
  fetchBufferWithFinalUrl,
  fetchText,
  fetchTextWithFinalUrl,
  fetchJson,
  downloadToFile,
  sha256File
};
