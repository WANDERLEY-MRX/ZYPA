'use strict';
/* Regressões 1.7.1: Colar [object Promise], campo de qualidade por
 * formato, confirmação na MENOR qualidade, pasta do lote, URLs
 * embed/clip, next-version anti-envenenamento, settings, runner UTF-8. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const batch = require('../src/batch-links.js');
const folder = require('../lib/batch-folder.js');
const security = require('../lib/security.js');
const settings = require('../lib/settings.js');
const { nextVersion } = require('../scripts/next-version.js');
const { spawnManaged, validSystemRoot } = require('../lib/runner.js');

test('clipboard: [object Promise] e lixo nunca viram texto do campo', () => {
  assert.equal(batch.sanitizeClipboardText('[object Promise]'), '');
  assert.equal(batch.sanitizeClipboardText('[object Object]'), '');
  assert.equal(batch.sanitizeClipboardText('undefined'), '');
  assert.equal(batch.sanitizeClipboardText(null), '');
  assert.equal(batch.sanitizeClipboardText(undefined), '');
  assert.equal(batch.sanitizeClipboardText({ text: 'x' }), '');
  assert.equal(batch.sanitizeClipboardText('  https://youtu.be/abc123  '), 'https://youtu.be/abc123');
});

test('qualidade: um formato mostra só o seu campo', () => {
  assert.equal(batch.visibleQualityField('mp3'), 'mp3');
  assert.equal(batch.visibleQualityField('mp4'), 'mp4');
  assert.equal(batch.visibleQualityField('outro'), 'mp4');
});

test('qualidade: confirmação é na MENOR, nunca na melhor', () => {
  assert.equal(batch.isLowestQuality('mp4', '360'), true);
  assert.equal(batch.isLowestQuality('mp4', 'best'), false);
  assert.equal(batch.isLowestQuality('mp4', '1080'), false);
  assert.equal(batch.isLowestQuality('mp3', '64K'), true);
  assert.equal(batch.isLowestQuality('mp3', '320K'), false);
  assert.equal(batch.betterQuality('mp4'), '720');
  assert.equal(batch.betterQuality('mp3'), '192K');
});

test('pasta do lote: sanitização Windows', () => {
  assert.equal(folder.sanitizeFolderName('  Meu lote: vídeos?  '), 'Meu lote vídeos');
  assert.equal(folder.sanitizeFolderName('pasta...   '), 'pasta');
  assert.equal(folder.sanitizeFolderName('CON'), '_CON');
  assert.equal(folder.sanitizeFolderName('aux.txt'), '_aux.txt');
  assert.equal(folder.sanitizeFolderName('a/b\\c:d'), 'a b c d');
  assert.equal(folder.sanitizeFolderName(''), '');
  assert.ok(folder.sanitizeFolderName('x'.repeat(200)).length <= 60);
  assert.equal(folder.suggestedBatchFolderName(), 'ZYPA lote');
});

test('pasta do lote: cria, não mistura com existente, colisão interna tratada', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'zypa-lote-'));
  try {
    const a = folder.createBatchFolder(base, 'ZYPA lote', fs, path);
    assert.equal(a.name, 'ZYPA lote');
    assert.equal(a.renamed, false);
    fs.writeFileSync(path.join(a.folder, 'video.mp4'), 'x');
    const b = folder.createBatchFolder(base, 'ZYPA lote', fs, path);
    assert.equal(b.name, 'ZYPA lote (2)');
    assert.equal(b.renamed, true);
    assert.notEqual(b.folder, a.folder);
    // arquivo do primeiro lote intacto, segundo lote vazio (sem mistura)
    assert.equal(fs.readFileSync(path.join(a.folder, 'video.mp4'), 'utf8'), 'x');
    assert.deepEqual(fs.readdirSync(b.folder), []);
    const c = folder.createBatchFolder(base, '', fs, path);
    assert.equal(c.name, 'ZYPA lote (3)');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('URLs embed/v/clip e www.youtu.be são aceitas', () => {
  for (const u of [
    'https://www.youtube.com/embed/abc123XYZ_-',
    'https://www.youtube.com/v/abc123XYZ_-',
    'https://www.youtube.com/clip/Ugkxabc123XYZ',
    'https://www.youtu.be/abc123XYZ_-',
    'https://www.youtube.com/shorts/abc123XYZ_-',
    'https://www.youtube.com/watch?v=abc123XYZ_-'
  ]) {
    assert.ok(security.assertYouTubeUrl(u).startsWith('https://'), u);
  }
  assert.throws(() => security.assertYouTubeUrl('https://www.youtube.com/playlist?list=PLx'));
});

test('next-version: minor/patch envenenados não sequestram', () => {
  assert.equal(nextVersion('1.7.1', ['v1.7.0', 'v1.7.1']), '1.7.2');
  assert.equal(nextVersion('1.7.1', ['v1.99.0']), '1.7.1');
  assert.equal(nextVersion('1.7.1', ['v1.7.99999']), '1.7.1');
  assert.equal(nextVersion('1.8.0', ['v1.7.1']), '1.8.0');
});

test('settings: altura real e kbps minúsculo mapeiam sem quebrar', () => {
  const cur = { ...settings.DEFAULTS };
  assert.equal(settings.mergeSettings(cur, { quality: '2160' }).quality, '2160'); // teto é teto (1.7.4)
  assert.equal(settings.mergeSettings(cur, { quality: '144' }).quality, '360');
  assert.equal(settings.mergeSettings(cur, { audioQuality: '192k' }).audioQuality, '192K');
});

test('runner: SystemRoot com barra final e windir reserva', () => {
  assert.equal(validSystemRoot({ SystemRoot: 'D:\\Windows\\' }), 'D:\\Windows');
  assert.equal(validSystemRoot({ SystemRoot: 'lixo', windir: 'E:\\Windows' }), 'E:\\Windows');
  assert.equal(validSystemRoot({ SystemRoot: '\\\\servidor\\share' }), '');
});

test('runner: UTF-8 e linha divididos entre chunks chegam inteiros', async () => {
  const lines = [];
  await new Promise((resolve, reject) => {
    const child = spawnManaged(process.execPath, ['-e',
      "const b=Buffer.from('Vídeo ação\\nsegunda linha\\n','utf8');" +
      "process.stdout.write(b.slice(0,3));" +
      "setTimeout(()=>{process.stdout.write(b.slice(3,9));" +
      "setTimeout(()=>process.stdout.write(b.slice(9)),30);},30);"],
      { onStdout: (s) => lines.push(s) });
    child.on('error', reject);
    child.on('close', resolve);
  });
  assert.equal(lines.join(''), 'Vídeo ação\nsegunda linha\n');
});

test('nome na fila: youtu.be sai de "Buscando nome…" p/ título real', () => {
  const parsed = batch.parseBatchLinks('https://youtu.be/DWHob3jGLjs');
  assert.equal(parsed.links.length, 1);
  const item = { url: parsed.links[0].url, id: parsed.links[0].id, title: '', titleState: 'pending', status: 'queued' };
  assert.equal(batch.queueHeading(item), 'Buscando nome…');
  assert.equal(batch.nextTitleFetchItem([item], false), item);
  // mock da resposta de metadados (analyze-url) com título acentuado
  const info = { title: 'Vídeo de teste — ação e coração' };
  item.title = batch.cleanTitleText(info.title);
  item.titleState = 'done';
  assert.equal(batch.queueHeading(item), 'Vídeo de teste — ação e coração');
  assert.equal(batch.nextTitleFetchItem([item], false), null);
  // falha: fallback claro, sem lixo
  const failed = { url: item.url, id: item.id, title: '', titleState: 'failed', status: 'queued' };
  assert.match(batch.queueHeading(failed), /Nome não carregado/);
});

test('ETA calculado de verdade quando yt-dlp não manda eta', () => {
  const ytdlp = require('../lib/ytdlp.js');
  // 82% de 100MB a ~4,9MB/s, eta ausente (NA) -> faltam ~4s
  const p = ytdlp.parseProgressLine('ZYPA_PROGRESS|82000000|100000000|NA|4900000|NA');
  assert.equal(p.speed, '4,7 MB/s');
  assert.match(p.eta, /^faltam \d+s$/);
  const semDados = ytdlp.parseProgressLine('ZYPA_PROGRESS|0|NA|NA|NA|NA');
  assert.equal(semDados.eta, 'calculando…');
  assert.equal(ytdlp.fmtEta(75), 'faltam 1min 15s');
});

test('botão Colar ponta a ponta (mock da área de transferência)', () => {
  // único válido (curto e longo)
  assert.deepEqual(
    (({ action, url }) => ({ action, url }))(batch.planPaste('https://youtu.be/DWHob3jGLjs')),
    { action: 'single', url: 'https://youtu.be/DWHob3jGLjs' });
  assert.equal(batch.planPaste('https://www.youtube.com/watch?v=DWHob3jGLjs').action, 'single');
  // vários links
  const multi = batch.planPaste('https://youtu.be/DWHob3jGLjs\nhttps://youtu.be/abc123XYZ_-');
  assert.equal(multi.action, 'batch');
  assert.equal(multi.parsed.links.length, 2);
  // inválido / vazio / lixo de Promise: erro claro, nada entra
  assert.equal(batch.planPaste('texto qualquer sem link').action, 'invalid');
  assert.equal(batch.planPaste('').action, 'empty');
  assert.equal(batch.planPaste('[object Promise]').action, 'empty');
  assert.equal(batch.planPaste(null).action, 'empty');
  assert.equal(batch.planPaste(undefined).action, 'empty');
});
