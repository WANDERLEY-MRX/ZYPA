'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const b = require('../src/batch-links.js');

const ROOT = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(ROOT, 'src/index.html'), 'utf8');
const renderer = fs.readFileSync(path.join(ROOT, 'src/renderer.js'), 'utf8');
const css = fs.readFileSync(path.join(ROOT, 'src/styles.css'), 'utf8');

// ---------- 1) design impossível de confundir ----------
test('h: rótulos visíveis de um link e de vários links (nada só sr-only)', () => {
  assert.match(html, /<label class="field-label" for="url">Um link/);
  assert.match(html, /<label class="field-label" for="batchText">Vários links/);
  assert.doesNotMatch(html, /sr-only" for="(url|batchText)"/);
  // placeholder ensina os dois caminhos no campo único
  assert.match(html, /placeholder="Cole 1 link do YouTube — ou vários de uma vez"/);
  assert.match(html, /id="urlHint"/);
});

test('h: vários links é opção visível e rotulada, não link pequeno escondido', () => {
  assert.match(html, /class="link-option" id="btnBatchToggle"[^>]*aria-expanded="false"[^>]*aria-controls="batchPanel"/);
  assert.match(html, /<strong>Vários links<\/strong>/);
  assert.match(html, /<strong>Adicionar este à fila<\/strong>/);
  assert.doesNotMatch(html, /linklike small" id="btnBatchToggle"/);
  assert.match(css, /\.link-options\{display:grid/);
  // IDs que o renderer usa continuam existindo
  for (const id of ['url', 'btnAnalyze', 'btnBatchToggle', 'btnAddCurrent', 'batchPanel', 'batchText', 'queuePanel', 'queueList']) {
    assert.ok(html.includes(`id="${id}"`), id);
  }
});

test('h: colar vários no campo único comunica que montou a fila', () => {
  assert.match(renderer, /Detectei \$\{detectedMany\} links — montei a fila/);
  assert.match(renderer, /links detectados — ao analisar\/colar, eles entram na fila/);
  // os três caminhos de colagem vários reportam a detecção
  assert.ok((renderer.match(/reportQueueStats\(stats, (?:parsed|plan\.parsed|null), (?:parsed\.links\.length|plan\.parsed\.links\.length|parsedMany\.links\.length)/g) || []).length >= 3);
});

// ---------- 3) nome na fila antes de baixar ----------
test('h: título PT-BR sem mojibake e nome de arquivo previsto com extensão', () => {
  assert.equal(b.cleanTitleText('Ação e coração — lição nº 1'), 'Ação e coração — lição nº 1');
  assert.equal(b.cleanTitleText('AÃ§Ã£o e coraÃ§Ã£o'), 'Ação e coração'); // UTF-8 lido como Latin-1
  assert.equal(b.cleanTitleText('  Título\u0007 com\uFFFD lixo  '), 'Título com lixo');
  assert.equal(b.predictedFilename('Ação: 100% legal?', 'mp4'), 'Ação 100 legal.mp4');
  assert.equal(b.predictedFilename('Ação: 100% legal?', 'mp3'), 'Ação 100 legal.mp3');
  assert.equal(b.filenameFromTitle('con'), '_con');
});

test('h: fallback claro sem título, sem "Vídeo <id>" na espera', () => {
  assert.equal(b.queueHeading({ status: 'queued', title: '', titleState: 'pending', id: 'abc123' }), 'Buscando nome…');
  assert.equal(b.queueHeading({ status: 'queued', title: '', titleState: 'loading', id: 'abc123' }), 'Buscando nome…');
  assert.equal(
    b.queueHeading({ status: 'queued', title: '', titleState: 'failed', id: 'abc123' }),
    'Nome não carregado — tenta de novo ao baixar');
  assert.equal(b.queueHeading({ status: 'queued', title: 'Título completo do vídeo' }), 'Título completo do vídeo');
});

test('h: política da busca de nome — 1 por vez, só quem precisa, para no lote', () => {
  const items = [
    { status: 'done', title: '', titleState: 'pending' },
    { status: 'queued', title: 'Já tem nome', titleState: 'done' },
    { status: 'queued', title: '', titleState: 'failed' },
    { status: 'queued', title: '', titleState: 'pending', id: 'alvo' },
    { status: 'queued', title: '', titleState: 'pending', _removing: true }
  ];
  assert.equal(b.nextTitleFetchItem(items, false).id, 'alvo');
  assert.equal(b.nextTitleFetchItem(items, true), null); // lote/download rodando: não busca
  assert.equal(b.nextTitleFetchItem([], false), null);
  assert.ok(b.TITLE_FETCH_PAUSE_MS >= 1000);
  assert.equal(b.titleFetchCooldownMs('http429'), 30000);
  assert.equal(b.titleFetchCooldownMs('antibot'), 30000);
  assert.equal(b.titleFetchCooldownMs('network'), 8000);
  assert.equal(b.titleFetchCooldownMs('private'), 0);
});

test('h: renderer busca nome em 2º plano sem disparar download e persiste título', () => {
  assert.match(renderer, /async function scheduleTitleFetch|function scheduleTitleFetch/);
  assert.match(renderer, /nextTitleFetchItem\(queue, titleFetchBusy\(\)\)/);
  // resultado de item removido/limpo no meio é descartado
  assert.match(renderer, /queue\.includes\(item\) && !item\._removing/);
  // título entra na fila salva
  assert.match(renderer, /key: q\.key, url: q\.url, id: q\.id, title: q\.title/);
  // subtexto mostra o arquivo previsto
  assert.match(renderer, /Arquivo: \$\{batchApi\(\)\.predictedFilename\(item\.title, state\.mode\)\}/);
});

// ---------- 2) falha transitória: reuso + espaçamento + retry ----------
test('h: análise da busca de nome é reaproveitada por 30min, depois reanalisa', () => {
  const now = 1_000_000_000;
  const item = { url: 'https://youtu.be/abc', infoUrl: 'https://youtu.be/abc', info: { title: 'X' }, infoAt: now };
  assert.equal(b.shouldReuseAnalysis(item, now + 60_000), true);
  assert.equal(b.shouldReuseAnalysis(item, now + b.ANALYSIS_REUSE_TTL_MS), true);
  assert.equal(b.shouldReuseAnalysis(item, now + b.ANALYSIS_REUSE_TTL_MS + 1), false);
  assert.equal(b.shouldReuseAnalysis({ ...item, info: null }, now), false);
  assert.equal(b.shouldReuseAnalysis({ ...item, infoUrl: 'https://youtu.be/outro' }, now), false);
  // renderer usa o reuso no lote (inclusive no retry: info fica no item)
  assert.match(renderer, /shouldReuseAnalysis\(item\)/);
});

test('h: pausa entre itens cresce após retry/erro transitório; jitter no backoff', () => {
  assert.equal(b.itemPauseMs(null, () => 0), b.ITEM_PAUSE_MS);
  assert.ok(b.itemPauseMs({ retried: true }, () => 0) > b.ITEM_PAUSE_MS);
  assert.ok(b.itemPauseMs({ transientError: true }, () => 0) > b.itemPauseMs({ retried: true }, () => 0));
  assert.equal(b.retryDelayMs('http429', 1, () => 0), 20000);
  assert.equal(b.retryDelayMs('http429', 1, () => 1), 25000);
  assert.ok(b.retryDelayMs('antibot', 2, () => 0) > b.retryDelayMs('antibot', 1, () => 1));
});

test('h: mock transitório 429 — retry automático até sucesso, sem intervenção', async () => {
  let calls = 0;
  const delays = [];
  const retries = [];
  const result = await b.withTransientRetry(async () => {
    calls++;
    if (calls < 3) throw { code: 'DL_HTTP429', message: 'YouTube limitou (429).' };
    return 'baixado';
  }, {
    rand: () => 0,
    sleep: async (ms) => { delays.push(ms); },
    onRetry: (r) => retries.push(r.attempt)
  });
  assert.equal(result, 'baixado');
  assert.equal(calls, 3); // 1 tentativa + 2 retries automáticos
  assert.deepEqual(delays, [20000, 45000]); // backoff de 429, crescente
  assert.deepEqual(retries, [1, 2]);
});

test('h: mock — permanente não repete, transitório esgota, cancelar no backoff para', async () => {
  let calls = 0;
  await assert.rejects(
    b.withTransientRetry(async () => { calls++; throw { code: 'DL_PRIVATE', message: 'privado' }; },
      { sleep: async () => {} }),
    (e) => e.code === 'DL_PRIVATE');
  assert.equal(calls, 1);

  calls = 0;
  await assert.rejects(
    b.withTransientRetry(async () => { calls++; throw { code: 'DL_NETWORK', message: 'rede' }; },
      { rand: () => 0, sleep: async () => {} }),
    (e) => e.code === 'DL_NETWORK');
  assert.equal(calls, 1 + b.MAX_AUTO_RETRIES);

  calls = 0;
  await assert.rejects(
    b.withTransientRetry(async () => { calls++; throw { code: 'DL_HTTP403', message: '403' }; },
      { rand: () => 0, sleep: async () => {}, shouldStop: () => true }),
    (e) => e.code === 'CANCELED');
  assert.equal(calls, 1); // cancelou esperando: nenhuma tentativa nova
});

test('h: mock de lote 7 itens — 1 transitório se recupera e análise não repete', async () => {
  // Simula a política real: item com análise reaproveitada não chama
  // analyze de novo; download transitório repete sozinho.
  let analyzeCalls = 0;
  let downloadCalls = 0;
  const now = Date.now();
  const items = Array.from({ length: 7 }, (_, i) => ({
    url: 'https://youtu.be/v' + i, infoUrl: 'https://youtu.be/v' + i,
    info: { title: 'Vídeo ' + i }, infoAt: now
  }));
  for (const [i, item] of items.entries()) {
    let failuresLeft = i === 3 ? 1 : 0; // o 1-de-7 transitório
    await b.withTransientRetry(async () => {
      if (!b.shouldReuseAnalysis(item, now)) analyzeCalls++;
      downloadCalls++;
      if (failuresLeft-- > 0) throw { code: 'DL_ANTIBOT', message: 'antibot' };
      return true;
    }, { rand: () => 0, sleep: async () => {} });
  }
  assert.equal(analyzeCalls, 0); // metade das requisições some com o reuso
  assert.equal(downloadCalls, 8); // 7 itens + 1 retry automático
});
