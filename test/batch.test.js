'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');

const batch = require('../src/batch-links.js');

test('parseBatchLinks lê vários links, um por linha', () => {
  const r = batch.parseBatchLinks(
    'https://www.youtube.com/watch?v=jNQXAC9IVRw\nhttps://youtu.be/dQw4w9WgXcQ\nhttps://www.youtube.com/shorts/aqz-KE-bpKQ'
  );
  assert.equal(r.invalid, 0);
  assert.equal(r.duplicates, 0);
  assert.deepEqual(r.links.map((l) => l.id), ['jNQXAC9IVRw', 'dQw4w9WgXcQ', 'aqz-KE-bpKQ']);
});

test('parseBatchLinks separa por vírgula, ponto e vírgula e espaço', () => {
  const r = batch.parseBatchLinks(
    'https://youtube.com/watch?v=jNQXAC9IVRw, https://youtu.be/dQw4w9WgXcQ;https://m.youtube.com/watch?v=aqz-KE-bpKQ fim'
  );
  assert.equal(r.links.length, 3);
  assert.equal(r.invalid, 0); // prosa ao redor não conta como inválido
});

test('parseBatchLinks remove duplicados entre watch e youtu.be', () => {
  const r = batch.parseBatchLinks(
    'https://www.youtube.com/watch?v=jNQXAC9IVRw&t=42s https://youtu.be/jNQXAC9IVRw?si=xyz https://music.youtube.com/watch?v=jNQXAC9IVRw'
  );
  assert.equal(r.links.length, 1);
  assert.equal(r.duplicates, 2);
});

test('parseBatchLinks ignora hosts falsos e protocolos perigosos', () => {
  const r = batch.parseBatchLinks([
    'https://youtube.com.evil.com/watch?v=jNQXAC9IVRw',
    'https://notayoutube.com/watch?v=jNQXAC9IVRw',
    'javascript:alert(1)',
    'file:///C:/Windows/win.ini',
    'https://youtu.be.evil.com/dQw4w9WgXcQ'
  ].join('\n'));
  assert.equal(r.links.length, 0);
  assert.equal(r.invalid, 5);
});

test('normalizeYouTubeUrl aceita link sem esquema e sobe http para https', () => {
  assert.equal(
    batch.normalizeYouTubeUrl('www.youtube.com/watch?v=jNQXAC9IVRw'),
    'https://www.youtube.com/watch?v=jNQXAC9IVRw'
  );
  assert.ok(batch.normalizeYouTubeUrl('http://youtu.be/dQw4w9WgXcQ').startsWith('https://'));
  assert.equal(batch.normalizeYouTubeUrl('https://user:pass@youtube.com/watch?v=jNQXAC9IVRw'), '');
  assert.equal(batch.normalizeYouTubeUrl('https://youtube.com:8443/watch?v=jNQXAC9IVRw'), '');
});

test('parseBatchLinks tolera pontuação e parênteses ao redor do link', () => {
  const r = batch.parseBatchLinks('(https://www.youtube.com/watch?v=jNQXAC9IVRw).');
  assert.equal(r.links.length, 1);
  assert.equal(r.links[0].id, 'jNQXAC9IVRw');
});

test('parseBatchLinks não tem limite de quantidade de links', () => {
  const links = Array.from({ length: 600 }, (_, i) => 'https://youtu.be/' + String(i).padStart(11, '0'));
  const r = batch.parseBatchLinks(links.join('\n'));
  assert.equal(r.links.length, 600);
  assert.equal(r.invalid, 0);
});

test('extractVideoId reconhece embed, live e shorts', () => {
  assert.equal(batch.extractVideoId('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(batch.extractVideoId('https://www.youtube.com/live/aqz-KE-bpKQ?si=x'), 'aqz-KE-bpKQ');
  assert.equal(batch.extractVideoId('https://example.com/watch?v=jNQXAC9IVRw'), '');
});
