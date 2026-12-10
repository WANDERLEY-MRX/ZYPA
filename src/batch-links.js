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
    const keep = new URLSearchParams();
    for (const k of ['v', 't', 'list', 'index', 'start']) {
      if (u.searchParams.has(k)) keep.set(k, u.searchParams.get(k));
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
  const MAX_LINKS = 1000;
  function parseBatchLinks(text) {
    const out = { links: [], invalid: 0, duplicates: 0, truncated: 0 };
    // Teto de segurança: texto gigante não trava a interface.
    if (String(text == null ? '' : text).length > 2 * 1024 * 1024) {
      text = String(text).slice(0, 2 * 1024 * 1024);
      out.truncated++;
    }
    const seen = new Set();
    const tokens = String(text == null ? '' : text).split(/[\s,;]+/).filter(Boolean);
    for (const token of tokens) {
      const url = normalizeYouTubeUrl(token);
      if (!url) { out.invalid++; continue; }
      let id = '';
      try { id = extractVideoIdFromUrl(new URL(url)); } catch { id = ''; }
      const key = id ? 'v:' + id : 'u:' + url;
      if (seen.has(key)) { out.duplicates++; continue; }
      if (out.links.length >= MAX_LINKS) { out.truncated++; continue; }
      seen.add(key);
      out.links.push({ url, id, key });
    }
    return out;
  }

  return { isYouTubeHost, normalizeYouTubeUrl, extractVideoId, parseBatchLinks };
});
