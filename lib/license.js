'use strict';

// Ativação por licença (contrato do painel ZYPA Licenças):
//   POST /api/ativar        { chave, fingerprint, deviceLabel } -> token Ed25519 (3 dias)
//   POST /api/validar       { token, fingerprint }              -> token novo
//   GET  /api/chave-publica                                     -> chave pública Ed25519
// Planos semana/mês/ano/vitalício; a mesma chave vale para 1 PC +
// 1 celular (o servidor amarra cada lugar ao primeiro fingerprint e
// nega um segundo PC ou um segundo celular). Este app é o lugar do PC.
//
// Regras deste módulo:
// - A chave de licença NUNCA é guardada (nem em disco, nem em log): só o
//   token assinado, criptografado com o safeStorage do Electron (DPAPI
//   no Windows), junto da chave pública em cache e do relógio-âncora.
// - Offline vale até o token vencer (3 dias) ou a licença vencer, o que
//   vier primeiro — os dois prazos vêm dentro do token assinado.
// - Relógio local atrasado/congelado não estende nada: guardamos o maior
//   instante já observado (lastSeenMs, dentro do blob criptografado) e
//   somamos a ele o tempo monotônico decorrido com o app aberto (relógio
//   monotônico não volta nem congela com o do Windows). A validade é
//   conferida contra esse "agora efetivo", nunca só contra o relógio de
//   parede. Ao receber um token, a âncora sobe para pelo menos
//   (tokenVenceEm - 3 dias), que é ~o agora do servidor.
// - Token adulterado (assinatura, fingerprint de outro PC, prazo fora da
//   janela de 3 dias) é recusado sempre, online ou offline.
// - Bloqueio aprendido online fica gravado (denied) e continua valendo
//   em aberturas offline seguintes; "validar de novo" pergunta ao painel
//   outra vez (desbloqueio/renovação voltam a liberar).
//
// Sem dependência do Electron: main.js injeta cipher (safeStorage),
// fetch, fingerprint e relógio — é o que permite testar tudo fora do app.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { AppError } = require('./errors');

const TOKEN_DAYS = 3; // contrato do painel (TOKEN_DAYS)
const TOKEN_WINDOW_MS = TOKEN_DAYS * 24 * 60 * 60 * 1000;
const CLOCK_SKEW_MS = 2 * 60 * 60 * 1000; // folga p/ relógio adiantado/atrasado
const PLAN_LABELS = Object.freeze({
  semana: 'Semana',
  mes: 'Mês',
  ano: 'Ano',
  vitalicio: 'Vitalício'
});

// ---------- chave de licença (mesmo formato do painel) ----------
// ZYPA-XXXXX-XXXXX-XXXXX-XXXXX em base32 Crockford (sem I, L, O, U).
const KEY_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

function normalizeLicenseKey(input) {
  if (typeof input !== 'string' || input.length > 128) return null;
  let s = input.toUpperCase().replace(/[\s-]/g, '');
  if (s.startsWith('ZYPA')) s = s.slice(4);
  s = s.replace(/O/g, '0').replace(/[IL]/g, '1');
  if (s.length !== 20) return null;
  for (const c of s) if (!KEY_ALPHABET.includes(c)) return null;
  return 'ZYPA-' + s.match(/.{5}/g).join('-');
}

/** Extrai a chave de um texto colado (ex.: mensagem do WhatsApp com a chave no meio). */
function extractLicenseKey(text) {
  if (typeof text !== 'string' || !text) return null;
  // Todas as candidatas: uma primeira inválida (ex.: com U) não pode
  // esconder a chave certa mais adiante na mensagem colada.
  const matches = text.toUpperCase().match(/ZYPA[\s-]?[0-9A-Z]{5}(?:[\s-]?[0-9A-Z]{5}){3}/g) || [];
  for (const m of matches) {
    const k = normalizeLicenseKey(m);
    if (k) return k;
  }
  return normalizeLicenseKey(text.trim());
}

// ---------- fingerprint do PC (hash; nenhum dado pessoal bruto sai daqui) ----------

function sha256Hex(value) {
  return crypto.createHash('sha256').update(String(value), 'utf8').digest('hex');
}

/** O fingerprint enviado ao painel já é hash; o painel guarda o hash dele. */
function fingerprintFromRawId(rawId) {
  return sha256Hex('zypa-fingerprint-v1:' + String(rawId));
}

const GUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

/** MachineGuid do Windows (HKLM\SOFTWARE\Microsoft\Cryptography): estável
 *  por instalação, sem precisar de administrador. Só o hash sai do PC. */
function fingerprintFromMachineGuid(guid) {
  const g = typeof guid === 'string' ? guid.trim().replace(/^\{|\}$/g, '') : '';
  if (!GUID_RE.test(g)) return null;
  return fingerprintFromRawId('machine-guid:' + g.toLowerCase());
}

/**
 * Identidade de reserva quando o MachineGuid não pode ser lido:
 * um id aleatório de 256 bits guardado em arquivo próprio (0600, sem
 * seguir link plantado). 🔒 hostname+usuário era adivinhável e dois
 * PCs com mesmo nome/usuário colidiam no mesmo fingerprint — a chave
 * de um ativaria no outro. O id aleatório é estável neste PC e não
 * diz nada sobre a pessoa. Se o arquivo já existe, ele manda (trocar
 * de fonte no meio mudaria o fingerprint e travaria a licença).
 */
function loadOrCreateFallbackDeviceId(file) {
  try {
    const lst = fs.lstatSync(file);
    if (lst.isSymbolicLink() || !lst.isFile() || lst.size > 4096) return null;
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (parsed && typeof parsed.id === 'string' && /^[0-9a-f]{64}$/.test(parsed.id)) {
      return parsed.id;
    }
    return null;
  } catch {
    // Não existe ainda: cria abaixo.
  }
  const id = crypto.randomBytes(32).toString('hex');
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.tmp-' + crypto.randomBytes(6).toString('hex');
    try {
      fs.writeFileSync(tmp, JSON.stringify({ v: 1, id }) + '\n',
        { encoding: 'utf8', mode: 0o600, flag: 'wx' });
      fs.renameSync(tmp, file);
    } catch (e) {
      try { fs.rmSync(tmp, { force: true }); } catch {}
      throw e;
    }
    return id;
  } catch {
    return null;
  }
}

function parseMachineGuidRegOutput(text) {
  if (typeof text !== 'string') return null;
  const m = text.match(/MachineGuid\s+REG_SZ\s+(\{?[0-9a-fA-F-]{36}\}?)/);
  return m ? m[1] : null;
}

/** Hash que o painel grava no token (hashFingerprint de src/lib/crypto.ts). */
function fingerprintHashForToken(fingerprint) {
  return sha256Hex('zypa-device:' + String(fingerprint));
}

// ---------- URL do painel ----------

function isPlaceholderUrl(raw) {
  return typeof raw !== 'string' || !raw.trim() ||
    /SEU-PAINEL|placeholder|example\.(com|org|net)/i.test(raw);
}

function isLocalhost(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  return h === 'localhost' || h === '127.0.0.1' || h === '::1';
}

/**
 * Resolve a URL do painel. Retorna { url, configured } — url é só a
 * origem (as rotas /api/... moram na raiz). Placeholder = não configurado.
 * A variável de ambiente só vale fora do app empacotado (teste local);
 * http só em localhost e também só fora do empacotado. Produção é https.
 */
function resolveServerUrl({ configUrl, envUrl, isPackaged } = {}) {
  let raw = configUrl;
  if (!isPackaged && typeof envUrl === 'string' && envUrl.trim()) raw = envUrl.trim();
  if (isPlaceholderUrl(raw)) return { url: null, configured: false };
  let u;
  try { u = new URL(String(raw).trim()); } catch { return { url: null, configured: false }; }
  if (u.username || u.password) return { url: null, configured: false };
  if (u.protocol === 'https:') return { url: u.origin, configured: true };
  if (u.protocol === 'http:' && !isPackaged && isLocalhost(u.hostname)) {
    return { url: u.origin, configured: true };
  }
  return { url: null, configured: false };
}

// ---------- token assinado (Ed25519, formato do painel: corpo.assinatura) ----------

function verifyLicenseToken(token, publicKeyPem) {
  if (typeof token !== 'string' || token.length > 4096 || !publicKeyPem) return null;
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  const [body, sig] = parts;
  let ok = false;
  try {
    ok = crypto.verify(null, Buffer.from(body, 'utf8'),
      crypto.createPublicKey(publicKeyPem), Buffer.from(sig, 'base64url'));
  } catch {
    return null;
  }
  if (!ok) return null;
  let payload;
  try {
    payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (!payload || typeof payload !== 'object' ||
      typeof payload.licenseId !== 'number' ||
      typeof payload.plan !== 'string' ||
      typeof payload.tokenExpiresAt !== 'string' ||
      typeof payload.fingerprintHash !== 'string' ||
      !(payload.licenseExpiresAt === null || typeof payload.licenseExpiresAt === 'string')) {
    return null;
  }
  return payload;
}

/**
 * Avalia o payload já verificado contra este PC e o relógio-âncora.
 * state: active | wrong-device | expired-license | expired-token | invalid
 */
function evaluateToken(payload, { fingerprint, nowMs, lastSeenMs } = {}) {
  const effectiveNowMs = Math.max(Number(nowMs) || 0, Number(lastSeenMs) || 0);
  if (!payload) return { state: 'invalid', effectiveNowMs };
  if (!fingerprint || payload.fingerprintHash !== fingerprintHashForToken(fingerprint)) {
    return { state: 'wrong-device', effectiveNowMs };
  }
  const tokenExpMs = Date.parse(payload.tokenExpiresAt);
  const licenseExpMs = payload.licenseExpiresAt === null ? null : Date.parse(payload.licenseExpiresAt);
  if (!Number.isFinite(tokenExpMs) ||
      (licenseExpMs !== null && !Number.isFinite(licenseExpMs))) {
    return { state: 'invalid', effectiveNowMs };
  }
  // Token "do futuro" além da janela de 3 dias: relógio atrasado antes da
  // âncora existir, ou token forjado com prazo longo. Recusa.
  if (tokenExpMs - effectiveNowMs > TOKEN_WINDOW_MS + CLOCK_SKEW_MS) {
    return { state: 'invalid', effectiveNowMs, tokenExpMs, licenseExpMs };
  }
  if (licenseExpMs !== null && licenseExpMs <= effectiveNowMs) {
    return { state: 'expired-license', effectiveNowMs, tokenExpMs, licenseExpMs };
  }
  if (tokenExpMs <= effectiveNowMs) {
    return { state: 'expired-token', effectiveNowMs, tokenExpMs, licenseExpMs };
  }
  return { state: 'active', effectiveNowMs, tokenExpMs, licenseExpMs };
}

// ---------- erros do painel -> código + mensagem clara ----------

function mapServerError(status, data) {
  const serverMsg = data && typeof data.error === 'string'
    ? data.error.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 300)
    : '';
  if (status === 429) {
    return { code: 'LICENSE_RATE_LIMIT', message: serverMsg || 'Muitas tentativas. Espera uns minutos e tenta de novo.' };
  }
  if (status >= 500 || status === 404 || (status >= 300 && status < 400)) {
    return { code: 'LICENSE_SERVER', message: 'O servidor não respondeu. Tenta de novo em uns minutos.' };
  }
  const m = serverMsg.toLowerCase();
  if (m.includes('outro computador')) {
    return { code: 'LICENSE_OTHER_PC', message: 'Essa chave já está em outro PC. Cada chave vale pra 1 PC e 1 celular. Trocou de computador? Pede a liberação pra quem te vendeu.' };
  }
  if (m.includes('bloqueada')) {
    return { code: 'LICENSE_BLOCKED', message: 'Licença bloqueada. Fala com quem te vendeu.' };
  }
  if (m.includes('venceu') || m.includes('vencida')) {
    return { code: 'LICENSE_EXPIRED', message: 'Licença vencida. Renova e cola a chave nova aqui.' };
  }
  if (m.includes('inválida') || m.includes('invalida')) {
    return { code: 'LICENSE_INVALID_KEY', message: 'Chave inválida. Confere se colou inteira e tenta de novo.' };
  }
  if (m.includes('sessão inválida') || m.includes('sessao invalida') || m.includes('não encontrada') || m.includes('nao encontrada')) {
    return { code: 'LICENSE_INVALID_SESSION', message: 'Não reconheci essa ativação. Ativa de novo com a chave.' };
  }
  return { code: 'LICENSE_DENIED', message: serverMsg || 'Ativação recusada. Confere a chave e tenta de novo.' };
}

// ---------- falha de rede -> causa real (nada de "sem internet" pra tudo) ----------
// O fetch do main (net.request do Electron) lança erros "net::ERR_...";
// em teste/Node, códigos tipo ENOTFOUND. Cada causa tem mensagem própria:
// timeout do painel acordando NÃO é falta de internet, e dizer que é
// manda a pessoa conferir o roteador à toa (bug da 1.8.4).
function classifyNetworkError(err) {
  const raw = String((err && (err.code || err.message)) || err || '');
  const s = raw.toUpperCase();
  const has = (...parts) => parts.some((p) => s.includes(p));
  if (has('ZYPA_TIMEOUT', 'ERR_TIMED_OUT', 'ERR_CONNECTION_TIMED_OUT', 'ETIMEDOUT') ||
      raw === 'timeout') {
    return { kind: 'timeout', retryable: true,
      message: 'O servidor demorou demais pra responder. Tentei de novo e não foi. Espera um minuto e toca em Ativar outra vez.' };
  }
  if (has('ERR_NAME_NOT_RESOLVED', 'ENOTFOUND', 'EAI_AGAIN', 'ERR_DNS')) {
    return { kind: 'dns', retryable: true,
      message: 'Não achei o servidor de ativação. Confere a internet e tenta de novo.' };
  }
  if (has('ERR_INTERNET_DISCONNECTED', 'ERR_NETWORK_CHANGED', 'ERR_NETWORK_IO_SUSPENDED',
          'ENETUNREACH', 'EHOSTUNREACH')) {
    return { kind: 'offline', retryable: true,
      message: 'Sem internet agora. Ativar precisa de conexão uma vez — conecta e tenta de novo.' };
  }
  if (has('CERT', 'SSL', 'TLS', 'ERR_BAD_SSL')) {
    return { kind: 'tls', retryable: false,
      message: 'A conexão segura com o servidor falhou. Confere se a data e a hora do PC estão certas e tenta de novo.' };
  }
  if (has('ERR_CONNECTION_REFUSED', 'ECONNREFUSED', 'ERR_CONNECTION_RESET', 'ECONNRESET',
          'ERR_CONNECTION_CLOSED', 'ERR_SOCKET_NOT_CONNECTED', 'EPIPE')) {
    return { kind: 'conexao', retryable: true,
      message: 'A conexão com o servidor caiu no meio. Tenta de novo em instantes.' };
  }
  if (has('ZYPA_RESPONSE_TOO_LARGE')) {
    return { kind: 'resposta-invalida', retryable: false,
      message: 'O servidor respondeu estranho. Tenta de novo em uns minutos.' };
  }
  if (has('ZYPA_ABORTED', 'ERR_ABORTED', 'ABORT')) {
    return { kind: 'abortado', retryable: true,
      message: 'A ativação foi interrompida. Toca em Ativar de novo.' };
  }
  if (has('ERR_PROXY', 'ERR_TUNNEL', 'ERR_SOCKS')) {
    return { kind: 'proxy', retryable: true,
      message: 'O proxy deste PC barrou a ativação. Se usa VPN ou proxy, desliga um instante e tenta de novo.' };
  }
  if (has('ERR_ACCESS_DENIED', 'ERR_NETWORK_ACCESS_DENIED', 'ERR_BLOCKED_BY',
          'ERR_FAILED', 'EACCES', 'EPERM')) {
    return { kind: 'bloqueado', retryable: true,
      message: 'Algo neste PC barrou a conexão do ZYPA — geralmente antivírus ou firewall. Libera o ZYPA nele e tenta de novo.' };
  }
  if (has('ERR_ADDRESS_UNREACHABLE', 'ERR_CONNECTION_FAILED', 'ERR_SOCKET',
          'ERR_HTTP2', 'ERR_QUIC', 'ERR_EMPTY_RESPONSE', 'ERR_RESPONSE')) {
    return { kind: 'conexao', retryable: true,
      message: 'A conexão com o servidor caiu no meio. Tenta de novo em instantes.' };
  }
  return { kind: 'rede', retryable: true,
    message: 'Não consegui falar com o servidor de ativação. Confere a internet e tenta de novo.' };
}

const MSG = Object.freeze({
  notConfigured: 'Ativação ainda não liberada nesta versão. Atualiza o app ou fala com quem te vendeu.',
  offlineActivate: 'Sem internet agora. Ativar precisa de conexão uma vez — conecta e tenta de novo.',
  offlineExpired: 'Sessão vencida e sem internet pra renovar. Conecta e toca em "Validar de novo".',
  needsKey: 'Cola a chave da compra pra ativar neste PC.',
  wrongDevice: 'Essa chave já está em outro PC. Cada chave vale pra 1 PC e 1 celular.',
  invalidToken: 'A ativação guardada não conferiu. Ativa de novo com a chave.',
  storage: 'Não consegui guardar a ativação aqui. Fecha e abre o ZYPA; se seguir, reinstala.'
});

// ---------- gerente de licença ----------

/**
 * deps:
 *  file            caminho do license.json (userData)
 *  cipher          { available()->bool, encrypt(str)->Buffer, decrypt(Buffer)->str }
 *  fetchImpl       async (url, {method, body, timeoutMs}) -> {status, data}; lança em falha de rede
 *  getDevice       async () -> { fingerprint, deviceLabel }
 *  serverUrl       origem do painel ou null (placeholder)
 *  pinnedPublicKeyPem  chave pública fixada no código ('' = buscar/cachear)
 *  now             () -> ms (relógio; injetável p/ teste)
 *  logger          opcional {info,warn,error} — nunca recebe chave/token
 */
function createLicenseManager(deps) {
  const {
    file, cipher, fetchImpl, getDevice,
    serverUrl = null, pinnedPublicKeyPem = '',
    now = () => Date.now(), monotonic = null, logger = null,
    sleepImpl = (ms) => new Promise((r) => setTimeout(r, ms))
  } = deps;
  const configured = typeof serverUrl === 'string' && !!serverUrl;
  const log = (level, ...a) => { try { if (logger && logger[level]) logger[level]('license:', ...a); } catch {} };

  let loaded = false;
  let stored = null; // {token, publicKeyPem, lastSeenMs, plan, licenseExpiresAt, keyPrefix, denied}
  let device = null; // {fingerprint, deviceLabel}
  let lastOnlineCheckMs = 0;
  let bootCheckDone = false;
  let inFlight = null; // serializa ativar/validar
  const mono = typeof monotonic === 'function'
    ? monotonic
    : () => require('perf_hooks').performance.now();
  let anchorMonoMs = null; // monotônico no instante em que a âncora foi lida/gravada
  let anchorLastSeenMs = 0;

  function resetAnchor() {
    anchorMonoMs = mono();
    anchorLastSeenMs = stored ? stored.lastSeenMs : 0;
  }

  /** Agora efetivo: parede, âncora guardada e âncora + tempo monotônico. */
  function effectiveNowMs() {
    const wall = now();
    const s = load();
    if (!s) return wall;
    if (anchorMonoMs === null) resetAnchor();
    const monoElapsed = Math.max(0, mono() - anchorMonoMs);
    return Math.max(wall, s.lastSeenMs, anchorLastSeenMs + monoElapsed);
  }

  /** Persiste o avanço do agora efetivo (main chama a cada minuto). */
  function touch() {
    const s = load();
    if (!s || !s.token) return;
    const eff = effectiveNowMs();
    // Limiar curto: sessões de poucos segundos com o relógio atrasado
    // não podem somar tempo de uso sem a âncora avançar.
    if (eff - s.lastSeenMs >= 5000) {
      stored = { ...s, lastSeenMs: eff };
      try { save(); resetAnchor(); } catch {}
    }
  }

  async function ensureDevice() {
    if (!device) device = await getDevice();
    return device;
  }

  function load() {
    if (loaded) return stored;
    loaded = true;
    try {
      const lst = fs.lstatSync(file);
      // Link plantado não é lido (mesma regra do settings.json).
      if (lst.isSymbolicLink() || !lst.isFile() || lst.size > 64 * 1024) return null;
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!raw || raw.v !== 1 || typeof raw.blob !== 'string' || raw.blob.length > 32768) return null;
      if (!cipher.available()) return null;
      const plain = cipher.decrypt(Buffer.from(raw.blob, 'base64'));
      const parsed = JSON.parse(plain);
      if (!parsed || typeof parsed.token !== 'string') return null;
      stored = {
        token: parsed.token,
        publicKeyPem: typeof parsed.publicKeyPem === 'string' ? parsed.publicKeyPem : '',
        lastSeenMs: Number.isFinite(Number(parsed.lastSeenMs)) ? Number(parsed.lastSeenMs) : 0,
        plan: typeof parsed.plan === 'string' ? parsed.plan : '',
        licenseExpiresAt: typeof parsed.licenseExpiresAt === 'string' ? parsed.licenseExpiresAt : null,
        keyPrefix: typeof parsed.keyPrefix === 'string' ? parsed.keyPrefix.slice(0, 9) : '',
        denied: parsed.denied && typeof parsed.denied === 'object'
          ? { code: String(parsed.denied.code || ''), message: String(parsed.denied.message || '').slice(0, 300) }
          : null
      };
      resetAnchor();
      return stored;
    } catch {
      // Blob corrompido/de outro usuário do Windows (DPAPI): trata como
      // "sem ativação" — ativar de novo sobrescreve. Nunca quebra a abertura.
      stored = null;
      return null;
    }
  }

  function save() {
    if (!cipher.available()) throw new AppError('LICENSE_STORAGE', MSG.storage);
    const blob = cipher.encrypt(JSON.stringify(stored)).toString('base64');
    const tmp = file + '.tmp-' + crypto.randomBytes(6).toString('hex');
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      try { if (fs.lstatSync(file).isSymbolicLink()) fs.rmSync(file, { force: true }); } catch {}
      fs.writeFileSync(tmp, JSON.stringify({ v: 1, blob }) + '\n',
        { encoding: 'utf8', mode: 0o600, flag: 'wx' });
      fs.renameSync(tmp, file);
    } catch (e) {
      try { fs.rmSync(tmp, { force: true }); } catch {}
      if (e instanceof AppError) throw e;
      throw new AppError('LICENSE_STORAGE', MSG.storage);
    }
  }

  function publicStatus(extra = {}) {
    const s = load();
    return {
      configured,
      active: false,
      state: 'needs-activation',
      code: '',
      message: MSG.needsKey,
      plan: s ? s.plan : '',
      planLabel: s && PLAN_LABELS[s.plan] ? PLAN_LABELS[s.plan] : '',
      licenseExpiresAt: s ? s.licenseExpiresAt : null,
      tokenExpiresAt: null,
      keyPrefix: s ? s.keyPrefix : '',
      offline: false,
      ...extra
    };
  }

  /** Avaliação 100% local (assinatura + fingerprint + prazos + âncora). */
  async function evaluateLocal() {
    const s = load();
    if (!s || !s.token) return { kind: 'none' };
    const { fingerprint } = await ensureDevice();
    const pem = pinnedPublicKeyPem || s.publicKeyPem;
    const payload = verifyLicenseToken(s.token, pem);
    if (!payload) return { kind: 'invalid' };
    const ev = evaluateToken(payload, { fingerprint, nowMs: effectiveNowMs(), lastSeenMs: s.lastSeenMs });
    return { kind: ev.state, payload, ev };
  }

  function statusFromLocal(local, extra = {}) {
    const s = load();
    if (s && s.denied && local.kind !== 'none') {
      return publicStatus({
        state: 'denied', code: s.denied.code, message: s.denied.message,
        tokenExpiresAt: local.payload ? local.payload.tokenExpiresAt : null, ...extra
      });
    }
    switch (local.kind) {
      case 'active':
        return publicStatus({
          active: true, state: 'active', message: '',
          plan: local.payload.plan,
          planLabel: PLAN_LABELS[local.payload.plan] || '',
          licenseExpiresAt: local.payload.licenseExpiresAt,
          tokenExpiresAt: local.payload.tokenExpiresAt, ...extra
        });
      case 'wrong-device':
        return publicStatus({ state: 'wrong-device', code: 'LICENSE_OTHER_PC', message: MSG.wrongDevice, ...extra });
      case 'expired-license':
        return publicStatus({
          state: 'expired', code: 'LICENSE_EXPIRED',
          message: 'Licença vencida. Renova e cola a chave nova aqui.', ...extra
        });
      case 'expired-token':
        return publicStatus({
          state: 'expired-session', code: 'LICENSE_SESSION_EXPIRED', message: MSG.offlineExpired, ...extra
        });
      case 'invalid':
        return publicStatus({ state: 'invalid', code: 'LICENSE_INVALID_SESSION', message: MSG.invalidToken, ...extra });
      default:
        return publicStatus({
          state: configured ? 'needs-activation' : 'not-configured',
          code: configured ? '' : 'LICENSE_NOT_CONFIGURED',
          message: configured ? MSG.needsKey : MSG.notConfigured, ...extra
        });
    }
  }

  /**
   * Chamada ao painel com nova tentativa em falha de rede ou 5xx
   * passageiro (painel acordando). Recusa do servidor (403/429) não
   * repete. Esgotadas as tentativas, lança AppError com a causa real
   * e diagnóstico copiável — sem chave, sem token, só causa/tentativas/host.
   */
  async function fetchWithRetry(pathname, { method = 'GET', body = null } = {},
                                { attempts = 3, timeoutMs = 40000 } = {}) {
    let lastErr = null;
    let lastRes = null;
    for (let i = 1; i <= attempts; i++) {
      try {
        const res = await fetchImpl(serverUrl + pathname, { method, body, timeoutMs });
        if (res && (res.status === 502 || res.status === 503 || res.status === 504) &&
            i < attempts) {
          lastRes = res;
          log('info', 'painel respondeu', res.status, 'tentativa', i, 'de', attempts);
          await sleepImpl(i * 1500);
          continue;
        }
        return res;
      } catch (e) {
        lastErr = e;
        const c = classifyNetworkError(e);
        log('info', 'falha de rede no painel:', c.kind, 'tentativa', i, 'de', attempts);
        if (!c.retryable || i === attempts) break;
        await sleepImpl(i * 1500);
      }
    }
    if (lastRes && !lastErr) return lastRes; // 5xx persistente: mapServerError decide
    const c = classifyNetworkError(lastErr);
    let host = '';
    try { host = new URL(serverUrl).hostname; } catch {}
    const rawCode = String((lastErr && (lastErr.code || lastErr.message)) || '');
    const codeMatch = rawCode.toUpperCase().match(/(?:NET::)?(ERR_[A-Z0-9_]+|ZYPA_[A-Z0-9_]+|E[A-Z]{3,})/);
    const diag = 'Diagnóstico: ' + c.kind + ' · ' + attempts +
      (attempts === 1 ? ' tentativa' : ' tentativas') + (host ? ' · ' + host : '') +
      (codeMatch ? ' · ' + codeMatch[1] : '');
    throw new AppError(c.kind === 'offline' || c.kind === 'dns' ? 'LICENSE_OFFLINE' : 'LICENSE_NETWORK',
      c.message, diag);
  }

  async function fetchPublicKey(timeoutMs) {
    if (pinnedPublicKeyPem) return pinnedPublicKeyPem;
    const res = await fetchWithRetry('/api/chave-publica',
      { method: 'GET' }, { attempts: 2, timeoutMs });
    const pem = res && res.data && typeof res.data.chavePublica === 'string' ? res.data.chavePublica : '';
    if (!res || res.status !== 200 || !pem.includes('BEGIN PUBLIC KEY')) {
      throw new AppError('LICENSE_SERVER', 'O servidor não respondeu. Tenta de novo em uns minutos.');
    }
    // Confere que é uma chave Ed25519 de verdade antes de cachear.
    try {
      const key = crypto.createPublicKey(pem);
      if (key.asymmetricKeyType !== 'ed25519') throw new Error('tipo');
    } catch {
      throw new AppError('LICENSE_SERVER', 'O servidor respondeu estranho. Tenta de novo em uns minutos.');
    }
    const s = load();
    if (s && s.publicKeyPem && s.publicKeyPem !== pem) {
      log('warn', 'chave pública do painel mudou em relação ao cache');
    }
    return pem;
  }

  /**
   * Aceita token novo do servidor só depois de conferir assinatura,
   * fingerprint deste PC e janela de validade. Guarda criptografado.
   */
  async function acceptToken(token, publicKeyPem, keyPrefix) {
    const { fingerprint } = await ensureDevice();
    const payload = verifyLicenseToken(token, publicKeyPem);
    const s = load();
    const anchor = Math.max(effectiveNowMs(), s ? s.lastSeenMs : 0);
    const ev = payload
      ? evaluateToken(payload, { fingerprint, nowMs: anchor, lastSeenMs: 0 })
      : { state: 'invalid' };
    if (!payload || ev.state !== 'active') {
      log('warn', 'token do servidor recusado na conferência local:', ev.state);
      throw new AppError('LICENSE_SERVER',
        'A ativação não conferiu neste PC. Tenta de novo; se seguir, fala com quem te vendeu.');
    }
    stored = {
      token,
      publicKeyPem,
      // Âncora anti-relógio-atrasado: nunca abaixo de ~agora do servidor.
      lastSeenMs: Math.max(anchor, ev.tokenExpMs - TOKEN_WINDOW_MS),
      plan: payload.plan,
      licenseExpiresAt: payload.licenseExpiresAt,
      keyPrefix: keyPrefix || (s ? s.keyPrefix : ''),
      denied: null
    };
    loaded = true;
    save();
    resetAnchor();
    lastOnlineCheckMs = now();
    return statusFromLocal({ kind: 'active', payload, ev });
  }

  let serializeQueue = 0;
  function serialize(fn) {
    // Fila: ativar durante uma validação espera a vez e roda com a
    // chave dele — coalescer devolveria o resultado da outra operação.
    // 🔒 Teto de fila (blindagem 2026-12-17): sem teto, chamadas em
    // rajada enfileiravam sem limite atrás de tentativas de 3x40s e o
    // painel rate-limitava a própria licença. Excedente falha na hora.
    if (serializeQueue >= 3) {
      return Promise.reject(new AppError('LICENSE_BUSY',
        'Já tem uma conferência de licença em andamento. Espera um instante e tenta de novo.'));
    }
    serializeQueue++;
    const run = (inFlight || Promise.resolve()).then(fn, fn);
    inFlight = run.then(
      () => { serializeQueue--; },
      () => { serializeQueue--; });
    return run;
  }

  /** Ativa com a chave digitada/colada. Lança AppError com mensagem clara. */
  function activate(rawKey) {
    return serialize(async () => {
      if (!configured) throw new AppError('LICENSE_NOT_CONFIGURED', MSG.notConfigured);
      const key = extractLicenseKey(typeof rawKey === 'string' ? rawKey : '');
      if (!key) {
        throw new AppError('LICENSE_INVALID_KEY',
          'Essa chave tá fora do formato. Confere se colou inteira.');
      }
      if (!cipher.available()) throw new AppError('LICENSE_STORAGE', MSG.storage);
      const { fingerprint, deviceLabel } = await ensureDevice();
      // 3 tentativas de 40s: painel frio já levou dezenas de segundos
      // pra acordar; uma tentativa só virava "sem internet" falso.
      const res = await fetchWithRetry('/api/ativar', {
        method: 'POST',
        body: { chave: key, fingerprint, deviceLabel: deviceLabel || null }
      }, { attempts: 3, timeoutMs: 40000 });
      if (!res || res.status !== 200 || !res.data || res.data.ok !== true ||
          typeof res.data.token !== 'string') {
        const mapped = mapServerError(res ? res.status : 0, res ? res.data : null);
        log('info', 'ativação recusada:', mapped.code);
        throw new AppError(mapped.code, mapped.message);
      }
      // O servidor já amarrou a chave a este PC; ativar de novo do
      // mesmo PC é aceito, então falhar aqui é seguro e repetível.
      const pem = await fetchPublicKey(40000);
      const status = await acceptToken(res.data.token, pem, key.slice(0, 9));
      log('info', 'licença ativada, plano', status.plan || '?');
      return status;
    });
  }

  /**
   * Valida online (renova o token; bloqueio/vencimento pegam na hora).
   * Nunca lança por rede: devolve o status local com offline=true quando
   * não deu para falar com o painel.
   */
  function validateOnline(timeoutMs = 10000) {
    // Fila cheia não é erro para quem só confere: vale o token local
    // (a operação em andamento já está falando com o painel).
    return serialize(() => validateOnlineInner(timeoutMs)).catch(async (e) => {
      if (e && e.code === 'LICENSE_BUSY') return statusFromLocal(await evaluateLocal());
      throw e;
    });
  }

  async function validateOnlineInner(timeoutMs = 10000) {
    {
      const s = load();
      if (!s || !s.token) return statusFromLocal(await evaluateLocal());
      if (!configured) return statusFromLocal(await evaluateLocal());
      const { fingerprint } = await ensureDevice();
      let res;
      try {
        res = await fetchImpl(serverUrl + '/api/validar', {
          method: 'POST',
          body: { token: s.token, fingerprint },
          timeoutMs
        });
      } catch (e) {
        log('info', 'validação online falhou (' + classifyNetworkError(e).kind +
          '); vale o token local');
        const local = await evaluateLocal();
        return statusFromLocal(local, { offline: true });
      }
      lastOnlineCheckMs = now();
      if (res && res.status === 200 && res.data && res.data.ok === true &&
          typeof res.data.token === 'string') {
        let pem = pinnedPublicKeyPem || s.publicKeyPem;
        // Sem chave em cache (ou pin), busca; com cache, confere com ela
        // e só busca de novo se o token novo não verificar (rotação).
        if (!pem || !verifyLicenseToken(res.data.token, pem)) {
          try { pem = await fetchPublicKey(timeoutMs); } catch { pem = pem || ''; }
        }
        try {
          return await acceptToken(res.data.token, pem, s.keyPrefix);
        } catch {
          const local = await evaluateLocal();
          return statusFromLocal(local, { offline: true });
        }
      }
      const mapped = mapServerError(res ? res.status : 0, res ? res.data : null);
      const DEFINITIVE = ['LICENSE_BLOCKED', 'LICENSE_EXPIRED', 'LICENSE_OTHER_PC',
        'LICENSE_INVALID_SESSION', 'LICENSE_INVALID_KEY'];
      if (!DEFINITIVE.includes(mapped.code)) {
        // Erro temporário ou resposta estranha (proxy, 400, rate limit)
        // não derruba quem está válido offline nem grava negação.
        const local = await evaluateLocal();
        return statusFromLocal(local, { offline: true });
      }
      // Recusa definitiva (bloqueada/vencida/outro PC/sessão inválida):
      // grava a negação para aberturas offline seguintes respeitarem.
      log('info', 'validação recusada pelo painel:', mapped.code);
      stored = { ...s, denied: { code: mapped.code, message: mapped.message } };
      try { save(); } catch {}
      const local = await evaluateLocal();
      return statusFromLocal(local);
    }
  }

  /**
   * Conferência da abertura: token local válido entra na hora; a
   * validação online roda junto (renova e pega bloqueio). Token vencido
   * ou negação gravada tentam online antes de barrar (renovação/
   * desbloqueio liberam sem precisar redigitar a chave).
   */
  async function checkOnBoot() {
    const local = await evaluateLocal();
    if (local.kind === 'none' || local.kind === 'invalid' || local.kind === 'wrong-device') {
      bootCheckDone = true;
      return statusFromLocal(local);
    }
    const status = await validateOnline(10000);
    bootCheckDone = true;
    return status;
  }

  /** Status atual; force=true pergunta ao painel de novo ("Validar de novo"). */
  async function status({ force = false } = {}) {
    if (force) return validateOnline(10000);
    if (!bootCheckDone) return checkOnBoot();
    return statusFromLocal(await evaluateLocal());
  }

  /**
   * Trava das operações de valor (analisar/baixar). Confere o token local
   * a cada chamada (vencimento no meio da sessão barra a próxima operação)
   * e, se faz tempo que não fala com o painel, valida online antes —
   * bloqueio pega sem esperar reabrir o app. Sem rede, vale o token local.
   */
  async function assertActive({ revalidateAfterMs = 6 * 60 * 60 * 1000 } = {}) {
    let local = await evaluateLocal();
    const s = load();
    const stale = now() - lastOnlineCheckMs > revalidateAfterMs;
    if (s && s.token && configured && (stale || (s.denied && stale))) {
      const st = await validateOnline(4000);
      if (st.active) return st;
      local = await evaluateLocal();
    }
    const st = statusFromLocal(local);
    if (st.active) {
      touch(); // sobe a âncora anti-relógio se avançou >= 30s
      return st;
    }
    const code = st.code || 'LICENSE_REQUIRED';
    throw new AppError(code, st.state === 'needs-activation' || st.state === 'not-configured'
      ? 'Ative o ZYPA com a sua chave para baixar. ' + st.message
      : st.message);
  }

  return { activate, validateOnline, checkOnBoot, status, assertActive, touch, _load: load };
}

module.exports = {
  TOKEN_DAYS,
  PLAN_LABELS,
  normalizeLicenseKey,
  extractLicenseKey,
  fingerprintFromRawId,
  fingerprintFromMachineGuid,
  loadOrCreateFallbackDeviceId,
  parseMachineGuidRegOutput,
  fingerprintHashForToken,
  resolveServerUrl,
  verifyLicenseToken,
  evaluateToken,
  mapServerError,
  classifyNetworkError,
  createLicenseManager
};
