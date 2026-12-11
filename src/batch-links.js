'use strict';

/* Extração/validação de links do YouTube para a fila em lote.
 * Roda no renderer (script clássico) e nos testes Node (require).
 * A validação final continua no processo principal (lib/security.js). */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.ZypaBatch = api;
})(typeof window !== 'undefined' ? window : null, function () {
  const BASES = ['youtube.com', 'youtu.be', 'youtube-nocookie.com'];
  const VIDEO_ID = /^[A-Za-z0-9_-]{6,20}$/;

  function isYouTubeHost(host) {
    const h = String(host || '').toLowerCase().replace(/\.+$/, '');
    return BASES.some((b) => h === b || h.endsWith('.' + b));
  }

  function cleanToken(token) {
    let s = String(token || '').trim();
    while (/^[([{<"'\u2018\u201C`]/.test(s)) s = s.slice(1);
    while (/[)\]}>"'\u2019\u201D.,;:!?`]$/.test(s)) s = s.slice(0, -1);
    while (/^[([{<"'\u2018\u201C`]/.test(s)) s = s.slice(1);
    return s;
  }

  function extractVideoIdFromUrl(u) {
    try {
      const host = u.hostname.toLowerCase().replace(/\.+$/, '');
      const segments = u.pathname.split('/').filter(Boolean).map((p) => {
        try { return decodeURIComponent(p); } catch { return p; }
      });
      if (host === 'youtu.be' || host.endsWith('.youtu.be')) {
        return segments[0] && VIDEO_ID.test(segments[0]) ? segments[0] : '';
      }
      const v = u.searchParams.get('v');
      if (v && VIDEO_ID.test(v)) return v;
      const marker = segments.findIndex((s) => ['shorts', 'embed', 'live', 'v'].includes(s));
      if (marker >= 0 && segments[marker + 1] && VIDEO_ID.test(segments[marker + 1])) {
        return segments[marker + 1];
      }
      return '';
    } catch {
      return '';
    }
  }

  /** Normaliza um token para URL https do YouTube; '' se não servir. */
  function normalizeYouTubeUrl(raw) {
    const s = cleanToken(raw);
    if (!s || s.length > 2048) return '';
    let u = null;
    try { u = new URL(s); } catch {
      try { u = new URL('https://' + s); } catch { return ''; }
    }
    if (!isYouTubeHost(u.hostname)) return '';
    if (u.username || u.password) return '';
    if (u.port && u.port !== '443') return '';
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
    u.protocol = 'https:';
    // 🔒 PRIVACIDADE: descarta parâmetros de rastreio (si, feature, utm_*…).
    // Link de vídeo NUNCA carrega list/index: playlist não entra de carona
    // (core-04) — baixa só o vídeo apontado.
    const keep = new URLSearchParams();
    const hasVideo = !!extractVideoIdFromUrl(u);
    for (const k of ['v', 't', 'start']) {
      if (u.searchParams.has(k)) keep.set(k, u.searchParams.get(k));
    }
    if (!hasVideo) {
      for (const k of ['list', 'index']) {
        if (u.searchParams.has(k)) keep.set(k, u.searchParams.get(k));
      }
    }
    u.search = keep.toString() ? '?' + keep.toString() : '';
    u.hash = '';
    return u.toString();
  }

  function extractVideoId(raw) {
    const normalized = normalizeYouTubeUrl(raw);
    if (!normalized) return '';
    try { return extractVideoIdFromUrl(new URL(normalized)); } catch { return ''; }
  }

  /**
   * Separa um texto colado (várias linhas, separados por vírgula/ponto e
   * vírgula/espaço) em links válidos, já sem duplicados.
   * @returns {{links:{url:string,id:string,key:string}[], invalid:number, duplicates:number}}
   */
  /** Playlist/canal/busca: não é um vídeo — a fila recusa (core-04). */
  function isPlaylistOrChannelUrl(raw) {
    const normalized = normalizeYouTubeUrl(raw);
    if (!normalized) return false;
    try {
      const u = new URL(normalized);
      if (extractVideoIdFromUrl(u)) return false;
      const seg = u.pathname.split('/').filter(Boolean);
      if (u.searchParams.has('list')) return true;
      if (seg.some((x) => ['playlist', 'channel', 'c', 'user', 'results', 'feed'].includes(x))) return true;
      if (seg[0] && seg[0].startsWith('@')) return true;
      return false;
    } catch { return false; }
  }

  const MAX_LINKS = 1000;
  function parseBatchLinks(text) {
    const out = { links: [], invalid: 0, duplicates: 0, truncated: 0, playlists: 0 };
    // Teto de segurança: texto gigante não trava a interface.
    if (String(text == null ? '' : text).length > 2 * 1024 * 1024) {
      text = String(text).slice(0, 2 * 1024 * 1024);
      out.truncated++;
    }
    const seen = new Set();
    // Extrai candidatos de URL de dentro do texto colado (markdown, prosa
    // ao redor, "olha:https://..."): só o que parece link é token; prosa
    // comum não infla o contador de inválidos.
    const rawText = String(text == null ? '' : text);
    const urlCandidates = rawText.match(/(?<![\w.-])(?:https?:\/\/)?(?:[\w-]+\.)*(?:youtube\.com|youtu\.be|youtube-nocookie\.com)\/[^\s<>"',;]*/gi) || [];
    const tokens = urlCandidates.length
      ? urlCandidates
      : rawText.split(/[\s,;]+/).filter(Boolean);
    for (const token of tokens) {
      // saída antecipada: fila cheia não reparseia o resto (core-14)
      if (out.links.length >= MAX_LINKS) { out.truncated++; break; }
      if (token.length > 2048) { out.invalid++; continue; }
      const url = normalizeYouTubeUrl(token);
      if (!url) { out.invalid++; continue; }
      let id = '';
      try { id = extractVideoIdFromUrl(new URL(url)); } catch { id = ''; }
      if (!id) {
        // sem ID de vídeo não entra: playlist/canal conta à parte p/ avisar
        if (isPlaylistOrChannelUrl(token)) out.playlists++;
        else out.invalid++;
        continue;
      }
      const key = 'v:' + id;
      if (seen.has(key)) { out.duplicates++; continue; }
      seen.add(key);
      out.links.push({ url, id, key });
    }
    return out;
  }

  // ---------- política da fila (pura, testável sem Electron) ----------
  // Códigos que o main devolve: DL_<CLASSE> (ver lib/ytdlp classifyDownloadError).
  const TRANSIENT = new Set(['http403', 'http429', 'antibot', 'network', 'extract', 'file-in-use']);
  const SYSTEMIC = new Set(['http403', 'http429', 'antibot', 'network', 'extract',
    'disk-space', 'permission', 'file-in-use', 'path-too-long', 'file-too-large']);
  const PERMANENT = new Set(['age', 'private', 'drm', 'geo', 'members', 'unavailable',
    'live', 'format', 'path-too-long', 'file-too-large']);
  const SUGGEST_UPDATE = new Set(['antibot', 'http403', 'extract', 'unknown']);

  function errorClassOf(code) {
    const c = String(code || '');
    if (c === 'CANCELED') return 'canceled';
    if (c === 'LIVE' || c === 'PREMIERE') return 'live';
    if (c.startsWith('DL_')) return c.slice(3).toLowerCase().replace(/_/g, '-');
    return '';
  }
  function classifyQueueError(code) {
    const cls = errorClassOf(code);
    return {
      class: cls,
      transient: TRANSIENT.has(cls),
      systemic: SYSTEMIC.has(cls),
      permanent: PERMANENT.has(cls),
      suggestUpdate: SUGGEST_UPDATE.has(cls)
    };
  }
  /** Backoff do retry automático: 429/antibot esperam mais. attempt 1,2… */
  function retryDelayMs(cls, attempt) {
    const slow = cls === 'http429' || cls === 'antibot' || cls === 'http403';
    const base = slow ? [20000, 45000] : [5000, 15000];
    return base[Math.min(Math.max(attempt, 1), base.length) - 1];
  }
  const MAX_AUTO_RETRIES = 2;
  const CIRCUIT_LIMIT = 3;
  const ITEM_PAUSE_MS = 1500;
  /**
   * Circuit breaker (onda2-01): N itens seguidos terminando em erro
   * sistêmico da MESMA classe pausam o lote (não queima os 1000).
   * Sucesso zera; erro permanente/isolado não conta nem zera a sequência
   * sistêmica em curso? Zera: sequência é de itens consecutivos.
   */
  function circuitStep(state, outcome) {
    // outcome: {ok:true} | {class:'http429', systemic:true} | {class:'private'}
    const st = state && typeof state === 'object' ? state : { cls: '', count: 0 };
    if (!outcome || outcome.ok || !outcome.systemic) return { cls: '', count: 0, tripped: false };
    const count = st.cls === outcome.class ? st.count + 1 : 1;
    return { cls: outcome.class, count, tripped: count >= CIRCUIT_LIMIT };
  }

  return {
    isYouTubeHost, normalizeYouTubeUrl, extractVideoId, parseBatchLinks,
    isPlaylistOrChannelUrl, classifyQueueError, errorClassOf, retryDelayMs,
    circuitStep, MAX_LINKS, MAX_AUTO_RETRIES, CIRCUIT_LIMIT, ITEM_PAUSE_MS
  };
});
