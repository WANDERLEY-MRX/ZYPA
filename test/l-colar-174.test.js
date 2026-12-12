'use strict';
/* Regressão 1.7.4 frente Colar: botão Colar seguia falhando no PC do
 * dono mesmo após a leitura multi-formato da 1.7.3. Causas cobertas:
 * instância antiga focada após update, fallback do navegador morto
 * pela permissão, sombreamento entre formatos, HTML/RTF incompletos,
 * clip recusado no renderer, corte de 64 KiB no meio do link,
 * fronteiras frágeis e falta de diagnóstico visível. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

const {
  extractTextFromHtml, extractTextFromRtf, readClipboardMultiFormat,
  truncateClipboardText, isClipboardReadAllowed
} = require('../lib/clipboard-text.js');
const { decideSecondInstance } = require('../lib/instance-handoff.js');
const { assertYouTubeUrl } = require('../lib/security.js');
const batch = require('../src/batch-links.js');

const noSleep = async () => {};
const read = (clip, opts) => readClipboardMultiFormat(clip, { sleep: noSleep, ...(opts || {}) });
const src = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
const LINK = 'https://youtu.be/DWHob3jGLjs';

// ---------- 1. instância antiga após update ----------
test('handoff: mesma versão só foca; versão nova relança no executável novo', () => {
  const base = {
    currentVersion: '1.7.3',
    currentExecPath: 'C:\\Users\\x\\AppData\\Local\\Programs\\ZYPA\\ZYPA.exe',
    argv: ['ZYPA.exe'], busy: false
  };
  assert.equal(decideSecondInstance({
    ...base, additionalData: { version: '1.7.3', execPath: base.currentExecPath }
  }).action, 'focus');
  const nova = decideSecondInstance({
    ...base,
    additionalData: { version: '1.7.4', execPath: 'C:\\Downloads\\ZYPA-Portable-1.7.4.exe' }
  });
  assert.equal(nova.action, 'relaunch');
  assert.equal(nova.execPath, 'C:\\Downloads\\ZYPA-Portable-1.7.4.exe');
  assert.equal(nova.reason, 'version-changed');
});

test('handoff: --updated do instalador relança no lugar; busy pede confirmação', () => {
  const base = {
    currentVersion: '1.7.3',
    currentExecPath: 'C:\\Users\\x\\AppData\\Local\\Programs\\ZYPA\\ZYPA.exe',
    argv: ['ZYPA.exe', '--updated'], additionalData: {}, busy: false
  };
  const d = decideSecondInstance(base);
  assert.equal(d.action, 'relaunch');
  assert.equal(d.execPath, base.currentExecPath);
  assert.equal(decideSecondInstance({ ...base, busy: true }).action, 'confirm-relaunch');
});

test('handoff: execPath estranho/UNC não é lançado; versão inválida só foca', () => {
  const base = {
    currentVersion: '1.7.3',
    currentExecPath: 'C:\\ZYPA\\ZYPA.exe',
    argv: [], busy: false
  };
  for (const execPath of ['C:\\Temp\\evil.exe', '\\\\servidor\\share\\ZYPA.exe', 'relativo\\ZYPA.exe', 42]) {
    const d = decideSecondInstance({ ...base, additionalData: { version: '9.9.9', execPath } });
    assert.equal(d.execPath, base.currentExecPath, String(execPath));
  }
  assert.equal(decideSecondInstance({
    ...base, additionalData: { version: 'beta', execPath: 'C:\\Downloads\\ZYPA-Portable-9.exe' }
  }).action, 'focus');
  assert.equal(decideSecondInstance(null).action, 'focus');
});

test('handoff + versão visível estão ligados no main/renderer/html', () => {
  const main = src('main.js');
  assert.match(main, /requestSingleInstanceLock\(\{\s*version: ownVersion,\s*execPath: process\.execPath\s*\}\)/);
  assert.match(main, /app\.on\('second-instance', \(_event, argv, _workingDirectory, additionalData\)/);
  assert.match(main, /app\.relaunch\(\{ execPath, args: \['--relaunched-after-update'\] \}\)/);
  assert.match(main, /title: ownVersion \? 'ZYPA v' \+ ownVersion/);
  assert.match(src('src/index.html'), /id="verLabelTop"/);
  assert.match(src('src/renderer.js'), /\$\('verLabelTop'\)\.textContent/);
});

// ---------- 2. fallback do navegador + permissão ----------
test('permissão clipboard-read: só zypa://app, todo o resto negado', () => {
  assert.equal(isClipboardReadAllowed('clipboard-read', 'zypa://app'), true);
  assert.equal(isClipboardReadAllowed('clipboard-read', 'zypa://app/index.html'), true);
  assert.equal(isClipboardReadAllowed('clipboard-read', 'https://exemplo.com'), false);
  assert.equal(isClipboardReadAllowed('clipboard-read', 'zypa://outro/index.html'), false);
  assert.equal(isClipboardReadAllowed('media', 'zypa://app/index.html'), false);
  assert.equal(isClipboardReadAllowed('clipboard-sanitized-write', 'zypa://app'), false);
  assert.equal(isClipboardReadAllowed('clipboard-read', ''), false);
  assert.equal(isClipboardReadAllowed('clipboard-read', null), false);
  const main = src('main.js');
  assert.match(main, /setPermissionRequestHandler\(\(wc, permission, callback, details\)/);
  assert.match(main, /callback\(isClipboardReadAllowed\(permission, requestingUrl\)\)/);
  assert.match(main, /setPermissionCheckHandler\(\(_wc, permission, requestingOrigin\)/);
});

// ---------- 3. sombreamento entre formatos + zero-width ----------
test('texto puro sem link não sombreia HTML/RTF com link', async () => {
  const comHtml = await read({
    readText: () => 'Título do vídeo que eu copiei',
    readHTML: () => `<a href="${LINK}">Título</a>`,
    readRTF: () => '',
    availableFormats: () => ['text/plain', 'text/html']
  });
  assert.equal(comHtml.source, 'html');
  assert.equal(batch.planPaste(comHtml.text).action, 'single');

  const comRtf = await read({
    readText: () => 'legenda sem link',
    readHTML: () => '<p>legenda sem link</p>',
    readRTF: () => `{\\rtf1 {\\field{\\*\\fldinst HYPERLINK "${LINK}"}{\\fldrslt Título}}}`
  });
  assert.equal(comRtf.source, 'rtf');
  assert.equal(batch.planPaste(comRtf.text).action, 'single');
});

test('empate de links: texto puro vence; mais links no HTML vira lote', async () => {
  const empate = await read({
    readText: () => LINK,
    readHTML: () => '<a href="https://youtu.be/outro12345">x</a>'
  });
  assert.equal(empate.source, 'text');
  assert.equal(empate.text, LINK);

  const lote = await read({
    readText: () => LINK,
    readHTML: () => `<a href="${LINK}">a</a> <a href="https://www.youtube.com/shorts/def456XYZ_-">b</a>`
  });
  assert.equal(lote.source, 'html');
  assert.equal(batch.planPaste(lote.text).action, 'batch');
});

test('zero-width space dentro do link não quebra a leitura nem o parser', async () => {
  const sujo = 'https://you\u200btu.be/DWHob3jGLjs';
  assert.equal(batch.planPaste(sujo).action, 'single');
  assert.equal(batch.planPaste('https://youtu.be/DWHo\ufeffb3jGLjs').action, 'single');
  const r = await read({ readText: () => sujo, readHTML: () => '', readRTF: () => '' });
  assert.equal(r.text, LINK);
  assert.equal(extractTextFromHtml(`<a href="${sujo}">t</a>`), LINK);
});

// ---------- 4. HTML/RTF completos ----------
test('HTML: link visível vence href de redirect/rastreio', () => {
  const html = `<a href="https://l.facebook.com/l.php?u=${encodeURIComponent('https://youtu.be/outro12345')}">${LINK}</a>`;
  const text = extractTextFromHtml(html);
  assert.equal(text, LINK);
  assert.equal(batch.planPaste(text).action, 'single');
});

test('HTML: href de redirect sozinho é desembrulhado para o destino', () => {
  const fb = `<a href="https://l.facebook.com/l.php?u=${encodeURIComponent(LINK)}">ver vídeo</a>`;
  assert.equal(extractTextFromHtml(fb), LINK);
  const gg = `<a href="https://www.google.com/url?q=${encodeURIComponent(LINK)}">ver</a>`;
  assert.equal(extractTextFromHtml(gg), LINK);
});

test('HTML: visível e href diferentes (sem redirect) entram os dois', () => {
  const html = `<p>${LINK}</p><a href="https://www.youtube.com/shorts/def456XYZ_-">short</a>`;
  assert.equal(batch.planPaste(extractTextFromHtml(html)).action, 'batch');
});

test('HTML: protocol-relative, sem esquema e aspas simples', () => {
  assert.equal(extractTextFromHtml('<a href="//www.youtube.com/watch?v=DWHob3jGLjs">t</a>'),
    'https://www.youtube.com/watch?v=DWHob3jGLjs');
  assert.equal(extractTextFromHtml("<a href='https://youtu.be/DWHob3jGLjs'>t</a>"), LINK);
  assert.equal(batch.planPaste(extractTextFromHtml('<a href="www.youtube.com/watch?v=DWHob3jGLjs">t</a>')).action, 'single');
  assert.equal(batch.planPaste(extractTextFromHtml('<a href="youtu.be/DWHob3jGLjs">t</a>')).action, 'single');
  assert.equal(extractTextFromHtml('<p>olha //youtu.be/DWHob3jGLjs aqui</p>'), LINK);
  // esquema perigoso continua fora
  assert.equal(extractTextFromHtml('<a href="javascript:alert(1)">t</a>'), 't');
});

test('RTF: HYPERLINK com aspas simples/sem aspas e link visível no fldrslt', () => {
  assert.equal(extractTextFromRtf(`{\\rtf1 {\\field{\\*\\fldinst HYPERLINK '${LINK}'}{\\fldrslt Título}}}`), LINK);
  assert.equal(extractTextFromRtf(`{\\rtf1 {\\field{\\*\\fldinst HYPERLINK ${LINK}}{\\fldrslt Título}}}`), LINK);
  assert.equal(extractTextFromRtf('{\\rtf1 {\\field{\\*\\fldinst HYPERLINK "//youtu.be/DWHob3jGLjs"}}}'), LINK);
  const visivel = `{\\rtf1 {\\field{\\*\\fldinst HYPERLINK "https://l.facebook.com/l.php?u=x"}{\\fldrslt ${LINK}}}}`;
  assert.equal(extractTextFromRtf(visivel), LINK);
});

// ---------- 5. clip + corte de 64 KiB ----------
test('youtube.com/clip/<id longo> é aceito no renderer e no main', () => {
  const clip = 'https://www.youtube.com/clip/UgkxAbCdEfGhIjKlMnOpQrStUvWxYz0123';
  const plan = batch.planPaste(clip);
  assert.equal(plan.action, 'single');
  assert.equal(plan.url, clip);
  assert.equal(assertYouTubeUrl(clip), clip);
  assert.equal(batch.planPaste('//www.youtube.com/clip/UgkxAbCdEfGhIjKlMnOp').action, 'single');
});

test('corte de 64 KiB preserva o link que estava no fim do texto gigante', () => {
  const gigante = 'x'.repeat(70 * 1024) + '\n' + LINK;
  const t0 = Date.now();
  const cut = truncateClipboardText(gigante, 64 * 1024);
  assert.ok(Date.now() - t0 < 5000, 'texto gigante não pode travar a extração');
  assert.equal(cut.truncated, true);
  assert.ok(cut.text.length <= 64 * 1024);
  assert.equal(cut.preservedUrls, 1);
  assert.equal(batch.planPaste(cut.text).action, 'single');
  assert.equal(batch.planPaste(cut.text).url, LINK);

  const semLink = truncateClipboardText('y'.repeat(70 * 1024), 64 * 1024);
  assert.equal(semLink.text.length, 64 * 1024);
  assert.equal(semLink.preservedUrls, 0);
  const curto = truncateClipboardText(LINK, 64 * 1024);
  assert.deepEqual(curto, { text: LINK, truncated: false, totalLength: LINK.length, preservedUrls: 0 });
  assert.equal(truncateClipboardText(null, NaN).text, '');
});

// ---------- 6. fronteiras frágeis ----------
test('attempts NaN/texto/Infinity não trava nem finge área vazia', async () => {
  let calls = 0;
  const clip = { readText: () => { calls++; return LINK; }, readHTML: () => '', readRTF: () => '' };
  for (const attempts of [NaN, 'abc', undefined, null]) {
    calls = 0;
    const r = await read(clip, { attempts });
    assert.equal(r.text, LINK, String(attempts));
    assert.ok(calls >= 1);
  }
  const vazio = { readText: () => '', readHTML: () => '', readRTF: () => '' };
  assert.equal((await read(vazio, { attempts: 0 })).attempts, 1);
  assert.equal((await read(vazio, { attempts: Infinity, delayMs: NaN })).reason, 'empty');
});

test('retry padrão maior que 3x: renderização atrasada na 5ª tentativa', async () => {
  let calls = 0;
  const clip = {
    readText: () => (++calls < 5 ? '' : LINK),
    readHTML: () => '', readRTF: () => ''
  };
  const r = await read(clip);
  assert.equal(r.text, LINK);
  assert.equal(r.attempts, 5);
});

test('retornos fora de contrato viram diagnóstico, não exceção nem vazio seco', async () => {
  const estranho = await read({
    readText: () => 42,
    readHTML: () => ({ html: true }),
    readRTF: () => null,
    availableFormats: () => 'text/plain'
  });
  assert.equal(estranho.text, '');
  assert.equal(estranho.reason, 'read-error');
  assert.ok(estranho.errors.some((e) => e.format === 'text' && e.name === 'NonString'));
  assert.ok(estranho.errors.some((e) => e.format === 'formats'));

  const quebrado = await read({
    readText: () => { throw new Error('travada'); },
    availableFormats: () => ['text/plain']
  });
  assert.equal(quebrado.reason, 'read-error');
  assert.deepEqual(quebrado.formats, ['text/plain']);
  assert.equal((await read(null)).reason, 'read-error');
  assert.equal((await read(undefined)).text, '');
});

test('texto sem link volta com reason no-url (aviso honesto, não "vazia")', async () => {
  const r = await read({
    readText: () => 'só uma legenda qualquer',
    readHTML: () => '', readRTF: () => '',
    availableFormats: () => ['text/plain']
  });
  assert.equal(r.reason, 'no-url');
  assert.equal(r.lengths.text, 'só uma legenda qualquer'.length);
});

function loadPreload(invokeImpl) {
  let exposed = null;
  const electronStub = {
    contextBridge: { exposeInMainWorld: (_name, api) => { exposed = api; } },
    ipcRenderer: { invoke: invokeImpl, on: () => {}, removeListener: () => {} }
  };
  const original = Module._load;
  Module._load = function (request, ...rest) {
    if (request === 'electron') return electronStub;
    return original.call(this, request, ...rest);
  };
  try {
    delete require.cache[require.resolve('../preload.js')];
    require('../preload.js');
  } finally {
    Module._load = original;
  }
  return exposed;
}

test('preload: retorno fora de contrato lança CLIPBOARD_CONTRACT (não vazio silencioso)', async () => {
  for (const bad of [null, 'texto solto', { text: 42 }, { text: '', formats: 'x' }, 7]) {
    const api = loadPreload(async () => ({ ok: true, data: bad }));
    await assert.rejects(api.readClipboard(), (e) => e.code === 'CLIPBOARD_CONTRACT');
  }
});

test('preload: contrato válido passa com diagnóstico saneado', async () => {
  const api = loadPreload(async () => ({
    ok: true,
    data: {
      text: LINK, truncated: false, totalLength: LINK.length, preservedUrls: 0,
      source: 'html', formats: ['text/html', 9], reason: 'ok',
      lengths: { text: 0, html: 120, rtf: 'x' },
      errors: [{ format: 'rtf', name: 'Error' }, 'lixo'], attempts: 2
    }
  }));
  const r = await api.readClipboard();
  assert.equal(r.text, LINK);
  assert.deepEqual(r.formats, ['text/html']);
  assert.deepEqual(r.lengths, { text: 0, html: 120, rtf: 0 });
  assert.deepEqual(r.errors, [{ format: 'rtf', name: 'Error' }]);
  assert.equal(r.attempts, 2);
});

test('main clipboard:read tem try/catch, fallback e guardas de contrato', () => {
  const main = src('main.js');
  assert.match(main, /handle\('clipboard:read', async \(\) => \{\s*let result = null;\s*try \{/);
  assert.match(main, /clipboard\.readText\(\)/);
  assert.match(main, /truncateClipboardText\(full, 64 \* 1024\)/);
  assert.match(main, /Array\.isArray\(r\.formats\)/);
  assert.match(main, /typeof r\.text === 'string'/);
});

// ---------- 7. diagnóstico visível, sem conteúdo ----------
test('pasteFailureKind: "vazia" só com prova; resto é unreadable', () => {
  assert.equal(batch.pasteFailureKind({ formats: [], errors: [], reason: 'empty' }), 'empty');
  assert.equal(batch.pasteFailureKind({ formats: ['text/html'], reason: 'empty' }), 'unreadable');
  assert.equal(batch.pasteFailureKind({ formats: [], errors: [{ format: 'text', name: 'Error' }] }), 'unreadable');
  assert.equal(batch.pasteFailureKind({ formats: [], reason: 'empty', fallbackError: 'NotAllowedError' }), 'unreadable');
  assert.equal(batch.pasteFailureKind({ text: 'legenda', reason: 'no-url' }), 'invalid');
});

test('diagnóstico copiável: metadados e log, nunca o conteúdo copiado', () => {
  const diag = batch.buildPasteDiagnostic({
    version: '1.7.4', kind: 'unreadable', source: 'html',
    formats: ['text/plain', 'text/html'],
    lengths: { text: 12, html: 340, rtf: 0 },
    attempts: 5, truncated: false, fallback: 'negado (NotAllowedError)',
    errors: [{ format: 'rtf', name: 'Error' }],
    logPath: 'C:\\Users\\x\\AppData\\Roaming\\ZYPA\\logs\\zypa.log',
    text: 'SEGREDO-DO-CLIPBOARD ' + LINK
  });
  assert.match(diag, /versão: 1\.7\.4/);
  assert.match(diag, /formatos na área de transferência: text\/plain, text\/html/);
  assert.match(diag, /tamanhos \(texto\/html\/rtf\): 12\/340\/0/);
  assert.match(diag, /log: C:\\Users\\x\\AppData\\Roaming\\ZYPA\\logs\\zypa\.log/);
  assert.ok(!diag.includes('SEGREDO-DO-CLIPBOARD'));
  assert.ok(!diag.includes(LINK));
});

test('diagnóstico na tela + botão copiar + caminho do log exposto', () => {
  const html = src('src/index.html');
  assert.match(html, /id="pasteDiag"/);
  assert.match(html, /id="btnCopyPasteDiag"/);
  assert.match(html, /id="pasteDiagLog"/);
  const renderer = src('src/renderer.js');
  assert.match(renderer, /function showPasteDiag\(info, headline\)/);
  assert.match(renderer, /pasteFailureKind/);
  assert.match(renderer, /writeClipboard\(lastPasteDiagnostic\)/);
  assert.match(src('main.js'), /logPath: \(logger && logger\.file\)/);
  // o aviso de vazia só sai pelo ramo kind === 'empty'
  assert.match(renderer, /if \(kind === 'empty'\) \{\s*toast\('A área de transferência está vazia/);
});
