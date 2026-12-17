'use strict';

/* Leitura da área de transferência em vários formatos (botão Colar).
 *
 * Bug real (1.7.2/1.7.3): copiar de alguns apps (WhatsApp, compartilhar
 * do navegador etc.) pode deixar o conteúdo só como HTML/RTF, sem texto
 * puro — ou o contrário: texto puro SEM link (título/legenda) ao lado de
 * HTML/RTF COM o link. A leitura antiga parava no primeiro formato não
 * vazio e o botão Colar dizia "vazia/sem link válido" mesmo com o link
 * copiado (sombreamento entre formatos).
 *
 * Aqui TODOS os formatos são lidos em cada tentativa e vence o
 * candidato com mais URLs (empate: texto puro > HTML > RTF, que é o que
 * o Ctrl+V entregaria). Retry curto cobre a renderização atrasada do
 * Windows. Funções puras + leitor injetável: testável sem Electron.
 * Diagnóstico (formatos/tamanhos/erros) nunca carrega o conteúdo. */

// Zero-width space, BOM e word joiner: colam dentro do link copiado de
// alguns apps e quebravam o parser sem aparecer na tela.
const INVISIBLE_RE = /[\u200b\ufeff\u2060\u00ad]/g;
function stripInvisible(s) {
  return String(s == null ? '' : s).replace(INVISIBLE_RE, '');
}

function decodeEntities(s) {
  return String(s || '')
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => {
      const n = parseInt(h, 16);
      return Number.isSafeInteger(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
    })
    .replace(/&#(\d+);/g, (_, d) => {
      const n = Number(d);
      return Number.isSafeInteger(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
    })
    .replace(/&nbsp;/gi, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&#39;/g, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&');
}

const SCHEMELESS_YT_RE = /^(?:[\w-]{1,63}\.){0,4}(?:youtube\.com|youtu\.be|youtube-nocookie\.com)(?:[/?#]\S*)?$/i;
const SCHEMELESS_WWW_RE = /^www\.[\w-]+(?:\.[\w-]+)+(?:[/?#]\S*)?$/i;

/**
 * Normaliza um candidato a URL http(s): aceita protocol-relative
 * (//youtube.com/…) e sem esquema (www.youtube.com/…, youtu.be/…).
 * Esquemas perigosos (javascript:, data:, file:, mailto:) e URL com
 * credenciais voltam ''. Retorna a string (quase) como veio, só com o
 * esquema completado — quem valida o host final é o parser do app.
 */
function normalizeCandidateUrl(raw) {
  let s = stripInvisible(decodeEntities(String(raw == null ? '' : raw))).trim();
  s = s.replace(/^[([{<"'\u2018\u201c`]+/, '').replace(/[)\]}>"'\u2019\u201d.,;:!?`]+$/, '');
  if (!s || /\s/.test(s) || s.includes('\u2026') || s.includes('...')) return '';
  if (s.startsWith('//')) s = 'https:' + s;
  else if (SCHEMELESS_YT_RE.test(s) || SCHEMELESS_WWW_RE.test(s)) s = 'https://' + s;
  else if (!/^https?:\/\//i.test(s)) return '';
  let u;
  try { u = new URL(s); } catch { return ''; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
  if (u.username || u.password) return '';
  if (!u.hostname.includes('.')) return '';
  return s;
}

// Fronteira à esquerda + rótulos limitados: texto gigante sem espaços
// não pode virar backtracking quadrático e travar o Colar.
const URL_IN_TEXT_RE = /(?<![\w.-])(?:https?:\/\/[^\s<>"']+|\/\/[^\s<>"']+|www\.[^\s<>"']+|(?:[\w-]+\.)*(?:youtube\.com|youtu\.be|youtube-nocookie\.com)\/[^\s<>"']+)/gi;

/** URLs (normalizadas, sem duplicadas) presentes num texto visível. */
function extractUrlsFromText(text) {
  const s = stripInvisible(String(text == null ? '' : text));
  const out = [];
  const seen = new Set();
  for (const m of s.matchAll(URL_IN_TEXT_RE)) {
    const url = normalizeCandidateUrl(m[0]);
    if (!url) continue;
    const key = url.replace(/^https?:\/\/(?:www\.)?/i, '').replace(/\/$/, '').toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(url);
  }
  return out;
}

// Hosts/caminhos de redirect/rastreio: o href deles NÃO vence o link
// visível (ex.: l.facebook.com/l.php?u=<link real> com o link real
// escrito na tela). Sem link visível, tenta desembrulhar o destino.
const REDIRECT_HOSTS = new Set([
  'l.facebook.com', 'lm.facebook.com', 'l.instagram.com', 'l.messenger.com',
  'out.reddit.com', 'href.li', 'lnkd.in', 't.co'
]);
function redirectTarget(url) {
  let u;
  try { u = new URL(url); } catch { return ''; }
  const host = u.hostname.toLowerCase().replace(/\.+$/, '');
  const isRedirectPath = /\/(redirect|l\.php|url|linkfilter)\/?$/i.test(u.pathname);
  const known = REDIRECT_HOSTS.has(host) || isRedirectPath ||
    ((host === 'google.com' || host.endsWith('.google.com')) && u.pathname === '/url');
  if (!known) return '';
  for (const k of ['u', 'url', 'q', 'target', 'dest', 'destination', 'redirect', 'r']) {
    const v = u.searchParams.get(k);
    if (!v) continue;
    const inner = normalizeCandidateUrl(v);
    if (inner) return inner;
  }
  return '';
}
function isRedirectUrl(url) {
  let u;
  try { u = new URL(url); } catch { return false; }
  const host = u.hostname.toLowerCase().replace(/\.+$/, '');
  return REDIRECT_HOSTS.has(host) ||
    /\/(redirect|l\.php|linkfilter)\/?$/i.test(u.pathname) ||
    ((host === 'google.com' || host.endsWith('.google.com')) && u.pathname === '/url');
}

/**
 * Junta URLs visíveis + hrefs/campos sem sombreamento: visível primeiro;
 * href de redirect é descartado se já há link visível, senão é
 * desembrulhado para o destino real quando dá.
 */
function mergeUrlCandidates(visibleUrls, hrefUrls) {
  const out = [];
  const seen = new Set();
  const push = (url) => {
    if (!url) return;
    const key = url.replace(/^https?:\/\/(?:www\.)?/i, '').replace(/\/$/, '').toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(url);
  };
  for (const u of visibleUrls) push(u);
  for (const href of hrefUrls) {
    if (isRedirectUrl(href)) {
      if (visibleUrls.length) continue; // link visível vence o rastreio
      push(redirectTarget(href) || href);
    } else {
      push(href);
    }
  }
  return out;
}

/**
 * Texto aproveitável de um fragmento HTML da área de transferência:
 * URLs do texto VISÍVEL e dos hrefs das âncoras, juntas (antes, href
 * presente escondia o link escrito na tela e vice-versa). Sem URL
 * nenhuma, volta o texto visível sem tags.
 */
function extractTextFromHtml(html) {
  const s = String(html || '');
  if (!s.trim()) return '';
  const hrefs = [];
  const re = /<a\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;
  let m;
  while ((m = re.exec(s)) !== null) {
    const href = normalizeCandidateUrl(m[1] || m[2] || m[3] || '');
    if (href) hrefs.push(href);
  }
  const visible = decodeEntities(stripInvisible(s
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, ' ')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<(?:noscript|template)\b[^>]*>[\s\S]*?<\/(?:noscript|template)>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|tr|h[1-6]|blockquote)>/gi, '\n')
    .replace(/<\/(?:td|th)>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')))
    .replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
  const urls = mergeUrlCandidates(extractUrlsFromText(visible), hrefs);
  if (urls.length) return urls.join('\n');
  return visible;
}

/**
 * Texto aproveitável de RTF: URLs do texto visível (\fldrslt) e dos
 * campos HYPERLINK (aspas duplas, simples ou sem aspas), juntas e sem
 * sombreamento. Sem URL nenhuma, volta o texto sem palavras de controle.
 */
function extractTextFromRtf(rtf) {
  const s = String(rtf || '');
  if (!s.trim()) return '';
  const fieldUrls = [];
  const re = /HYPERLINK\s+(?:"([^"]+)"|'([^']+)'|([^\s}]+))/gi;
  let m;
  while ((m = re.exec(s)) !== null) {
    const url = normalizeCandidateUrl(String(m[1] || m[2] || m[3] || '').replace(/\\([\\{}])/g, '$1'));
    if (url) fieldUrls.push(url);
  }
  const visible = stripInvisible(s
    .replace(/\{\\\*\\fldinst[^}]*\}/g, ' ')
    .replace(/\{\\(?:fonttbl|colortbl|stylesheet|info|pict|object|datastore|themedata|listtable|rsidtbl|generator)\b[^}]*\}/g, ' ')
    .replace(/\{\\\*[^}]*\}/g, ' ') // demais destinos ignoráveis
    .replace(/\\u(-?\d+) ?/g, (_, d) => {
      let n = Number(d);
      if (n < 0) n += 65536;
      return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
    })
    .replace(/\\'([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\par[d]?\b/g, '\n')
    .replace(/\\line\b/g, '\n')
    .replace(/\\tab\b/g, ' ')
    .replace(/\\~/g, ' ')
    .replace(/\\-/g, '')
    .replace(/\\_/g, '-')
    .replace(/\\([\\{}])/g, '$1')
    .replace(/\\[a-zA-Z]+-?\d* ?/g, '')
    .replace(/[{}]/g, ''))
    .replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
  const urls = mergeUrlCandidates(extractUrlsFromText(visible), fieldUrls);
  if (urls.length) return urls.join('\n');
  return visible;
}

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function sanitizeCount(value, fallback, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(n)));
}

/**
 * Lê a área de transferência tentando todos os formatos, sem um formato
 * sombrear o outro. `clip` é o clipboard do Electron (ou mock com a
 * mesma cara): readText/readHTML/readRTF/availableFormats, opcionais.
 * Retorna { text, source, formats, reason, lengths, errors, attempts }:
 * reason = 'ok' (tem URL) | 'no-url' (tem texto, sem URL) | 'empty'
 * (nada em formato nenhum) | 'read-error' (leitura quebrou). Nunca
 * lança e nunca devolve conteúdo no diagnóstico (só tamanhos/formatos).
 */
async function readClipboardMultiFormat(clip, opts) {
  const o = opts && typeof opts === 'object' ? opts : {};
  // attempts=NaN/'abc' NÃO pode zerar o loop e fingir área vazia.
  const attempts = sanitizeCount(o.attempts, 5, 1, 8);
  const delayMs = sanitizeCount(o.delayMs, 70, 0, 500);
  const sleep = typeof o.sleep === 'function' ? o.sleep : defaultSleep;

  let formats = [];
  const lengths = { text: 0, html: 0, rtf: 0 };
  const errors = [];
  const noteError = (format, err) => {
    const name = err && typeof err.name === 'string' && err.name ? err.name.slice(0, 40) : 'Error';
    if (!errors.some((e) => e.format === format && e.name === name)) {
      errors.push({ format, name });
    }
  };

  if (!clip || typeof clip !== 'object') {
    return {
      text: '', source: '', formats, reason: 'read-error', lengths,
      errors: [{ format: 'clipboard', name: 'Unavailable' }], attempts: 0
    };
  }

  const tryRead = (format, fn) => {
    if (typeof fn !== 'function') return '';
    try {
      const v = fn.call(clip);
      if (typeof v !== 'string') {
        if (v != null) noteError(format, { name: 'NonString' });
        return '';
      }
      return v;
    } catch (e) {
      noteError(format, e);
      return '';
    }
  };

  let best = null; // melhor candidato sem URL (p/ aviso honesto)
  let attemptsUsed = 0;
  for (let attempt = 0; attempt < attempts; attempt++) {
    attemptsUsed = attempt + 1;
    if (attempt > 0 && delayMs > 0) {
      try { await sleep(Math.min(320, delayMs * attempt)); } catch { /* segue lendo */ }
    }
    try {
      if (typeof clip.availableFormats === 'function') {
        const f = clip.availableFormats();
        if (Array.isArray(f)) formats = f.filter((x) => typeof x === 'string').slice(0, 32);
        else if (f != null) noteError('formats', { name: 'NonArray' });
      }
    } catch (e) { noteError('formats', e); }

    // 🔒 Teto antes de qualquer parse: clipboard gigante (dezenas de MB)
    // travava o processo principal no extract multi-passe, repetido nas
    // tentativas (blindagem 2026-12-17). 2MB cobre qualquer link/mensagem.
    const cap = (s) => (s.length > 2 * 1024 * 1024 ? s.slice(0, 2 * 1024 * 1024) : s);
    const rawText = cap(tryRead('text', clip.readText));
    const rawHtml = cap(tryRead('html', clip.readHTML));
    const rawRtf = cap(tryRead('rtf', clip.readRTF));
    lengths.text = Math.max(lengths.text, rawText.length);
    lengths.html = Math.max(lengths.html, rawHtml.length);
    lengths.rtf = Math.max(lengths.rtf, rawRtf.length);

    const candidates = [
      { text: stripInvisible(rawText).trim(), source: 'text', order: 0 },
      { text: extractTextFromHtml(rawHtml), source: 'html', order: 1 },
      { text: extractTextFromRtf(rawRtf), source: 'rtf', order: 2 }
    ].filter((c) => c.text);
    for (const c of candidates) c.urlCount = extractUrlsFromText(c.text).length;
    candidates.sort((a, b) =>
      (b.urlCount - a.urlCount) || (a.order - b.order) || (b.text.length - a.text.length));

    const top = candidates[0];
    if (top && top.urlCount > 0) {
      return {
        text: top.text, source: top.source, formats, reason: 'ok',
        lengths, errors, attempts: attemptsUsed
      };
    }
    if (top && (!best || top.text.length > best.text.length)) best = top;
    // Sem URL ainda: pode ser renderização atrasada — tenta de novo.
  }

  if (best) {
    return {
      text: best.text, source: best.source, formats, reason: 'no-url',
      lengths, errors, attempts: attemptsUsed
    };
  }
  return {
    text: '', source: '', formats,
    reason: errors.length ? 'read-error' : 'empty',
    lengths, errors, attempts: attemptsUsed
  };
}

/**
 * Corta texto gigante da área de transferência SEM cortar o link: se o
 * texto passa do limite, as URLs encontradas são preservadas inteiras
 * no fim do trecho devolvido (o parser deduplica pelo id do vídeo).
 */
function truncateClipboardText(raw, limit) {
  const full = typeof raw === 'string' ? raw : '';
  const cap = sanitizeCount(limit, 64 * 1024, 1024, 4 * 1024 * 1024);
  if (full.length <= cap) {
    return { text: full, truncated: false, totalLength: full.length, preservedUrls: 0 };
  }
  const urls = extractUrlsFromText(full);
  if (!urls.length) {
    return { text: full.slice(0, cap), truncated: true, totalLength: full.length, preservedUrls: 0 };
  }
  const kept = [];
  let blockLen = 0;
  for (const u of urls) {
    const add = (kept.length ? 1 : 0) + u.length;
    if (blockLen + add > cap) break;
    kept.push(u);
    blockLen += add;
  }
  const headRoom = Math.max(0, cap - blockLen - 1);
  const head = headRoom > 0 ? full.slice(0, headRoom) : '';
  return {
    text: head ? head + '\n' + kept.join('\n') : kept.join('\n'),
    truncated: true, totalLength: full.length, preservedUrls: kept.length
  };
}

/**
 * Permissão de leitura da área de transferência pelo renderer
 * (navigator.clipboard.readText): SÓ clipboard-read e SÓ da origem da
 * própria interface (zypa://app). Qualquer outra permissão/origem: não.
 */
function isClipboardReadAllowed(permission, requestingUrl) {
  if (permission !== 'clipboard-read') return false;
  try {
    const u = new URL(String(requestingUrl || ''));
    return u.protocol === 'zypa:' && u.hostname === 'app';
  } catch {
    return false;
  }
}

module.exports = {
  extractTextFromHtml, extractTextFromRtf, readClipboardMultiFormat,
  decodeEntities, stripInvisible, extractUrlsFromText, normalizeCandidateUrl,
  truncateClipboardText, isClipboardReadAllowed
};
