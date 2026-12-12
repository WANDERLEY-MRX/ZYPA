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
  // ID de clip (youtube.com/clip/Ugkx…) é bem mais longo que o de vídeo;
  // o main (lib/security.js) já aceitava clip — o renderer recusava.
  const CLIP_ID = /^[A-Za-z0-9_-]{6,64}$/;
  // Zero-width space/BOM/word joiner colam dentro do link copiado de
  // alguns apps e quebravam o parser sem aparecer na tela.
  const INVISIBLE_RE = /[\u200b\ufeff\u2060\u00ad]/g;
  function stripInvisible(v) {
    return String(v == null ? '' : v).replace(INVISIBLE_RE, '');
  }

  function isYouTubeHost(host) {
    const h = String(host || '').toLowerCase().replace(/\.+$/, '');
    return BASES.some((b) => h === b || h.endsWith('.' + b));
  }

  function cleanToken(token) {
    let s = stripInvisible(String(token || '')).trim();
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
      const marker = segments.findIndex((s) => ['shorts', 'embed', 'live', 'v', 'clip'].includes(s));
      if (marker >= 0 && segments[marker + 1]) {
        const idRe = segments[marker] === 'clip' ? CLIP_ID : VIDEO_ID;
        if (idRe.test(segments[marker + 1])) return segments[marker + 1];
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
    // protocol-relative (//www.youtube.com/…) e sem esquema
    // (youtube.com/…, www.youtu.be/…) ganham https:// antes do parse.
    const withScheme = s.startsWith('//') ? 'https:' + s : s;
    try { u = new URL(withScheme); } catch {
      try { u = new URL('https://' + withScheme); } catch { return ''; }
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
    const rawText = stripInvisible(String(text == null ? '' : text));
    const urlCandidates = rawText.match(/(?<![\w.-])(?:https?:\/\/|\/\/)?(?:[\w-]{1,63}\.){0,4}(?:youtube\.com|youtu\.be|youtube-nocookie\.com)\/[^\s<>"',;]*/gi) || [];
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
  /**
   * Backoff do retry automático: 429/antibot/403 esperam bem mais (é o
   * YouTube pedindo calma — insistir rápido piora o bloqueio).
   * Jitter de até +25% dessincroniza tentativas; `rand` injetável p/ teste.
   * attempt 1,2… (tentativa que acabou de falhar).
   */
  function retryDelayMs(cls, attempt, rand) {
    const slow = cls === 'http429' || cls === 'antibot' || cls === 'http403';
    const base = slow ? [20000, 45000] : [5000, 15000];
    const ms = base[Math.min(Math.max(attempt, 1), base.length) - 1];
    const r = typeof rand === 'function' ? rand() : Math.random();
    return Math.round(ms * (1 + Math.max(0, Math.min(1, r)) * 0.25));
  }
  const MAX_AUTO_RETRIES = 2;
  const CIRCUIT_LIMIT = 3;
  const ITEM_PAUSE_MS = 1500;
  /**
   * Pausa entre itens da fila conforme o desfecho do anterior: sucesso
   * limpo mantém o ritmo; item que só passou com retry ou terminou em
   * erro transitório pede respiro maior antes do próximo (antibot/429
   * não se resolve martelando o item seguinte 1,5s depois).
   */
  function itemPauseMs(prev, rand) {
    const r = typeof rand === 'function' ? rand() : Math.random();
    const jitter = Math.round(Math.max(0, Math.min(1, r)) * 1000);
    if (prev && prev.transientError) return 8000 + jitter;
    if (prev && prev.retried) return 4000 + jitter;
    return ITEM_PAUSE_MS;
  }
  /** Decisão pura de retry: o renderer e o teste usam a mesma regra. */
  function retryDecision(code, attempt, rand) {
    const cls = classifyQueueError(code);
    const retry = cls.transient && attempt <= MAX_AUTO_RETRIES;
    return { ...cls, retry, delayMs: retry ? retryDelayMs(cls.class, attempt, rand) : 0 };
  }
  /**
   * Executa `task(attempt)` repetindo SÓ erro transitório, com backoff.
   * Permanente/cancelado sobe na hora. `sleep(ms)` pode resolver cedo
   * (cancelar); `shouldStop()` é conferido depois da espera e vira
   * CANCELED — cancelar durante o backoff nunca dispara outra tentativa.
   */
  async function withTransientRetry(task, opts) {
    const o = opts || {};
    const sleep = o.sleep || ((ms) => new Promise((res) => setTimeout(res, ms)));
    let attempt = 0;
    for (;;) {
      attempt++;
      try {
        return await task(attempt);
      } catch (e) {
        const d = retryDecision(e && e.code, attempt, o.rand);
        if (!d.retry) throw e;
        if (o.onRetry) o.onRetry({ attempt, delayMs: d.delayMs, class: d.class, error: e });
        await sleep(d.delayMs);
        if (o.shouldStop && o.shouldStop()) {
          throw { code: 'CANCELED', message: 'Cancelado.' };
        }
      }
    }
  }

  // ---------- título/nome antes de baixar (frente H) ----------
  /**
   * Limpa o título vindo do yt-dlp (JSON UTF-8 via main) p/ exibição:
   * NFC (acentos PT-BR compostos), sem controles nem U+FFFD, e repara o
   * mojibake clássico de UTF-8 lido como Latin-1 ("AÃ§Ã£o" -> "Ação")
   * só quando a redecodificação é válida e reduz os marcadores.
   */
  function cleanTitleText(raw) {
    let s = String(raw == null ? '' : raw).normalize('NFC');
    if (/[ÃÂ]/.test(s) && [...s].every((c) => c.codePointAt(0) <= 0xff)) {
      try {
        const bytes = Uint8Array.from([...s].map((c) => c.codePointAt(0)));
        const fixed = new TextDecoder('utf-8', { fatal: true }).decode(bytes).normalize('NFC');
        const markers = (x) => (x.match(/[ÃÂ]/g) || []).length;
        if (markers(fixed) < markers(s)) s = fixed;
      } catch { /* não era mojibake: mantém o original */ }
    }
    return s.replace(/[\u0000-\u001f\u007f\ufffd]/g, ' ').replace(/\s+/g, ' ').trim();
  }
  /** Mesmo saneamento do nome final (espelho do extractFilename do renderer). */
  function filenameFromTitle(title) {
    let s = cleanTitleText(title || 'zypa-video')
      .replace(/[<>:"/\\|?*%]/g, '').replace(/\s+/g, ' ').trim();
    s = Array.from(s.replace(/[. ]+$/g, '')).slice(0, 80).join('').trim() || 'zypa-video';
    if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(s)) s = '_' + s;
    return s;
  }
  /** Nome final previsto do item, com a extensão do formato escolhido. */
  function predictedFilename(title, mode) {
    return filenameFromTitle(title) + (mode === 'mp3' ? '.mp3' : '.mp4');
  }
  // Análise reaproveitável por até 30min: dentro disso, baixar NÃO analisa
  // de novo (metade das requisições por item); fora, reanalisa (gate de
  // live/tamanhos frescos). O download em si continua extraindo no yt-dlp.
  const ANALYSIS_REUSE_TTL_MS = 30 * 60 * 1000;
  function shouldReuseAnalysis(item, now) {
    if (!item || !item.info || !item.infoAt) return false;
    if (item.infoUrl && item.infoUrl !== item.url) return false;
    const age = (now == null ? Date.now() : now) - item.infoAt;
    return age >= 0 && age <= ANALYSIS_REUSE_TTL_MS;
  }
  // Busca de título em segundo plano: 1 por vez, espaçada, e para quando
  // o lote/download manual começa (o main só aceita uma análise por vez).
  const TITLE_FETCH_PAUSE_MS = 1200;
  /** Cooldown após erro transitório na busca de nome: não queima o lote. */
  function titleFetchCooldownMs(cls) {
    if (cls === 'http429' || cls === 'antibot' || cls === 'http403') return 30000;
    if (cls === 'network' || cls === 'extract') return 8000;
    return 0;
  }
  /**
   * Próximo item que precisa de nome, ou null. Só item na fila, sem
   * título e sem busca já feita/falhada nesta sessão; item restaurado
   * COM título não é rebuscado só p/ reaproveitar análise.
   */
  function nextTitleFetchItem(items, busy) {
    if (busy) return null;
    for (const item of items || []) {
      if (!item || item.status !== 'queued' || item._removing) continue;
      if (item.title) continue;
      if (item.titleState && item.titleState !== 'pending') continue;
      return item;
    }
    return null;
  }
  /** Rótulo do item sem título: estado claro, sem "Vídeo <id>" nem lixo. */
  function queueHeading(item) {
    const title = cleanTitleText(item && item.title);
    if (title) return title;
    if (item && item.status === 'queued') {
      return item.titleState === 'failed'
        ? 'Nome não carregado — tenta de novo ao baixar'
        : 'Buscando nome…';
    }
    if (item && item.id) return 'Vídeo ' + item.id;
    return (item && item.url) || '';
  }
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


  // ---------- QUALIDADE / CLIPBOARD (puro, testável) ----------
  /** Campo de qualidade visível por formato: MP3 só kbps, MP4 só resolução. */
  function visibleQualityField(mode) { return mode === 'mp3' ? 'mp3' : 'mp4'; }
  /** Menor qualidade de cada formato (pede confirmação na UI). */
  function isLowestQuality(mode, quality) {
    return mode === 'mp3' ? String(quality) === '64K' : String(quality) === '360';
  }
  /** Qualidade melhor sugerida ao trocar da menor. */
  function betterQuality(mode) { return mode === 'mp3' ? '192K' : '720'; }
  /**
   * Saneia texto vindo da área de transferência: só string de verdade,
   * nunca "[object Promise]"/"[object Object]"/"undefined"/"null".
   * Retorna '' quando não há texto aproveitável.
   */
  function sanitizeClipboardText(raw) {
    const s = typeof raw === 'string' ? stripInvisible(raw).trim() : '';
    if (!s) return '';
    if (/^\[object [A-Za-z]+\]$/.test(s) || s === 'undefined' || s === 'null') return '';
    return s;
  }


  /**
   * Natureza honesta da falha do Colar: 'empty' SÓ quando nada foi lido
   * em formato nenhum e o fallback também voltou vazio sem erro. Se há
   * formato presente, erro de leitura ou fallback negado, é
   * 'unreadable' — nunca dizer "está vazia" sem prova.
   */
  function pasteFailureKind(info) {
    const o = info && typeof info === 'object' ? info : {};
    if (o.text) return 'invalid';
    const formats = Array.isArray(o.formats) ? o.formats : [];
    const errors = Array.isArray(o.errors) ? o.errors : [];
    if (errors.length || formats.length || o.reason === 'read-error' ||
        o.reason === 'no-url' || o.fallbackError || o.errorCode) return 'unreadable';
    return 'empty';
  }

  /**
   * Diagnóstico copiável da falha do Colar: só metadados (versão,
   * motivo, fonte, formatos, tamanhos, caminho do log) — NUNCA o
   * conteúdo da área de transferência, mesmo se vier no objeto.
   */
  function buildPasteDiagnostic(info) {
    const o = info && typeof info === 'object' ? info : {};
    const clean = (v, max) => String(v == null ? '' : v)
      .replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, max || 120);
    const num = (v) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Math.floor(Number(v)) : 0);
    const formats = (Array.isArray(o.formats) ? o.formats : [])
      .filter((f) => typeof f === 'string').slice(0, 16).map((f) => clean(f, 60));
    const errors = (Array.isArray(o.errors) ? o.errors : [])
      .filter((e) => e && typeof e === 'object')
      .slice(0, 8)
      .map((e) => clean(e.format, 30) + ':' + clean(e.name, 40));
    const lengths = o.lengths && typeof o.lengths === 'object' ? o.lengths : {};
    const lines = [
      'ZYPA — diagnóstico do botão Colar',
      'versão: ' + (clean(o.version, 30) || '?'),
      'motivo: ' + (clean(o.kind || o.reason, 40) || '?'),
      'fonte lida: ' + (clean(o.source, 30) || 'nenhuma'),
      'formatos na área de transferência: ' + (formats.join(', ') || 'nenhum'),
      'tamanhos (texto/html/rtf): ' + num(lengths.text) + '/' + num(lengths.html) + '/' + num(lengths.rtf),
      'tentativas: ' + num(o.attempts),
      'cortado no limite: ' + (o.truncated ? 'sim' : 'não'),
      'fallback do navegador: ' + (clean(o.fallback, 60) || 'não usado'),
      'erros de leitura: ' + (errors.join(', ') || 'nenhum')
    ];
    if (o.errorCode) lines.push('código do erro: ' + clean(o.errorCode, 60));
    if (o.logPath) lines.push('log: ' + clean(o.logPath, 500));
    lines.push('(sem o conteúdo da área de transferência)');
    return lines.join('\n');
  }

  /**
   * Plano do botão Colar (mesma validação do Ctrl+V): decide o que fazer
   * com o texto real da área de transferência, sem tocar na UI.
   * empty/invalid = erro claro, campo intacto; single = link no campo;
   * batch = vários links p/ fila.
   */
  function planPaste(raw) {
    const text = sanitizeClipboardText(raw);
    if (!text) return { action: 'empty', url: '', parsed: null };
    const parsed = parseBatchLinks(text);
    if (parsed.links.length > 1) return { action: 'batch', url: '', parsed };
    if (parsed.links.length === 1) return { action: 'single', url: parsed.links[0].url, parsed };
    return { action: 'invalid', url: '', parsed };
  }

  return {
    isYouTubeHost, normalizeYouTubeUrl, extractVideoId, parseBatchLinks,
    isPlaylistOrChannelUrl, classifyQueueError, errorClassOf, retryDelayMs,
    circuitStep, MAX_LINKS, MAX_AUTO_RETRIES, CIRCUIT_LIMIT, ITEM_PAUSE_MS,
    itemPauseMs, retryDecision, withTransientRetry,
    cleanTitleText, filenameFromTitle, predictedFilename,
    shouldReuseAnalysis, ANALYSIS_REUSE_TTL_MS,
    nextTitleFetchItem, titleFetchCooldownMs, TITLE_FETCH_PAUSE_MS, queueHeading,
    visibleQualityField, isLowestQuality, betterQuality, sanitizeClipboardText, planPaste,
    stripInvisible, pasteFailureKind, buildPasteDiagnostic
  };
});
