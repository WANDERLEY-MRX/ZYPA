'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  buildAnalyzeArgs,
  buildDownloadArgs,
  normalizeQuality,
  normalizeAudioQuality,
  parseProgressLine,
  parseFileLine,
  estimateSizes,
  parseVideoInfo,
  parseDownloadError,
  safeThumbnail,
  fmtSpeed
} = require('../lib/ytdlp');

test('buildAnalyzeArgs usa flags seguras e fecha com --', () => {
  const args = buildAnalyzeArgs('https://youtu.be/abc');
  assert.ok(args.includes('--dump-single-json'));
  assert.ok(args.includes('--no-playlist'));
  assert.equal(args[args.length - 2], '--');
  assert.equal(args[args.length - 1], 'https://youtu.be/abc');
});

test('buildDownloadArgs MP3 inclui conversão e ffmpeg embutido', () => {
  const args = buildDownloadArgs({
    url: 'https://youtu.be/abc',
    mode: 'mp3',
    quality: 'best',
    audioQuality: '320K',
    filename: 'Ação: 100%',
    folder: 'C:\\Download',
    ffmpegDir: 'C:\\App\\bin',
    full: true
  });
  const line = args.join(' ');
  assert.match(line, /-x --audio-format mp3 --audio-quality 320K/);
  assert.match(line, /--embed-thumbnail/);
  assert.match(line, /--ffmpeg-location C:\\App\\bin/);
  assert.ok(line.includes('-o ' + require('path').join('C:\\Download', 'Ação 100.%(ext)s')));
  assert.equal(args[args.length - 2], '--');
  assert.equal(args[args.length - 1], 'https://youtu.be/abc');
});

test('buildDownloadArgs MP4 limita altura e mescla em mp4', () => {
  const args = buildDownloadArgs({
    url: 'https://youtu.be/abc',
    mode: 'mp4',
    quality: '720',
    audioQuality: '192K',
    filename: 'video',
    folder: 'C:\\Download',
    ffmpegDir: 'C:\\bin',
    full: true
  });
  const line = args.join(' ');
  assert.match(line, /height<=720/);
  assert.match(line, /--merge-output-format mp4/);
  assert.match(line, /--embed-thumbnail/);
});

test('normalizeQuality e normalizeAudioQuality caem no padrão', () => {
  assert.equal(normalizeQuality('1080'), '1080');
  assert.equal(normalizeQuality('2160'), '2160'); // teto é teto (1.7.4)
  assert.equal(normalizeQuality('x'), 'best');
  assert.equal(normalizeAudioQuality('128K'), '128K');
  assert.equal(normalizeAudioQuality('999K'), '192K');
});

test('parseProgressLine interpreta a linha do yt-dlp', () => {
  const p = parseProgressLine('ZYPA_PROGRESS|500|1000|0|1048576|30');
  assert.equal(p.pct, 50);
  assert.equal(p.speed, '1,0 MB/s');
  assert.equal(p.eta, 'faltam 30s');
  assert.equal(p.downloaded, 500);
  assert.equal(p.total, 1000);
  assert.equal(parseProgressLine('sem progresso'), null);
  assert.equal(parseProgressLine('ZYPA_PROGRESS|0|0|2000|0|0').pct, 0);
});

test('parseProgressLine usa estimativa quando total é desconhecido', () => {
  const p = parseProgressLine('ZYPA_PROGRESS|100|NA|400|NA|NA');
  assert.equal(p.total, 400);
  assert.equal(p.pct, 25);
  assert.equal(p.speed, '—');
});

test('parseFileLine extrai o caminho final', () => {
  assert.equal(parseFileLine('ZYPA_FILE:C:\\Download\\video.mp4'), 'C:\\Download\\video.mp4');
  assert.equal(parseFileLine('nada'), '');
});

test('estimateSizes combina vídeo + melhor áudio', () => {
  const { sizes, audioBytes } = estimateSizes([
    { vcodec: 'avc1', acodec: 'none', height: 1080, filesize: 1000 },
    { vcodec: 'avc1', acodec: 'none', height: 720, filesize: 600 },
    { vcodec: 'avc1', acodec: 'mp4a', height: 360, filesize: 300 },
    { vcodec: 'none', acodec: 'mp4a', filesize: 100 }
  ], 60);
  assert.equal(audioBytes, 100);
  assert.equal(sizes.best, 1100);
  assert.equal(sizes['1080'], 1100);
  assert.equal(sizes['720'], 700);
  assert.equal(sizes['360'], 300);
});

test('safeThumbnail só aceita hosts do YouTube', () => {
  assert.match(safeThumbnail('https://i.ytimg.com/vi/abc/hq.jpg'), /i\.ytimg\.com/);
  assert.equal(safeThumbnail('https://evil.com/x.jpg'), '');
  assert.equal(safeThumbnail('http://i.ytimg.com/x.jpg'), '');
  assert.equal(safeThumbnail(''), '');
});

test('parseVideoInfo normaliza dados e limita campos', () => {
  const info = parseVideoInfo({
    id: 'abc',
    title: 'Título',
    channel: 'Canal',
    duration: 120,
    view_count: 1500000,
    thumbnail: 'https://i.ytimg.com/vi/abc/hq.jpg',
    formats: [
      { vcodec: 'avc1', acodec: 'none', height: 1080, filesize: 1000 },
      { vcodec: 'none', acodec: 'mp4a', filesize: 100 }
    ]
  });
  assert.equal(info.title, 'Título');
  assert.equal(info.viewCount, 1500000);
  assert.deepEqual(info.qualities, [{ label: '1080p', height: 1080 }]);
  assert.equal(info.hasFormats, true);
  assert.equal(info.sizes.best, 1100);
  assert.throws(() => parseVideoInfo(null), /dados inválidos/i);
});

test('parseDownloadError traduz erros comuns', () => {
  assert.match(parseDownloadError('ERROR: Sign in to confirm you are not a bot', 1), /antibot/i);
  assert.match(parseDownloadError('Private video', 1), /privado/i);
  assert.match(parseDownloadError('HTTP Error 429: Too Many Requests', 1), /429/i);
  assert.match(parseDownloadError('Requested format is not available', 1), /formato pedido/i);
  assert.match(parseDownloadError('algo desconhecido', 7), /código 7/);
});

test('fmtSpeed formata unidades', () => {
  assert.equal(fmtSpeed(1048576), '1,0 MB/s');
  assert.equal(fmtSpeed(2048), '2 KB/s');
  assert.equal(fmtSpeed(0), '—');
});
