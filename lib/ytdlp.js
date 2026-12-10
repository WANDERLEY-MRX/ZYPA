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
    return u.toString();
  } catch {
    return '';
  }
}

function buildAnalyzeArgs(url) {
  return [
    // 🔒 SEGURANÇA: sem config/plugins do ambiente (yt-dlp.conf pode trazer --exec)
    '--ignore-config', '--no-plugin-dirs',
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
  return [1080, 720, 480, 360].includes(h) ? String(h) : 'best';
}

function normalizeAudioQuality(q) {
  return /^(320|256|192|128|96|64)K$/.test(String(q || '')) ? String(q) : '192K';
}

function buildDownloadArgs({ url, mode, quality, audioQuality, filename, folder, ffmpegDir, full = true }) {
  const safe = sanitizeFilename(filename);
  // 🔒 SEGURANÇA: % da pasta escapado p/ não virar campo do template do yt-dlp
  const outTemplate = path.join(String(folder).replace(/%/g, '%%'), safe + '.%(ext)s');
  const base = [
    '--ignore-config', '--no-plugin-dirs',
    '--no-playlist',
    '--no-warnings',
    '--no-colors',
    '--newline',
    '--progress',
    '--no-mtime',
    '--windows-filenames',
    '--retries', '3',
    '--fragment-retries', '3',
    '--concurrent-fragments', '3',
    '--socket-timeout', '20',
    '--ffmpeg-location', ffmpegDir,
    '--print', 'after_move:ZYPA_FILE:%(filepath)s',
    '--progress-template', 'download:ZYPA_PROGRESS|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(progress.speed)s|%(progress.eta)s',
    '-o', outTemplate
  ];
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
  const f = q === 'best'
    ? 'bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/bv*+ba/b'
    : `bv*[ext=mp4][height<=${q}]+ba[ext=m4a]/b[ext=mp4][height<=${q}]/bv*[height<=${q}]+ba/b[height<=${q}]/b`;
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
  if (!Number.isFinite(n) || n < 0) return '—';
  const s = Math.round(n);
  if (s >= 3600) return Math.floor(s / 3600) + 'h' + String(Math.floor((s % 3600) / 60)).padStart(2, '0');
  const m = Math.floor(s / 60);
  const ss = s % 60;
  return m + ':' + String(ss).padStart(2, '0');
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
  const pct = total > 0 && Number.isFinite(done) ? Math.max(0, Math.min(100, (done / total) * 100)) : 0;
  return {
    pct: Math.round(pct * 10) / 10,
    speed: fmtSpeed(speed),
    eta: fmtEta(eta),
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
  const videos = list.filter((f) => f && f.vcodec && f.vcodec !== 'none' && f.height);
  const audios = list.filter((f) => f && (!f.vcodec || f.vcodec === 'none') && f.acodec && f.acodec !== 'none');
  const bestAudio = audios.slice().sort((a, b) => fsize(b) - fsize(a))[0];
  const audioBytes = bestAudio ? fsize(bestAudio) : 0;
  const combined = (v) => {
    const s = fsize(v);
    if (!s) return 0;
    const progressive = v.acodec && v.acodec !== 'none';
    return progressive ? s : s + audioBytes;
  };
  const sizes = {};
  const byHeight = videos.slice().sort((a, b) => (b.height - a.height) || (fsize(b) - fsize(a)));
  if (byHeight[0]) {
    const s = combined(byHeight[0]);
    if (s > 0) sizes.best = s;
  }
  for (const h of [2160, 1440, 1080, 720, 480, 360, 240, 144]) {
    const cands = byHeight.filter((v) => v.height <= h);
    if (!cands.length) continue;
    const s = combined(cands[0]);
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
  const heights = [...new Set(formats.filter((f) => f.height).map((f) => f.height))]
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
    hasFormats: formats.length > 0
  };
}

function parseDownloadError(log, code) {
  const lines = String(log || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const recent = lines.slice(-25).join('\n').toLowerCase();
  const tail = lines.slice(-10).join('\n').slice(0, 900);
  const withLog = (msg) => tail ? `${msg}\n\nDetalhes:\n${tail}` : msg;
  if (/\bage\b|confirm your age|age[ -]?restricted|age[ -]?gate|age verification/.test(recent)) {
    return withLog('Vídeo com restrição de idade/login. O ZYPA só baixa vídeos públicos.');
  }
  if (/sign in to confirm|not a bot|po token|sabr|nsig|player response/.test(recent)) {
    return withLog('O YouTube bloqueou este download (antibot). Atualize o yt-dlp e tente de novo.');
  }
  if (/private video|login required|\blog\s?in\b/.test(recent)) {
    return withLog('Vídeo privado ou que exige login. O ZYPA só baixa vídeos públicos.');
  }
  if (/drm protected|drm_protected|widevine/.test(recent)) {
    return withLog('Vídeo com proteção DRM. Não é possível baixar. Tente outro vídeo.');
  }
  if (/not available in|blocked in your country|blocked on copyright|copyright grounds|geoblock|geo-block|geo-restrict/.test(recent)) {
    return withLog('Vídeo bloqueado por região/direitos autorais. Tente outro vídeo.');
  }
  if (/video unavailable|404|removed|deleted|no longer/.test(recent)) {
    return withLog('Vídeo indisponível, removido ou link inválido. Confira o link.');
  }
  if (/premium users|members.only|join.*channel to|subscriber.only/.test(recent)) {
    return withLog('Conteúdo exclusivo para membros/assinantes. Tente outro vídeo público.');
  }
  if (/http error 403|forbidden/.test(recent)) {
    return withLog('Acesso negado pelo YouTube (403). Atualize o yt-dlp e aguarde 1 minuto.');
  }
  if (/http error 429|too many requests/.test(recent)) {
    return withLog('YouTube limitou as tentativas (429). Aguarde alguns minutos e tente de novo.');
  }
  if (/requested format is not available|format is not available|only images are available/.test(recent)) {
    return withLog('O formato pedido não existe neste vídeo. Tente qualidade Máxima ou MP3 192k.');
  }
  if (/unable to extract|unsupported url|no video formats found|no formats/.test(recent)) {
    return withLog('Não achei formatos neste link. Atualize o yt-dlp e confira o link.');
  }
  if (/ffprobe|ffmpeg not found|postprocess|merger|convert.*thumbnail|embedding/.test(recent)) {
    return withLog('Falha ao juntar/converter (ffmpeg). Tente MP3 192k ou 720p.');
  }
  if (/no space|no such file|permission denied|eacces|eperm/.test(recent)) {
    return withLog('Sem espaço ou sem permissão na pasta de destino. Escolha outra pasta.');
  }
  if (/network|timed out|econn|socket|10054/.test(recent)) {
    return withLog('Falha de rede durante o download. Verifique a internet e tente de novo.');
  }
  return withLog(`Falha no download (código ${code}). Tente outra qualidade ou MP3 192k.`);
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
  parseDownloadError
};
