'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const y = require('../lib/ytdlp');

// F-06: classificação só por linhas ERROR: — título não vira diagnóstico
test('b: título com "private" não mascara erro de rede real', () => {
  const log = [
    '[download] Destination: Private video song - live version.mp4',
    'ERROR: [youtube] abc: Unable to download webpage: <urlopen error timed out>'
  ].join('\n');
  const c = y.classifyDownloadError(log, 1);
  assert.equal(c.class, 'network');
  assert.equal(c.transient, true);
  assert.equal(c.systemic, true);
});

test('b: classes transitórias x permanentes', () => {
  assert.equal(y.classifyDownloadError('ERROR: HTTP Error 403: Forbidden', 1).transient, true);
  assert.equal(y.classifyDownloadError('ERROR: HTTP Error 429: Too Many Requests', 1).class, 'http429');
  assert.equal(y.classifyDownloadError('ERROR: Sign in to confirm you are not a bot', 1).class, 'antibot');
  const priv = y.classifyDownloadError('ERROR: Private video', 1);
  assert.equal(priv.permanent, true);
  assert.equal(priv.transient, false);
  assert.equal(y.classifyDownloadError('ERROR: This video is DRM protected', 1).class, 'drm');
  assert.equal(y.classifyDownloadError('ERROR: Confirm your age', 1).class, 'age');
});

test('b: classes Windows/live novas', () => {
  assert.equal(
    y.classifyDownloadError('ERROR: [WinError 32] The process cannot access the file because it is being used by another process', 1).class,
    'file-in-use');
  assert.equal(
    y.classifyDownloadError('ERROR: [WinError 206] The filename or extension is too long', 1).class,
    'path-too-long');
  assert.equal(
    y.classifyDownloadError('ERROR: [WinError 112] There is not enough space on the disk', 1).class,
    'disk-space');
  assert.equal(
    y.classifyDownloadError('ERROR: This live event will begin in 2 hours', 1).class, 'live');
  assert.equal(y.classifyDownloadError('algo estranho', 9).class, 'unknown');
});

// onda-01: gate live/premiere/playlist no parseVideoInfo
test('b: parseVideoInfo expõe live, premiere e playlist', () => {
  const base = { id: 'x', title: 't', formats: [{ vcodec: 'avc1', acodec: 'mp4a', height: 720, width: 1280 }] };
  assert.equal(y.parseVideoInfo({ ...base, is_live: true }).isLive, true);
  assert.equal(y.parseVideoInfo({ ...base, live_status: 'is_live' }).isLive, true);
  assert.equal(y.parseVideoInfo({ ...base, live_status: 'is_upcoming' }).isUpcoming, true);
  assert.equal(y.parseVideoInfo({ ...base, live_status: 'was_live' }).isLive, false);
  assert.equal(y.parseVideoInfo({ ...base, _type: 'playlist', entries: [] }).isPlaylist, true);
  assert.equal(y.parseVideoInfo(base).isLive, false);
});

// onda2-03: vertical conta pelo lado menor
test('b: Short vertical 720x1280 é qualidade 720p', () => {
  const info = y.parseVideoInfo({
    id: 'x', title: 'short', duration: 30,
    formats: [
      { vcodec: 'avc1', acodec: 'none', width: 720, height: 1280, filesize: 1000 },
      { vcodec: 'avc1', acodec: 'none', width: 360, height: 640, filesize: 400 },
      { vcodec: 'none', acodec: 'mp4a', filesize: 100 }
    ]
  });
  assert.deepEqual(info.qualities.map((q) => q.height), [720, 360]);
  assert.equal(info.sizes['720'], 1100);
  assert.equal(info.sizes['360'], 500);
});

test('b: buildDownloadArgs tem no-overwrites, match-filter live e teto', () => {
  const args = y.buildDownloadArgs({
    url: 'https://youtu.be/abc', mode: 'mp4', quality: '720',
    filename: 'v', folder: 'C:\\D', ffmpegDir: 'C:\\bin', maxFilesizeBytes: 123456
  });
  assert.ok(args.includes('--no-overwrites'));
  assert.ok(args.includes('--no-playlist'));
  const mf = args.indexOf('--match-filter');
  assert.equal(args[mf + 1], '!is_live');
  const cap = args.indexOf('--max-filesize');
  assert.equal(args[cap + 1], '123456');
  const sel = args[args.indexOf('-f') + 1];
  assert.match(sel, /aspect_ratio<1/);          // vertical
  assert.match(sel, /vcodec\^=avc1/);           // codec compatível primeiro
  assert.ok(!sel.endsWith('/b'));               // sem teto furado
  const mp3 = y.buildDownloadArgs({
    url: 'https://youtu.be/abc', mode: 'mp3', audioQuality: '192K',
    filename: 'v', folder: 'C:\\D', ffmpegDir: 'C:\\bin'
  });
  assert.ok(mp3.includes('--no-overwrites'));
  assert.ok(!mp3.includes('--max-filesize'));   // sem teto quando não informado
});

// F-07: nome livre com sufixo (1)/(2)
test('b: uniqueBaseName pula homônimos e .part', () => {
  const taken = new Set(['musica.mp3', 'musica (1).mp3', 'video.mp4.part']);
  const exists = (n) => taken.has(n);
  assert.equal(y.uniqueBaseName('musica', exists), 'musica (2)');
  assert.equal(y.uniqueBaseName('video', exists), 'video (1)');
  assert.equal(y.uniqueBaseName('livre', exists), 'livre');
});

// F-07/CORE-03: validação do arquivo final
test('b: validateDownloadedFile recusa velho, vazio, symlink e fora da pasta', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zypa-b-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const startedAt = Date.now();
  const old = path.join(dir, 'velho.mp3');
  fs.writeFileSync(old, 'conteudo velho');
  const past = new Date(startedAt - 60_000);
  fs.utimesSync(old, past, past);
  assert.equal(
    y.validateDownloadedFile({ candidate: old, folder: dir, base: 'velho', startedAt }, fs), '');

  const empty = path.join(dir, 'vazio.mp3');
  fs.writeFileSync(empty, '');
  assert.equal(
    y.validateDownloadedFile({ candidate: empty, folder: dir, base: 'vazio', startedAt }, fs), '');

  const fresh = path.join(dir, 'novo (1).mp3');
  fs.writeFileSync(fresh, 'audio de verdade');
  assert.equal(
    y.validateDownloadedFile({ candidate: fresh, folder: dir, base: 'novo (1)', startedAt }, fs),
    fs.realpathSync(fresh));

  // retrato pré-existente idêntico não vira sucesso mesmo com mtime novo
  const planted = path.join(dir, 'plantado.mp3');
  fs.writeFileSync(planted, 'plantado');
  const snap = y.snapshotHomonyms(dir, 'plantado', fs);
  assert.equal(
    y.validateDownloadedFile(
      { candidate: planted, folder: dir, base: 'plantado', startedAt: 0, preExisting: snap }, fs), '');

  try {
    const link = path.join(dir, 'link.mp3');
    fs.symlinkSync(fresh, link);
    assert.equal(
      y.validateDownloadedFile({ candidate: link, folder: dir, base: 'link', startedAt: 0 }, fs), '');
  } catch { /* sem permissão de symlink no ambiente: resto já cobre */ }

  assert.equal(
    y.validateDownloadedFile({ candidate: '/etc/hosts', folder: dir, base: 'hosts', startedAt: 0 }, fs), '');
});

// onda-08: corte Unicode e caminho longo
test('b: fitBaseName/cutCodePoints não partem emoji e cabem no caminho', () => {
  const name = 'música 🎵'.repeat(40);
  const cut = y.cutCodePoints(name, 20);
  assert.equal(Array.from(cut).length <= 20, true);
  assert.equal(y.cleanLoneSurrogates(cut), cut);
  const fitted = y.fitBaseName('C:\\' + 'pasta\\'.repeat(30), name, 'mp3');
  assert.ok(fitted.length > 0);
  assert.ok(('C:\\' + 'pasta\\'.repeat(30)).length + 1 + fitted.length + 4 <= 240);
  assert.equal(y.fitBaseName('C:\\' + 'x'.repeat(250), 'nome', 'mp4'), '');
  assert.equal(y.cleanLoneSurrogates('a\uD83C b'), 'a b');
});

// F-08: progresso por fase, sem 99% no início, monotônico
test('b: tracker MP4 — Destination não é 99%, conversão é fase final', () => {
  const tr = y.createProgressTracker('mp4');
  assert.equal(tr.onLine('[download] Destination: C:\\D\\v.mp4').pct, 0);
  assert.equal(tr.onProgress({ pct: 50, speed: '1 MB/s', eta: '0:10' }).pct, 42.5);
  assert.equal(tr.onProgress({ pct: 100, speed: '—', eta: '—' }).pct, 85);
  assert.equal(tr.onLine('[download] Destination: C:\\D\\v.m4a').pct, 85);
  assert.equal(tr.onProgress({ pct: 0, speed: '—', eta: '—' }).pct, 85); // não zera
  assert.equal(tr.onProgress({ pct: 100, speed: '—', eta: '—' }).pct, 95);
  const conv = tr.onLine('[Merger] Merging formats into "v.mp4"');
  assert.equal(conv.status, 'convertendo');
  assert.ok(conv.pct >= 96 && conv.pct <= 99);
});

test('b: tracker MP3 — download até 92, conversão depois', () => {
  const tr = y.createProgressTracker('mp3');
  assert.equal(tr.onLine('[download] Destination: C:\\D\\a.webm').pct, 0);
  assert.equal(tr.onProgress({ pct: 100, speed: '—', eta: '—' }).pct, 92);
  const conv = tr.onLine('[ExtractAudio] Destination: C:\\D\\a.mp3');
  assert.equal(conv.status, 'convertendo');
  assert.ok(conv.pct >= 94);
});
