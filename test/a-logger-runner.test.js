'use strict';

// Frente A: core-10 (logger C:/, newline, ANSI), core-09 (killTree uma vez,
// stderr truncado por linha), core-15 (SystemRoot), sc-14 (PATH do filho).

const test = require('node:test');
const assert = require('node:assert/strict');
const { scrub, createLogger } = require('../lib/logger');
const {
  runCapture,
  spawnManaged,
  killTree,
  createLineTruncator,
  resolveSystemExe,
  sanitizeChildPath,
  childEnv
} = require('../lib/runner');
const fs = require('fs');
const os = require('os');
const path = require('path');

test('core-10: scrub mascara C:/, UNC // e mantém origem https', () => {
  assert.doesNotMatch(scrub('falhou em C:/Users/alguem/Videos/x.mp4'), /alguem/);
  assert.doesNotMatch(scrub('falhou em //servidor/share/x.mp4'), /servidor/);
  assert.doesNotMatch(scrub('falhou em \\\\servidor\\share\\x.mp4'), /servidor/);
  assert.equal(scrub('GET https://github.com/file.exe?token=abc'), 'GET https://github.com');
});

test('core-10: scrub remove newline/ANSI (log injection)', () => {
  const s = scrub('real\n2026-01-01 [ERROR] linha forjada\r\x1b[31mvermelho\x1b[0m');
  assert.doesNotMatch(s, /[\n\r\x1b]/);
  assert.match(s, /linha forjada/);
});

test('core-12: logger não escreve através de pasta symlink', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zypa-a-log-'));
  const real = path.join(dir, 'real');
  const link = path.join(dir, 'link');
  fs.mkdirSync(real);
  try {
    fs.symlinkSync(real, link, 'junction');
    const log = createLogger(link);
    log.info('teste');
    assert.equal(fs.existsSync(path.join(real, 'zypa.log')), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('core-09: truncador corta cada linha em 4096 mantendo as seguintes', () => {
  const push = createLineTruncator(4096);
  const out = push('x'.repeat(10000) + '\nsegunda\n' + 'y'.repeat(5000));
  const lines = out.split('\n');
  assert.equal(lines[0].length, 4096);
  assert.equal(lines[1], 'segunda');
  assert.equal(lines[2].length, 4096);
  // Chunk dividido no meio da linha também respeita o teto.
  const push2 = createLineTruncator(5);
  assert.equal(push2('abc') + push2('defgh\nij'), 'abcde\nij');
});

test('core-09: runCapture trunca linha gigante de stderr, stdout intacto', async () => {
  const script = 'console.error("e".repeat(20000)); console.log("o".repeat(20000))';
  const r = await runCapture(process.execPath, ['-e', script], { maxBytes: 1024 * 1024 });
  assert.equal(r.code, 0);
  assert.equal(r.err.trim().length, 4096);
  assert.equal(r.out.trim().length, 20000, 'stdout (JSON de análise) não é truncado por linha');
});

test('core-09: overflow mata uma vez e resolve sem travar', async () => {
  const script = 'process.stdout.write("x".repeat(5*1024*1024)); setTimeout(()=>{}, 30000)';
  const started = Date.now();
  const r = await runCapture(process.execPath, ['-e', script],
    { maxBytes: 64 * 1024, timeoutMs: 20000 });
  assert.ok(Date.now() - started < 15000, 'processo morto no overflow, sem esperar o timeout');
  assert.notEqual(r.code, 0);
});

test('core-09: killTree repetido compartilha a mesma operação', async () => {
  const child = spawnManaged(process.execPath, ['-e', 'setTimeout(()=>{},30000)'], {});
  // Registrar o 'close' ANTES de matar: no Windows ele pode disparar durante
  // o await abaixo e o EventEmitter não repete o evento (timeout de 60s).
  const closed = new Promise((resolve) => child.on('close', resolve));
  const p1 = killTree(child);
  const p2 = killTree(child);
  assert.equal(p1, p2, 'segunda chamada não dispara outro taskkill');
  await p1;
  await closed;
  // Filho já morto: não mata PID reciclado.
  assert.equal(await killTree(child), false);
});

test('core-15: systemExe só aceita SystemRoot local <unidade>:\\<pasta>', () => {
  assert.equal(
    resolveSystemExe('taskkill.exe', { SystemRoot: 'D:\\Windows' }),
    'D:\\Windows\\System32\\taskkill.exe');
  for (const bad of ['\\\\evil\\share', '//evil/share', 'relativo', 'C:\\Windows\\System32\\..\\evil', '']) {
    assert.equal(
      resolveSystemExe('tar.exe', { SystemRoot: bad }),
      'C:\\Windows\\System32\\tar.exe', bad);
  }
  assert.throws(() => resolveSystemExe('..\\evil.exe', {}), /inválido/i);
});

test('sc-14: PATH do filho no Windows só tem pastas do sistema', () => {
  const p = sanitizeChildPath(
    { SystemRoot: 'C:\\Windows', PATH: 'C:\\pasta-plantada;C:\\Windows\\System32' }, 'win32');
  assert.equal(p, 'C:\\Windows\\System32;C:\\Windows;C:\\Windows\\System32\\Wbem');
  assert.doesNotMatch(p, /plantada/);
  const env = childEnv();
  assert.equal(env.ComSpec, undefined, 'ComSpec herdado não entra no filho');
});
