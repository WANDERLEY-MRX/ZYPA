'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const b = require('../src/batch-links.js');

// core-04: playlist/canal não entra; link de vídeo perde o list=
test('b: playlist e canal são recusados e contados', () => {
  const r = b.parseBatchLinks([
    'https://www.youtube.com/playlist?list=PL123',
    'https://www.youtube.com/@algumcanal',
    'https://www.youtube.com/channel/UC1234567890',
    'https://youtu.be/dQw4w9WgXcQ'
  ].join('\n'));
  assert.equal(r.links.length, 1);
  assert.equal(r.playlists, 3);
});

test('b: watch com list baixa só o vídeo (list removido)', () => {
  const r = b.parseBatchLinks('https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL123&index=4');
  assert.equal(r.links.length, 1);
  assert.ok(!r.links[0].url.includes('list='));
  assert.ok(r.links[0].url.includes('v=dQw4w9WgXcQ'));
});

test('b: sem ID de vídeo não entra na fila', () => {
  const r = b.parseBatchLinks('https://www.youtube.com/results?search_query=teste https://www.youtube.com/');
  assert.equal(r.links.length, 0);
});

// core-14: saída antecipada ao encher
test('b: parse para ao atingir 1000 links', () => {
  const links = Array.from({ length: 1500 }, (_, i) => 'https://youtu.be/' + String(i).padStart(11, '0'));
  const r = b.parseBatchLinks(links.join('\n'));
  assert.equal(r.links.length, 1000);
  assert.ok(r.truncated >= 1);
});

// F-04/onda2-01: política de retry e circuit breaker
test('b: classifyQueueError mapeia códigos DL_', () => {
  assert.deepEqual(b.classifyQueueError('DL_HTTP429'),
    { class: 'http429', transient: true, systemic: true, permanent: false, suggestUpdate: false });
  assert.equal(b.classifyQueueError('DL_PRIVATE').permanent, true);
  assert.equal(b.classifyQueueError('DL_PRIVATE').transient, false);
  assert.equal(b.classifyQueueError('DL_FILE_IN_USE').class, 'file-in-use');
  assert.equal(b.classifyQueueError('DL_ANTIBOT').suggestUpdate, true);
  assert.equal(b.classifyQueueError('LIVE').class, 'live');
  assert.equal(b.classifyQueueError('CANCELED').class, 'canceled');
});

test('b: backoff cresce e 429/antibot esperam mais', () => {
  assert.ok(b.retryDelayMs('network', 2) > b.retryDelayMs('network', 1));
  assert.ok(b.retryDelayMs('http429', 1) > b.retryDelayMs('network', 1));
  assert.equal(b.MAX_AUTO_RETRIES, 2);
});

test('b: circuit breaker dispara em 3 sistêmicos seguidos da mesma classe', () => {
  let st = { cls: '', count: 0 };
  st = b.circuitStep(st, { class: 'http429', systemic: true });
  assert.equal(st.tripped, false);
  st = b.circuitStep(st, { class: 'http429', systemic: true });
  assert.equal(st.tripped, false);
  st = b.circuitStep(st, { class: 'http429', systemic: true });
  assert.equal(st.tripped, true);
  // sucesso zera; permanente não conta; classe diferente reinicia a contagem
  assert.deepEqual(b.circuitStep(st, { ok: true }), { cls: '', count: 0, tripped: false });
  assert.equal(b.circuitStep({ cls: 'network', count: 2 }, { class: 'private', systemic: false }).count, 0);
  assert.equal(b.circuitStep({ cls: 'network', count: 2 }, { class: 'http403', systemic: true }).count, 1);
});
