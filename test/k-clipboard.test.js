'use strict';
/* Regressão 1.7.3: botão Colar recusava link válido com o aviso de
 * texto vazio — copiar de alguns apps deixa só HTML/RTF na área de
 * transferência e o readText() sozinho voltava vazio. Leitura agora é
 * multi-formato com retry; a validação continua a mesma do Ctrl+V. */
const test = require('node:test');
const assert = require('node:assert/strict');

const {
  extractTextFromHtml, extractTextFromRtf, readClipboardMultiFormat
} = require('../lib/clipboard-text.js');
const batch = require('../src/batch-links.js');

const noSleep = async () => {};

test('clipboard HTML: href da âncora vira o link (caso WhatsApp/compartilhar)', () => {
  const html = '<a href="https://youtu.be/DWHob3jGLjs">Título do vídeo</a>';
  assert.equal(extractTextFromHtml(html), 'https://youtu.be/DWHob3jGLjs');
  assert.equal(batch.planPaste(extractTextFromHtml(html)).action, 'single');
});

test('clipboard HTML: vários hrefs viram lote; entidades decodificadas', () => {
  const html = '<div><a href="https://www.youtube.com/watch?v=abc123XYZ_-&amp;t=42">a</a>' +
    '<a href="https://www.youtube.com/shorts/def456XYZ_-">b</a></div>';
  const text = extractTextFromHtml(html);
  assert.equal(text, 'https://www.youtube.com/watch?v=abc123XYZ_-&t=42\nhttps://www.youtube.com/shorts/def456XYZ_-');
  assert.equal(batch.planPaste(text).action, 'batch');
});

test('clipboard HTML sem âncora: texto visível, sem tags', () => {
  const html = '<p>Olha isso: https://www.youtube.com/live/abc123XYZ_-</p>';
  assert.equal(batch.planPaste(extractTextFromHtml(html)).action, 'single');
  assert.equal(extractTextFromHtml(''), '');
  assert.equal(extractTextFromHtml(null), '');
  assert.equal(extractTextFromHtml('<script>alert(1)</script>'), '');
});

test('clipboard RTF: campo HYPERLINK vira o link; texto puro sem controle', () => {
  const rtf = '{\\rtf1\\ansi {\\field{\\*\\fldinst HYPERLINK "https://youtu.be/DWHob3jGLjs"}{\\fldrslt Título}}}';
  assert.equal(extractTextFromRtf(rtf), 'https://youtu.be/DWHob3jGLjs');
  assert.equal(batch.planPaste(extractTextFromRtf(rtf)).action, 'single');
  assert.equal(extractTextFromRtf(''), '');
  assert.equal(extractTextFromRtf(null), '');
});

test('leitura multi-formato: texto puro tem prioridade', async () => {
  const clip = {
    readText: () => '  https://youtu.be/DWHob3jGLjs  ',
    readHTML: () => '<a href="https://youtu.be/outro12345">x</a>',
    availableFormats: () => ['text/plain', 'text/html']
  };
  const r = await readClipboardMultiFormat(clip, { sleep: noSleep });
  assert.equal(r.source, 'text');
  assert.equal(batch.planPaste(r.text).action, 'single');
  assert.deepEqual(r.formats, ['text/plain', 'text/html']);
});

test('leitura multi-formato: sem texto puro, cai para HTML e depois RTF', async () => {
  const soHtml = {
    readText: () => '',
    readHTML: () => '<a href="https://www.youtube.com/watch?v=DWHob3jGLjs">t</a>',
    readRTF: () => ''
  };
  const r1 = await readClipboardMultiFormat(soHtml, { sleep: noSleep });
  assert.equal(r1.source, 'html');
  assert.equal(batch.planPaste(r1.text).url, 'https://www.youtube.com/watch?v=DWHob3jGLjs');

  const soRtf = {
    readText: () => '   ',
    readHTML: () => '',
    readRTF: () => '{\\rtf1 {\\field{\\*\\fldinst HYPERLINK "https://youtu.be/DWHob3jGLjs"}}}'
  };
  const r2 = await readClipboardMultiFormat(soRtf, { sleep: noSleep });
  assert.equal(r2.source, 'rtf');
  assert.equal(batch.planPaste(r2.text).action, 'single');
});

test('leitura multi-formato: retry pega renderização atrasada do Windows', async () => {
  let calls = 0;
  const clip = {
    readText: () => (++calls < 3 ? '' : 'https://youtu.be/DWHob3jGLjs'),
    readHTML: () => '',
    readRTF: () => ''
  };
  const r = await readClipboardMultiFormat(clip, { sleep: noSleep });
  assert.equal(r.source, 'text');
  assert.equal(calls, 3);
});

test('leitura multi-formato: vazia de verdade volta vazia, sem lançar', async () => {
  const vazio = { readText: () => '', readHTML: () => '', readRTF: () => '', availableFormats: () => [] };
  // Contrato 1.7.4: diagnóstico junto (reason/lengths/errors/attempts),
  // sem conteúdo — é o que impede o aviso mentiroso de "área vazia".
  assert.deepEqual(await readClipboardMultiFormat(vazio, { sleep: noSleep }),
    { text: '', source: '', formats: [], reason: 'empty',
      lengths: { text: 0, html: 0, rtf: 0 }, errors: [], attempts: 5 });
  const quebrado = {
    readText: () => { throw new Error('travada'); },
    readHTML: () => { throw new Error('travada'); },
    availableFormats: () => { throw new Error('travada'); }
  };
  const r = await readClipboardMultiFormat(quebrado, { sleep: noSleep });
  assert.equal(r.text, '');
  assert.equal((await readClipboardMultiFormat(null, { sleep: noSleep })).text, '');
});

test('formatos de link colados continuam válidos (mesma validação do Ctrl+V)', () => {
  const casos = [
    'https://www.youtube.com/watch?v=DWHob3jGLjs&t=42s',
    'https://youtu.be/DWHob3jGLjs?si=abc',
    'https://www.youtube.com/shorts/DWHob3jGLjs',
    'https://www.youtube.com/live/DWHob3jGLjs',
    '  https://youtu.be/DWHob3jGLjs\n',
    'Olha esse vídeo https://youtu.be/DWHob3jGLjs muito bom'
  ];
  for (const c of casos) assert.equal(batch.planPaste(c).action, 'single', c);
  assert.equal(batch.planPaste('texto sem link nenhum').action, 'invalid');
  assert.equal(batch.planPaste('').action, 'empty');
});
