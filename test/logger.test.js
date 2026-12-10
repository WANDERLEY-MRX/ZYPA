'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { scrub } = require('../lib/logger');

test('scrub remove querystring e tokens', () => {
  const a = scrub('GET https://github.com/file.exe?token=abc123&x=1');
  assert.equal(a, 'GET https://github.com/file.exe');
  const b = scrub('token: ' + 'A'.repeat(64));
  assert.match(b, /\[redacted\]/);
  assert.doesNotMatch(b, /A{40}/);
});

test('scrub limita o tamanho da linha', () => {
  const s = scrub('palavra '.repeat(800));
  assert.equal(s.length, 2001);
  assert.match(s, /…$/);
});
