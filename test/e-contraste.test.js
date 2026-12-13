// Frente E: contraste WCAG 2.2 AA nos dois temas (skill contraste v2.1.0).
// As razões são calculadas dos tokens reais de src/styles.css (parse simples
// dos blocos :root e :root[data-theme="light"]) e das constantes de
// scripts/make-installer-art.js — se um token regredir abaixo de AA, falha.
// Limiares: texto normal 4.5:1; texto grande/componente/foco 3:1.
// Exceção documentada: texto desabilitado é isento na WCAG 1.4.3; aqui ele
// tem piso de regressão (opacity >= .55 e razão composta >= 2.5:1 no muted),
// e o botão primário desabilitado é cobrado em 4.5:1 mesmo assim.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const css = read('src/styles.css');

// --- parse dos tokens por tema ---
function tokenBlock(selector) {
  const start = css.indexOf(selector + '{');
  assert.notStrictEqual(start, -1, `bloco ${selector} existe`);
  const end = css.indexOf('}', start);
  const body = css.slice(start, end);
  const tokens = {};
  for (const m of body.matchAll(/--([\w-]+)\s*:\s*(#[0-9a-fA-F]{6})\b/g)) {
    tokens[m[1]] = m[2].toLowerCase();
  }
  return { body, tokens };
}
const dark = tokenBlock(':root');
const light = tokenBlock(':root[data-theme="light"]');
const THEMES = [['escuro', dark.tokens], ['claro', light.tokens]];

// --- matemática WCAG 2.2 (Ref. 01 da skill) ---
const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
function luminance(hex) {
  const lin = rgb(hex).map((v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
}
function ratio(fg, bg) {
  const [a, b] = [luminance(fg), luminance(bg)].sort((x, y) => y - x);
  return (a + 0.05) / (b + 0.05);
}
// cor composta de `fg` com opacidade `a` sobre `bg` (opacity/color-mix)
function over(fg, a, bg) {
  const f = rgb(fg); const b = rgb(bg);
  return '#' + f.map((v, i) => Math.round(a * v + (1 - a) * b[i])
    .toString(16).padStart(2, '0')).join('');
}
function check(label, fg, bg, min) {
  const r = ratio(fg, bg);
  assert.ok(r >= min, `${label}: ${fg} sobre ${bg} = ${r.toFixed(2)}:1 < ${min}:1`);
}

// pares críticos: [rótulo, token fg, token bg, mínimo]
const PAIRS = [
  ['texto principal sobre fundo (boot, corpo)', 'txt', 'bg', 4.5],
  ['texto principal sobre card', 'txt', 'card', 4.5],
  ['texto principal sobre card2 (prévia, fila)', 'txt', 'card2', 4.5],
  ['muted sobre fundo (placeholder, rodapé, progresso)', 'muted', 'bg', 4.5],
  ['muted sobre card (descrição, labels)', 'muted', 'card', 4.5],
  ['muted sobre card2 (mini, ext, detalhes de erro)', 'muted', 'card2', 4.5],
  ['muted2 sobre fundo', 'muted2', 'bg', 4.5],
  ['muted2 sobre card', 'muted2', 'card', 4.5],
  ['muted2 sobre card2', 'muted2', 'card2', 4.5],
  ['invertido: primário/toast/logo/step/chip ativo', 'bg', 'txt', 4.5],
  ['accent-txt sobre accent', 'accent-txt', 'accent', 4.5],
  ['erro: texto sobre fundo do alerta', 'error-txt', 'error-bg', 4.5],
  ['erro: chip da fila sobre item', 'error-txt', 'bg', 4.5],
  ['erro: borda do alerta sobre card', 'error-line', 'card', 3],
  ['erro: borda do alerta sobre próprio fundo', 'error-line', 'error-bg', 3],
  ['erro: borda do chip sobre item', 'error-line', 'bg', 3],
  ['sucesso: texto sobre fundo do alerta', 'success-txt', 'success-bg', 4.5],
  // sucesso é caixa invertida: a borda tem a cor do próprio fundo e o
  // limite do componente é contra o card atrás (par acima, >= 3:1).
  ['sucesso: borda sobre card', 'success-line', 'card', 3],
  ['borda de componente sobre fundo (input, quals)', 'line-strong', 'bg', 3],
  ['borda de componente sobre card (botão, url-box)', 'line-strong', 'card', 3],
  ['borda de componente sobre card2 (mini, fila)', 'line-strong', 'card2', 3],
  ['progresso: preenchimento sobre trilha', 'txt', 'line-strong', 3],
  ['atualização: borda mini.light sobre barra invertida', 'update-line', 'txt', 3],
  ['atualização: preenchimento sobre trilha', 'bg', 'update-line', 3],
  ['foco visível sobre card', 'txt', 'card', 3],
  ['foco visível sobre fundo', 'txt', 'bg', 3],
  ['foco visível sobre card2', 'txt', 'card2', 3],
];

for (const [theme, tokens] of THEMES) {
  for (const [label, fg, bg, min] of PAIRS) {
    test(`e: [${theme}] ${label} >= ${min}:1`, () => {
      assert.ok(tokens[fg], `token --${fg} existe no tema ${theme}`);
      assert.ok(tokens[bg], `token --${bg} existe no tema ${theme}`);
      check(`${theme} ${label}`, tokens[fg], tokens[bg], min);
    });
  }
}

test('e: paridade de tokens entre os dois temas', () => {
  assert.deepStrictEqual(Object.keys(light.tokens).sort(),
    Object.keys(dark.tokens).sort());
});

test('e: identidade preto/branco invertida nos dois temas', () => {
  assert.strictEqual(dark.tokens.bg, '#000000');
  assert.strictEqual(dark.tokens.txt, '#ffffff');
  assert.strictEqual(light.tokens.bg, '#ffffff');
  assert.strictEqual(light.tokens.txt, '#000000');
});

test('e: color-scheme acompanha o tema (scrollbar/controles nativos)', () => {
  assert.match(dark.body, /color-scheme:\s*dark/);
  assert.match(light.body, /color-scheme:\s*light/);
});

// --- estados compostos por opacity ---
function opacityOf(re, label) {
  const m = css.match(re);
  assert.ok(m, `${label}: regra de opacity encontrada`);
  return parseFloat(m[1]);
}

for (const [theme, t] of THEMES) {
  test(`e: [${theme}] botão primário desabilitado composto >= 4.5:1`, () => {
    const a = opacityOf(/\.btn:disabled\{opacity:([\d.]+)/, 'btn:disabled');
    // elemento inteiro com opacity sobre o card atrás dele
    check(`${theme} primário disabled`, over(t.bg, a, t.card), over(t.txt, a, t.card), 4.5);
  });
  test(`e: [${theme}] disabled muted não some (piso da isenção WCAG)`, () => {
    for (const [sel, re] of [['quals', /\.quals button:disabled\{opacity:([\d.]+)/],
      ['mini', /\.mini:disabled\{opacity:([\d.]+)/]]) {
      const a = opacityOf(re, sel);
      assert.ok(a >= 0.55, `${sel}:disabled opacity ${a} < .55`);
      check(`${theme} ${sel} disabled`, over(t.muted, a, t.card), over(t.bg, a, t.card), 2.5);
    }
  });
  test(`e: [${theme}] barra converting no vale da animação >= 3:1`, () => {
    const a = opacityOf(/@keyframes converting\{from\{opacity:([\d.]+)/, 'converting');
    check(`${theme} converting`, over(t.txt, a, t['line-strong']), t['line-strong'], 3);
  });
  test(`e: [${theme}] topbar translúcida no pior caso (sobre primário)`, () => {
    const m = css.match(/background:color-mix\(in srgb, var\(--bg\) (\d+)%, transparent\)/);
    assert.ok(m, 'topbar usa color-mix de --bg');
    const behind = over(t.bg, Number(m[1]) / 100, t.txt);
    check(`${theme} topbar muted`, t.muted, behind, 4.5);
    check(`${theme} topbar txt`, t.txt, behind, 4.5);
  });
}

// --- regras estruturais que sustentam os pares acima ---
test('e: placeholder, seleção e autofill usam token do tema', () => {
  assert.match(css, /::placeholder\{color:var\(--muted\); opacity:1\}/);
  assert.match(css, /::selection\{background:var\(--txt\); color:var\(--bg\)\}/);
  assert.match(css, /-webkit-autofill\{[^}]*-webkit-text-fill-color:var\(--txt\)/);
});

test('e: foco na barra de atualização usa a cor oposta (não some)', () => {
  assert.match(css, /\.update-bar button:focus-visible\{outline-color:var\(--bg\)\}/);
  assert.match(css, /button:focus-visible, input:focus-visible, textarea:focus-visible\{outline:2px solid var\(--txt\)/);
});

test('e: foco do nome do arquivo aparece no container (overflow hidden)', () => {
  assert.match(css, /\.name-row:focus-within\{border-color:var\(--txt\)/);
  assert.match(css, /\.url-box:focus-within\{border-color:var\(--txt\)/);
});

test('e: sub-rótulos de qualidade sem opacity (herdam cor AA do botão)', () => {
  const em = css.match(/\.quals button em\{([^}]*)\}/)[1];
  const qsz = css.match(/\.qsz\{([^}]*)\}/)[1];
  assert.doesNotMatch(em, /opacity/);
  assert.doesNotMatch(qsz, /opacity/);
});

test('e: chip/alerta de erro e sucesso só via token (sem literal de tema)', () => {
  assert.match(css, /\.qchip\.error\{color:var\(--error-txt\); border-color:var\(--error-line\); border-width:2px/);
  assert.match(css, /\.error\{background:var\(--error-bg\); border:1px solid var\(--error-line\); color:var\(--error-txt\)/);
  assert.match(css, /\.success\{background:var\(--success-bg\); border:1px solid var\(--success-line\); color:var\(--success-txt\)/);
});

test('e: nenhum literal hex fora dos blocos de token', () => {
  const semTokens = css
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/:root(?:\[data-theme="light"\])?\{[^}]*\}/g, '');
  const literais = semTokens.match(/#[0-9a-fA-F]{3,8}\b/g) || [];
  assert.deepStrictEqual(literais, [], `literais fora do token: ${literais}`);
});

test('e: bordas de componente usam --line-strong, não o divisor decorativo', () => {
  for (const sel of ['.btn{', '.url-box{', '.mini{', '.quals button{',
    '.folder-row input{', '.queue-item{', '.qchip{', '.seg{', '.bar{']) {
    const rules = [...css.matchAll(new RegExp(
      sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '[^}]*}', 'g'))].map((m) => m[0]);
    assert.ok(rules.some((r) => /var\(--line-strong\)/.test(r)),
      `${sel} usa --line-strong (regras: ${rules.join(' | ')})`);
  }
});

// --- preto/branco puro: nenhum token com matiz (R=G=B) nos dois temas ---
test('e: todo token é cinza neutro — sem azul, vermelho ou verde', () => {
  for (const [theme, tokens] of THEMES) {
    for (const [name, hex] of Object.entries(tokens)) {
      const [r, g, b] = rgb(hex);
      assert.ok(r === g && g === b, `${theme} --${name} ${hex} tem matiz`);
    }
    assert.strictEqual(tokens.card, tokens.bg, `${theme} card é a cor pura do fundo`);
    assert.strictEqual(tokens['error-txt'], tokens.txt, `${theme} erro sem cor`);
    assert.strictEqual(tokens['success-bg'], tokens.txt, `${theme} sucesso invertido`);
    assert.strictEqual(tokens['success-txt'], tokens.bg, `${theme} sucesso invertido`);
  }
  assert.ok(!css.includes('license-navy'), 'sem token azul da ativação');
});

// --- instalador (arte preto/branco + textos MUI2 sobre fundo padrão) ---
const art = read('scripts/make-installer-art.js');
const consts = {};
for (const m of art.matchAll(/const (\w+) = '(#[0-9a-fA-F]{6})'/g)) {
  consts[m[1]] = m[2].toLowerCase();
}

test('e: instalador é preto puro e branco puro, sem matiz', () => {
  assert.strictEqual(consts.BLACK, '#000000');
  assert.strictEqual(consts.WHITE, '#ffffff');
  for (const [name, hex] of Object.entries(consts)) {
    const [r, g, b] = rgb(hex);
    assert.ok(r === g && g === b, `instalador ${name} ${hex} tem matiz`);
  }
  assert.ok(!/navy|azul/i.test(art), 'sem azul na arte do instalador');
});

for (const [label, fg, bg, min] of [
  ['título branco sobre preto puro', consts.WHITE, consts.BLACK, 4.5],
  ['subtítulo muted sobre preto puro', consts.MUTED, consts.BLACK, 4.5],
  ['linha branca sobre preto puro', consts.WHITE, consts.BLACK, 3],
  // MUI2 sem override: texto padrão do Windows (preto) sobre o fundo padrão
  // do diálogo (branco nas páginas de boas-vindas/conclusão, cinza claro nas
  // demais). Premissa declarada; a prova visual final é no Windows.
  ['MUI2 texto padrão sobre branco padrão', '#000000', '#ffffff', 4.5],
  ['MUI2 texto padrão sobre cinza padrão', '#000000', '#f0f0f0', 4.5],
]) {
  test(`e: instalador ${label} >= ${min}:1`, () => check(label, fg, bg, min));
}

test('e: instalador rodapé muted com opacity composto >= 4.5:1', () => {
  const m = art.match(/font-size="8\.5"[^>]*opacity="([\d.]+)"/);
  assert.ok(m, 'rodapé da sidebar declara opacity');
  const a = parseFloat(m[1]);
  check('rodapé sobre preto', over(consts.MUTED, a, '#000000'), '#000000', 4.5);
  check('rodapé sobre preto puro', over(consts.MUTED, a, consts.BLACK), consts.BLACK, 4.5);
});
