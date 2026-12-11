'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const batch = require('../src/batch-links');

test('g: parser extrai links de texto misturado sem contar prosa', () => {
  const text = [
    'olha esses:',
    '- [primeiro](https://www.youtube.com/watch?v=abcdefghijk)',
    'segundo: https://youtu.be/lmnopqrstuv?si=xyz, muito bom',
    '',
    '  https://www.youtube.com/shorts/ABCDEFGHIJK  ',
    'https://www.youtube.com/watch?v=abcdefghijk&list=PL123',
    'https://www.youtube.com/playlist?list=PL123'
  ].join('\r\n');
  const r = batch.parseBatchLinks(text);
  assert.equal(r.links.length, 3);
  assert.equal(r.duplicates, 1);
  assert.equal(r.playlists, 1);
  assert.equal(r.invalid, 0);
});

test('g: menu de contexto nativo com roles e editFlags no main', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  assert.match(main, /on\('context-menu'/);
  for (const role of ['cut', 'copy', 'paste', 'selectAll']) {
    assert.match(main, new RegExp(`role: '${role}'`));
  }
  assert.match(main, /params\.isEditable/);
  assert.match(main, /editFlags/);
  assert.match(main, /Menu\.buildFromTemplate/);
});
