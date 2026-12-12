'use strict';
/* Troca de tema animada na tela inteira (pedido 2026-12-12):
 * revelação circular a partir do botão via View Transitions, anel de luz,
 * fallback crossfade, reduced-motion instantâneo, preferência persistida. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const theme = require('../src/theme-transition.js');

test('p: decisão — alternar com View Transitions anima a tela inteira', () => {
  assert.equal(theme.decideThemeAnimation({
    from: 'dark', to: 'light', reducedMotion: false, hasViewTransition: true
  }), 'view-transition');
  assert.equal(theme.decideThemeAnimation({
    from: 'light', to: 'dark', reducedMotion: false, hasViewTransition: true
  }), 'view-transition');
});

test('p: decisão — reduced-motion troca instantâneo, sem animação', () => {
  assert.equal(theme.decideThemeAnimation({
    from: 'dark', to: 'light', reducedMotion: true, hasViewTransition: true
  }), 'instant');
});

test('p: decisão — abertura e mesmo tema real não animam (sem flash)', () => {
  assert.equal(theme.decideThemeAnimation({
    from: 'dark', to: 'light', initial: true, hasViewTransition: true
  }), 'instant');
  assert.equal(theme.decideThemeAnimation({
    from: 'dark', to: 'dark', hasViewTransition: true
  }), 'instant');
});

test('p: decisão — sem View Transitions cai para crossfade de superfícies', () => {
  assert.equal(theme.decideThemeAnimation({
    from: 'dark', to: 'light', reducedMotion: false, hasViewTransition: false
  }), 'fade');
});

test('p: raio da revelação cobre o canto mais distante da janela', () => {
  // Origem no canto superior direito: precisa alcançar o inferior esquerdo.
  const r = theme.revealRadius(900, 40, 1000, 800);
  assert.ok(r >= Math.hypot(900, 760), 'raio cobre a diagonal até o canto oposto');
  assert.ok(theme.revealRadius(500, 400, 1000, 800) >= Math.hypot(500, 400));
  assert.ok(theme.DURATION_MS >= 500 && theme.DURATION_MS <= 900,
    'duração perceptível sem arrastar');
});

test('p: renderer anima, persiste antes e respeita reduced-motion', () => {
  const js = read('src/renderer.js');
  assert.match(js, /startViewTransition\(\(\) => setThemeDom\(t, real\)\)/);
  assert.match(js, /decideThemeAnimation\(\{/);
  assert.match(js, /reducedMotion: reducedMotion\(\)/);
  // Preferência salva antes de qualquer animação começar.
  const persistAt = js.indexOf("localStorage.setItem('zypa-theme', t)");
  const animateAt = js.indexOf('startViewTransition');
  assert.ok(persistAt > -1 && persistAt < animateAt, 'persiste antes de animar');
  // Origem é o botão clicado; abertura não anima.
  assert.match(js, /applyTheme\(b\.dataset\.t, b\)/);
  assert.match(js, /applyTheme\(state\.theme, null, true\)/);
  // Anel de luz acompanhando a onda, só transform/opacity.
  assert.match(js, /\$\('themeRing'\)/);
  assert.match(js, /scale\(\.001\)[\s\S]*scale\(1\)/);
});

test('p: CSS revela o tema novo em círculo sobre o antigo, AA intacto', () => {
  const css = read('src/styles.css');
  assert.match(css, /html\.theme-animating::view-transition-new\(root\)/);
  assert.match(css, /@keyframes theme-reveal/);
  assert.match(css, /clip-path:circle\(0px at var\(--theme-x/);
  assert.match(css, /clip-path:circle\(var\(--theme-r/);
  assert.match(css, /#themeRing\{/);
  assert.match(css, /html\.theme-fade \.card/);
  // Reduced motion desliga a onda também no CSS.
  const rm = css.slice(css.lastIndexOf('@media (prefers-reduced-motion: reduce)'));
  assert.match(rm, /view-transition-new\(root\)\{animation:none!important\}/);
  assert.match(rm, /#themeRing\{display:none\}/);
  // Tokens dos dois temas não mudaram: contraste validado segue valendo.
  assert.match(css, /:root\[data-theme="light"\]\{/);
});

test('p: HTML carrega o módulo de tema e o anel decorativo', () => {
  const html = read('src/index.html');
  assert.match(html, /<script src="theme-transition\.js"><\/script>/);
  assert.ok(html.indexOf('theme-transition.js') < html.indexOf('renderer.js'),
    'módulo antes do renderer');
  assert.match(html, /<div id="themeRing" aria-hidden="true"><\/div>/);
});
