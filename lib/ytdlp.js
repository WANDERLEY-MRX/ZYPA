'use strict';

const path = require('path');
const { sanitizeFilename } = require('./security');
const { AppError } = require('./errors');

const THUMB_HOSTS = ['i.ytimg.com', 'img.youtube.com', 'yt3.ggpht.com'];

function safeThumbnail(raw) {
  try {
    const u = new URL(String(raw || ''));
    if (u.protocol !== 'https:') return '';
    const h = u.hostname.toLowerCase();
    if (!THUMB_HOSTS.includes(h)) return '';
    // Sem credenciais/porta/query: miniatura não precisa de nada disso
    // e URL com user:pass vazaria para a tela/log (blindagem 2026-12-17).
    u.username = '';
    u.password = '';
    u.port = '';
    u.search = '';
    u.hash = '';
    return u.toString();
  } catch {
    return '';
  }
}

function buildAnalyzeArgs(url) {
  return [
    // 🔒 SEGURANÇA: sem config/plugins do ambiente (yt-dlp.conf pode trazer --exec)
    '--ignore-config', '--no-plugin-dirs', '--no-cache-dir',
    '--dump-single-json',
    '--no-playlist',
    '--no-warnings',
    '--no-progress',
    '--no-colors',
    '--socket-timeout', '15',
    '--retries', '2',
    '--', url
  ];
}

function normalizeQuality(quality) {
  if (quality === 'best') return 'best';
  const h = parseInt(quality, 10);
  return [2160, 1440, 1080, 720, 480, 360].includes(h) ? String(h) : 'best';
}

function normalizeAudioQuality(q) {
  return /^(320|256|192|128|96|64)K$/.test(String(q || '')) ? String(q) : '192K';
}

function formatSelector(q) {
  // Lado menor manda: vertical 720x1280 é "720p" (width<=720), paisagem
  // 1280x720 também (height<=720). aspect_ratio separa os dois casos.
  // avc1 primeiro: ext=mp4 sozinho pode vir AV1/VP9 incompatível.
  if (q === 'best') {
    return 'bv*[ext=mp4][vcodec^=avc1]+ba[ext=m4a]/bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4][vcodec^=avc1]/b[ext=mp4]/bv*+ba/b';
  }
  const v = (extra) => `bv*${extra}[aspect_ratio<1][width<=${q}]`;
  const h = (extra) => `bv*${extra}[height<=${q}]`;
  return [
    `${v('[ext=mp4][vcodec^=avc1]')}+ba[ext=m4a]`,
    `${h('[ext=mp4][vcodec^=avc1]')}+ba[ext=m4a]`,
    `${v('[ext=mp4]')}+ba[ext=m4a]`,
    `${h('[ext=mp4]')}+ba[ext=m4a]`,
    `b[ext=mp4][aspect_ratio<1][width<=${q}]`,
    `b[ext=mp4][height<=${q}]`,
    `${v('')}+ba`,
    `${h('')}+ba`,
    `b[aspect_ratio<1][width<=${q}]`,
    `b[height<=${q}]`
    // sem "/b" final: qualidade pedida é teto de verdade, não sugestão
  ].join('/');
}

function buildDownloadArgs({ url, mode, quality, audioQuality, filename, folder, ffmpegDir, full = true, maxFilesizeBytes = 0 }) {
  const safe = sanitizeFilename(filename);
  // 🔒 SEGURANÇA: % da pasta escapado p/ não virar campo do template do yt-dlp
  const outTemplate = path.join(String(folder).replace(/%/g, '%%'), safe + '.%(ext)s');
  const base = [
    '--ignore-config', '--no-plugin-dirs', '--no-cache-dir',
    '--no-playlist',
    '--no-warnings',
    '--no-colors',
    '--newline',
    '--progress',
    '--no-mtime',
    '--windows-filenames',
    // nunca sobrescreve arquivo existente (colisão vira sufixo no main)
    '--no-overwrites',
    // live em andamento não vira gravação sem fim (gate principal é na análise)
    '--match-filter', '!is_live',
    '--retries', '3',
    '--fragment-retries', '3',
    '--concurrent-fragments', '3',
    '--socket-timeout', '20',
    '--ffmpeg-location', ffmpegDir,
    '--print', 'after_move:ZYPA_FILE:%(filepath)s',
    '--progress-template', 'download:ZYPA_PROGRESS|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(progress.speed)s|%(progress.eta)s',
    '-o', outTemplate
  ];
  const cap = Math.floor(Number(maxFilesizeBytes) || 0);
  if (cap > 0) base.push('--max-filesize', String(cap));
  if (mode === 'mp3') {
    const q = normalizeAudioQuality(audioQuality);
    const post = full ? ['--embed-thumbnail', '--add-metadata'] : [];
    return [
      '-x', '--audio-format', 'mp3', '--audio-quality', q,
      ...post,
      ...base,
      '--', url
    ];
  }
  const q = normalizeQuality(quality);
  const f = formatSelector(q);
  const post = full
    ? ['--merge-output-format', 'mp4', '--remux-video', 'mp4', '--embed-thumbnail', '--add-metadata']
    : ['--merge-output-format', 'mp4'];
  return ['-f', f, ...post, ...base, '--', url];
}

function fmtSpeed(bytesPerSec) {
  const n = Number(bytesPerSec);
  if (!Number.isFinite(n) || n <= 0) return '—';
  if (n >= 1048576) return (n / 1048576).toFixed(1).replace('.', ',') + ' MB/s';
  if (n >= 1024) return Math.round(n / 1024) + ' KB/s';
  return Math.round(n) + ' B/s';
}

function fmtEta(sec) {
  const n = Number(sec);
  if (!Number.isFinite(n) || n < 0) return 'calculando…';
  const s = Math.round(n);
  if (s < 60) return 'faltam ' + s + 's';
  if (s < 3600) return 'faltam ' + Math.floor(s / 60) + 'min ' + String(s % 60).padStart(2, '0') + 's';
  return 'faltam ' + Math.floor(s / 3600) + 'h' + String(Math.floor((s % 3600) / 60)).padStart(2, '0') + 'min';
}

function parseProgressLine(line) {
  const s = String(line || '');
  const idx = s.indexOf('ZYPA_PROGRESS|');
  if (idx < 0) return null;
  const parts = s.slice(idx + 'ZYPA_PROGRESS|'.length).trim().split('|');
  const done = parseInt(parts[0], 10);
  const totalRaw = parseInt(parts[1], 10);
  const estimate = parseInt(parts[2], 10);
  const speed = parseInt(parts[3], 10);
  const eta = parseInt(parts[4], 10);
  const total = Number.isFinite(totalRaw) && totalRaw > 0 ? totalRaw : (Number.isFinite(estimate) && estimate > 0 ? estimate : 0);
  // ETA de verdade: sem eta do yt-dlp, calcula de (restante / velocidade)
  const etaSec = Number.isFinite(eta) && eta >= 0 ? eta
    : (total > 0 && Number.isFinite(done) && Number.isFinite(speed) && speed > 0
      ? Math.max(0, (total - done) / speed) : NaN);
  const pct = total > 0 && Number.isFinite(done) ? Math.max(0, Math.min(100, (done / total) * 100)) : 0;
  return {
    pct: Math.round(pct * 10) / 10,
    speed: fmtSpeed(speed),
    eta: fmtEta(etaSec),
    status: 'baixando',
    downloaded: Number.isFinite(done) ? done : 0,
    total
  };
}

function parseFileLine(line) {
  const s = String(line || '');
  const idx = s.indexOf('ZYPA_FILE:');
  if (idx < 0) return '';
  return s.slice(idx + 'ZYPA_FILE:'.length).trim();
}

/** Estima o tamanho final (bytes) por qualidade a partir dos formatos do yt-dlp. */
function estimateSizes(formats, duration) {
  const list = Array.isArray(formats) ? formats : [];
  const fsize = (f) => {
    if (!f) return 0;
    if (Number.isFinite(f.filesize) && f.filesize > 0) return f.filesize;
    if (Number.isFinite(f.filesize_approx) && f.filesize_approx > 0) return f.filesize_approx;
    if (f.tbr && duration) return Math.round((f.tbr * 1000) / 8 * duration);
    return 0;
  };
  const shortSide = (f) => Math.min(f.width || f.height, f.height || f.width) || 0;
  const videos = list.filter((f) => f && f.vcodec && f.vcodec !== 'none' && f.height);
  const audios = list.filter((f) => f && (!f.vcodec || f.vcodec === 'none') && f.acodec && f.acodec !== 'none');
  // Áudio como o seletor pede: ba[ext=m4a] primeiro, senão o melhor ba.
  const audioRank = (f) => (String(f.ext || '').toLowerCase() === 'm4a' ? 0 : 1);
  const bestAudio = audios.slice().sort((a, b) =>
    (audioRank(a) - audioRank(b)) || (fsize(b) - fsize(a)))[0];
  const audioBytes = bestAudio ? fsize(bestAudio) : 0;
  const combined = (v) => {
    const s = fsize(v);
    if (!s) return 0;
    const progressive = v.acodec && v.acodec !== 'none';
    return progressive ? s : s + audioBytes;
  };
  // Mesma preferência do formatSelector: mp4+avc1, depois mp4, depois
  // qualquer um — estimar pelo maior arquivo (VP9 2160) divergia do que
  // realmente baixa (avc1 mp4) e assustava/enganava no espaço em disco.
  const tier = (f) => {
    const mp4 = String(f.ext || '').toLowerCase() === 'mp4';
    const avc = /^avc1/i.test(String(f.vcodec || ''));
    if (mp4 && avc) return 0;
    if (mp4) return 1;
    return 2;
  };
  const pick = (cands) => cands.slice().sort((a, b) =>
    (tier(a) - tier(b)) || (shortSide(b) - shortSide(a)) || (fsize(b) - fsize(a)))[0];
  const sizes = {};
  if (videos.length) {
    const s = combined(pick(videos));
    if (s > 0) sizes.best = s;
  }
  for (const h of [2160, 1440, 1080, 720, 480, 360, 240, 144]) {
    const cands = videos.filter((v) => shortSide(v) <= h);
    if (!cands.length) continue;
    const s = combined(pick(cands));
    if (s > 0) sizes[String(h)] = s;
  }
  return { sizes, audioBytes };
}

function parseVideoInfo(info) {
  if (!info || typeof info !== 'object' || Array.isArray(info)) {
    throw new AppError('INVALID_INFO', 'O YouTube devolveu dados inválidos. Tente novamente.');
  }
  const formats = Array.isArray(info.formats)
    ? info.formats.filter((f) => f && (f.vcodec !== 'none' || f.acodec !== 'none'))
    : [];
  const heights = [...new Set(formats.filter((f) => f.height && f.vcodec && f.vcodec !== 'none')
    .map((f) => Math.min(f.width || f.height, f.height)))]
    .filter((h) => Number.isFinite(h) && h > 0)
    .sort((a, b) => b - a);
  const { sizes, audioBytes } = estimateSizes(formats, Number(info.duration) || 0);
  return {
    id: typeof info.id === 'string' ? info.id.slice(0, 32) : '',
    title: typeof info.title === 'string' ? info.title.slice(0, 300) : 'Sem título',
    channel: typeof (info.channel || info.uploader) === 'string' ? String(info.channel || info.uploader).slice(0, 160) : '—',
    duration: Number(info.duration) || 0,
    viewCount: Number(info.view_count) || 0,
    thumbnail: safeThumbnail(info.thumbnail),
    qualities: heights.map((h) => ({ label: h + 'p', height: h })),
    sizes,
    audioBytes,
    hasFormats: formats.length > 0,
    // gate live/premiere/playlist (onda-01/core-04)
    isLive: info.is_live === true || info.live_status === 'is_live',
    isUpcoming: info.live_status === 'is_upcoming',
    liveStatus: typeof info.live_status === 'string' ? info.live_status.slice(0, 32) : '',
    isPlaylist: info._type === 'playlist' || Array.isArray(info.entries)
  };
}

/**
 * Classificação de erro do yt-dlp (F-06).
 * Só linhas ERROR: (ou, sem elas, linhas que não são progresso/título)
 * entram nas regex — título de vídeo não vira diagnóstico.
 * Retorna classe estável p/ retry/circuit breaker decidirem sem reler texto.
 */
const ERROR_CLASSES = [
  // [classe, regex, mensagem, {transient, systemic, permanent, suggestUpdate}]
  ['live', /is live|live stream|live event|premieres in|premiere|upcoming|scheduled to begin|does not pass filter|match-filter/,
    'É live ou estreia. Baixo quando virar vídeo.', { permanent: true }],
  ['age', /confirm your age|age[ -]?restricted|age[ -]?gate|age verification|inappropriate for some users/,
    'Vídeo com restrição de idade/login. O ZYPA só baixa vídeos públicos.', { permanent: true }],
  ['antibot', /sign in to confirm|not a bot|po token|sabr|nsig|player response|failed to extract any player response/,
    'O YouTube bloqueou este download (antibot). Atualize o yt-dlp e tente de novo.',
    { transient: true, systemic: true, suggestUpdate: true }],
  ['private', /private video|login required|this video is private|members-only content.*sign in/,
    'Vídeo privado ou que exige login. O ZYPA só baixa vídeos públicos.', { permanent: true }],
  ['drm', /drm protected|drm_protected|widevine|drm/,
    'Vídeo com proteção DRM. Não é possível baixar. Tente outro vídeo.', { permanent: true }],
  ['geo', /not available in your country|blocked in your country|blocked on copyright|copyright grounds|geoblock|geo-block|geo-restrict|uploader has not made this video available/,
    'Vídeo bloqueado por região/direitos autorais. Tente outro vídeo.', { permanent: true }],
  ['members', /premium users|members.only|join.*channel to|subscriber.only|exclusive.*members/,
    'Conteúdo exclusivo para membros/assinantes. Tente outro vídeo público.', { permanent: true }],
  ['unavailable', /video unavailable|http error 404|this video has been removed|video has been deleted|no longer available|account.*terminated/,
    'Vídeo indisponível, removido ou link inválido. Confira o link.', { permanent: true }],
  ['http429', /http error 429|too many requests|rate.?limit/,
    'YouTube limitou as tentativas (429). Aguarde alguns minutos e tente de novo.',
    { transient: true, systemic: true }],
  ['http403', /http error 403|\b403\b.*forbidden|forbidden/,
    'Acesso negado pelo YouTube (403). Atualize o yt-dlp e aguarde 1 minuto.',
    { transient: true, systemic: true, suggestUpdate: true }],
  ['format', /requested format is not available|format is not available|only images are available/,
    'O formato pedido não existe neste vídeo. Tente qualidade Máxima ou MP3 192k.', { permanent: true }],
  ['file-in-use', /winerror 32|being used by another process|arquivo.*em uso|process cannot access the file|resource busy|text file busy/,
    'O arquivo de destino está aberto/em uso em outro programa. Feche-o e tente de novo.',
    { transient: true, systemic: true }],
  ['path-too-long', /winerror 206|filename too long|file name too long|path too long|name too long|os error 36/,
    'Caminho longo demais pro Windows. Pasta mais curta ou nome menor.',
    { permanent: true, systemic: true }],
  ['disk-space', /no space left|not enough space|disk full|winerror 112|errno 28/,
    'Sem espaço no disco de destino. Libere espaço ou escolha outra pasta.',
    { systemic: true }],
  ['permission', /permission denied|eacces|eperm|winerror 5|access is denied|read-only file system/,
    'Sem permissão para gravar na pasta de destino. Escolha outra pasta.',
    { systemic: true }],
  ['ffmpeg', /ffprobe|ffmpeg not found|postprocess|merger|convert.*thumbnail|embedding|error opening input/,
    'Falha ao juntar/converter (ffmpeg). Tente MP3 192k ou 720p.', {}],
  ['extract', /unable to extract|unsupported url|no video formats found|no formats found|nsig extraction failed/,
    'Não achei formatos neste link. Atualize o yt-dlp e confira o link.',
    { transient: true, systemic: true, suggestUpdate: true }],
  ['network', /network|timed out|timeout|econn|socket|10054|10053|connection reset|connection aborted|temporary failure in name resolution|getaddrinfo|ssl|eof occurred|remote end closed/,
    'Falha de rede durante o download. Verifique a internet e tente de novo.',
    { transient: true, systemic: true }],
  ['file-too-large', /file is larger than max-filesize|larger than.*max-filesize|exceeds.*max-filesize/,
    'Não cabe no destino. Libera espaço ou baixa em qualidade menor.',
    { permanent: true, systemic: true }]
];

function errorLinesOf(log) {
  const lines = String(log || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const errors = lines.filter((l) => /(^|\s)ERROR:/i.test(l) || /^ERROR\b/i.test(l));
  if (errors.length) return { lines, scope: errors.join('\n').toLowerCase() };
  // Sem ERROR:: ignora progresso/destino/título solto conhecido do yt-dlp.
  const rest = lines.filter((l) =>
    !/^\[download\]/i.test(l) && !/^\[merger\]/i.test(l) &&
    !/^destination:/i.test(l) && !/^ZYPA_/i.test(l) &&
    !/^\[info\]/i.test(l) && !/^downloading\b/i.test(l));
  return { lines, scope: rest.slice(-25).join('\n').toLowerCase() };
}

// Detalhe cru do yt-dlp pode trazer caminho local (com nome de usuário),
// URL com parâmetros de rastreio e tokens. details vai sanitizado e a
// message exibida é só a explicação em PT-BR, sem o rabo cru.
function sanitizeErrorDetails(text) {
  let t = String(text || '');
  t = t.replace(/https?:\/\/[^\s"'<>]+/g, (m) => {
    try { return new URL(m).origin; } catch { return '[url]'; }
  });
  t = t.replace(/(?<![A-Za-z])[A-Za-z]:[\\/][^\s"'<>]*/g, '[caminho]');
  t = t.replace(/(?<![\w:])[\\/]{2}[^\s"'<>]+/g, '[caminho]');
  t = t.replace(/(?<![\w])\/(?:home|Users|root)\/[^\s"'<>]*/g, '[caminho]');
  t = t.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 [redacted]');
  t = t.replace(/\b(authorization|cookie|x-api-key|api[_-]?key|access[_-]?token|password|secret|token)\b(\s*[:=]\s*)([^\s"',;]+)/gi, '$1$2[redacted]');
  t = t.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ');
  return t.slice(0, 900);
}

function classifyDownloadError(log, code) {
  const { lines, scope } = errorLinesOf(log);
  const tail = sanitizeErrorDetails(lines.slice(-10).join('\n'));
  for (const [cls, re, message, flags] of ERROR_CLASSES) {
    if (re.test(scope)) {
      return {
        class: cls,
        message,
        details: tail,
        transient: !!flags.transient,
        systemic: !!flags.systemic,
        permanent: !!flags.permanent,
        suggestUpdate: !!flags.suggestUpdate
      };
    }
  }
  const message = `Falha no download (código ${code}). Tente outra qualidade ou MP3 192k.`;
  return {
    class: 'unknown',
    message,
    details: tail,
    transient: false, systemic: false, permanent: false, suggestUpdate: true
  };
}

function parseDownloadError(log, code) {
  return classifyDownloadError(log, code).message;
}

/** Remove surrogates órfãos (corte UTF-16 no meio de emoji etc.). */
function cleanLoneSurrogates(s) {
  return String(s == null ? '' : s)
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/g, '')
    .replace(/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '');
}

/** Corta por code point (nunca parte emoji/par substituto). */
function cutCodePoints(s, max) {
  const arr = Array.from(cleanLoneSurrogates(s));
  return arr.length <= max ? arr.join('') : arr.slice(0, max).join('').replace(/[. ]+$/g, '').trim();
}

/**
 * Encolhe o nome base p/ o caminho final caber (Windows ~260, margem p/
 * sufixo " (999)", extensão e ".part"). Retorna '' se nem nome mínimo cabe.
 */
function fitBaseName(folder, base, ext, maxPath = 240) {
  const clean = cleanLoneSurrogates(base).trim() || 'zypa-video';
  const overhead = String(folder || '').length + 1 + String(ext || '').length + 1 + 6 + 5;
  const room = maxPath - overhead;
  if (room < 8) return '';
  // Mede em unidades UTF-16 (como o Windows conta o caminho): emoji = 2.
  let out = '';
  for (const ch of clean) {
    if (out.length + ch.length > Math.min(120, room)) break;
    out += ch;
  }
  return out.replace(/[. ]+$/g, '').trim() || 'zypa-video';
}

const FINAL_EXTS = ['.mp4', '.mp3', '.m4a', '.webm', '.mkv',
  '.webp', '.jpg', '.jpeg', '.png', '.ytdl']; // capa/intermediários também reservam o nome

// 🔒 A3: o que pode ser aceito como arquivo do download, por modo.
// Capa (.webp/.jpg/.png) e intermediário (.ytdl) NUNCA são o resultado —
// antes um MP3 podia "concluir" com a capa. Extensões de mídia do modo
// errado também não (MP4 não conclui com .m4a, MP3 não conclui com
// .mp4/.mkv). Container conversível do modo certo (.m4a/.webm no MP3,
// .mkv/.webm no MP4) continua aceito aqui porque o main converte de
// verdade p/ .mp3/.mp4 (ensureFinalExtension) e avisa se não conseguir
// — nunca é sucesso silencioso com a extensão errada.
const MEDIA_EXTS_BY_MODE = {
  mp3: ['.mp3', '.m4a', '.webm'],
  mp4: ['.mp4', '.mkv', '.webm']
};
const MEDIA_EXTS = ['.mp4', '.mp3', '.m4a', '.webm', '.mkv'];

function allowedFinalExts(mode) {
  return MEDIA_EXTS_BY_MODE[mode] || MEDIA_EXTS;
}

/**
 * Nome livre no disco: base, base (1), base (2)… considerando qualquer
 * extensão final e .part. `exists(name)` injetável p/ teste; no main usa
 * lstat (symlink quebrado também conta como ocupado).
 */
const UNIQUE_EXTS = [...FINAL_EXTS, '.mpeg', '.mov', '.ts', '.opus', '.ogg', '.wav', '.flac'];
function uniqueBaseName(base, exists) {
  const taken = (name) =>
    exists(name + '.part') || exists(name + '.ytdl') ||
    UNIQUE_EXTS.some((e) => exists(name + e) || exists(name + e + '.part'));
  if (!taken(base)) return base;
  for (let i = 1; i <= 999; i++) {
    const cand = `${base} (${i})`;
    if (!taken(cand)) return cand;
  }
  return `${base} (${Date.now()})`;
}

/**
 * Valida o arquivo final (F-07/CORE-03): só aceita arquivo regular novo/
 * modificado nesta tentativa, dentro da pasta (realpath), sem symlink,
 * tamanho > 0 e diferente do retrato pré-download (homônimo velho/plantado
 * não vira sucesso). fsImpl injetável p/ teste.
 */
function validateDownloadedFile({ candidate, folder, base, mode, startedAt = 0, preExisting = null }, fsImpl) {
  const fs = fsImpl || require('fs');
  const allowed = allowedFinalExts(mode);
  const check = (p) => {
    try {
      const lst = fs.lstatSync(p);
      if (lst.isSymbolicLink() || !lst.isFile()) return '';
      const realFolder = fs.realpathSync(folder);
      const real = fs.realpathSync(p);
      const rel = path.relative(realFolder, real);
      if (!rel || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) return '';
      const name = path.basename(real);
      if (!name.startsWith(base + '.')) return '';
      if (!allowed.includes(path.extname(name).toLowerCase())) return '';
      const st = fs.statSync(real);
      if (!st.isFile() || st.size <= 0) return '';
      if (startedAt && st.mtimeMs < startedAt - 2000) return '';
      if (preExisting && preExisting.has(real)) {
        const before = preExisting.get(real);
        if (before && before.size === st.size && before.mtimeMs === st.mtimeMs) return '';
      }
      return real;
    } catch {
      return '';
    }
  };
  const exact = mode === 'mp3' ? '.mp3' : mode === 'mp4' ? '.mp4' : '';
  let candidateOk = '';
  if (candidate) {
    candidateOk = check(candidate);
    if (candidateOk && (!exact || path.extname(candidateOk).toLowerCase() === exact)) {
      return candidateOk;
    }
  }
  // fallback: varre a pasta com a MESMA validação (nada de existsSync cru).
  // Extensão exata do modo (.mp3/.mp4) vence container conversível, mesmo
  // que o conversível seja mais novo — capa nova nunca entra na lista.
  try {
    const found = fs.readdirSync(folder)
      .filter((n) => n.startsWith(base + '.') && allowed.includes(path.extname(n).toLowerCase()))
      .map((n) => path.join(folder, n))
      .map(check)
      .filter(Boolean);
    found.sort((a, b) => {
      const ea = path.extname(a).toLowerCase() === exact ? 0 : 1;
      const eb = path.extname(b).toLowerCase() === exact ? 0 : 1;
      return (ea - eb) || (fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
    });
    return found[0] || candidateOk || '';
  } catch {
    return candidateOk || '';
  }
}

/** Retrato dos homônimos pré-existentes (path real -> {size, mtimeMs}). */
function snapshotHomonyms(folder, base, fsImpl) {
  const fs = fsImpl || require('fs');
  const map = new Map();
  try {
    for (const n of fs.readdirSync(folder)) {
      if (!n.startsWith(base + '.')) continue;
      try {
        const p = path.join(folder, n);
        const st = fs.statSync(p);
        map.set(fs.realpathSync(p), { size: st.size, mtimeMs: st.mtimeMs });
      } catch {}
    }
  } catch {}
  return map;
}

/**
 * Progresso por fase (F-08): Destination não é 99%; MP4 = vídeo (0-85) +
 * áudio (85-95) + conversão (96-99); MP3 = download (0-92) + conversão.
 * Monotônico dentro da tentativa.
 */
function createProgressTracker(mode) {
  const isMp3 = mode === 'mp3';
  let stream = 0; // quantos Destination distintos já vistos
  let last = 0;
  let converting = false;
  const destinations = new Set();
  const emit = (pct, status, speed = '—', eta = '—') => {
    const v = Math.max(last, Math.min(99, Math.round(pct * 10) / 10));
    last = v;
    return { pct: v, speed, eta, status };
  };
  return {
    onLine(line) {
      const t = String(line || '');
      if (/\[download\]\s+Destination:/i.test(t) || /^Destination:/i.test(t)) {
        // Retry interno do yt-dlp repete o MESMO Destination: não é o
        // stream de áudio — contar de novo jogava o progresso para 85%
        // e ele ficava preso lá. Só destino novo avança a fase.
        const dest = t.replace(/^.*?Destination:\s*/i, '').trim().toLowerCase();
        if (dest && destinations.has(dest)) return emit(last, 'baixando');
        if (dest) destinations.add(dest);
        stream++;
        return emit(stream <= 1 ? 0 : (isMp3 ? 92 : 85), 'baixando');
      }
      if (/\[download\]\s+(Retrying|retrying)|fragment.*retry/i.test(t)) {
        return emit(last, 'baixando');
      }
      if (/\[Merger\]|Post-process|Embedding|Adding metadata|ExtractAudio|Deleting original file/i.test(t)) {
        converting = true;
        return emit(Math.max(last, isMp3 ? 94 : 96), 'convertendo');
      }
      return null;
    },
    onProgress(p) {
      if (!p) return null;
      const raw = Math.max(0, Math.min(100, p.pct || 0));
      let scaled;
      if (isMp3) scaled = raw * 0.92;
      else if (stream <= 1) scaled = raw * 0.85;
      else scaled = 85 + raw * 0.10;
      if (converting) scaled = Math.max(scaled, isMp3 ? 94 : 96);
      return emit(scaled, converting ? 'convertendo' : 'baixando', p.speed, p.eta);
    },
    get pct() { return last; }
  };
}

module.exports = {
  safeThumbnail,
  buildAnalyzeArgs,
  buildDownloadArgs,
  normalizeQuality,
  normalizeAudioQuality,
  fmtSpeed,
  fmtEta,
  parseProgressLine,
  parseFileLine,
  estimateSizes,
  parseVideoInfo,
  parseDownloadError,
  classifyDownloadError,
  cleanLoneSurrogates,
  cutCodePoints,
  fitBaseName,
  uniqueBaseName,
  validateDownloadedFile,
  snapshotHomonyms,
  createProgressTracker,
  formatSelector,
  sanitizeErrorDetails,
  FINAL_EXTS
};
