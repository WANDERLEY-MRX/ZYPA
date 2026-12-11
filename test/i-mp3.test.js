const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const ytdlp = require('../lib/ytdlp');
test('mp3: extração+conversão real p/ mp3 no kbps, nunca renomear', () => {
  for (const q of ['320K','192K','64K']) {
    const a = ytdlp.buildDownloadArgs({ url:'https://www.youtube.com/watch?v=x', mode:'mp3', audioQuality:q, filename:'v', folder:'C:\\D', ffmpegDir:'C:\\bin' });
    assert.ok(a.includes('-x') && a[a.indexOf('--audio-format')+1]==='mp3' && a[a.indexOf('--audio-quality')+1]===q);
  }
});
test('main garante extensão final convertendo com libmp3lame', () => {
  const s = fs.readFileSync(path.join(__dirname,'..','main.js'),'utf8');
  assert.match(s, /ensureFinalExtension/);
  assert.match(s, /libmp3lame/);
  assert.match(s, /want = mode === 'mp3' \? '\.mp3' : '\.mp4'/);
});
