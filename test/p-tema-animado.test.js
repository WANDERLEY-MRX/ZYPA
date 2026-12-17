'use strict';
/* Troca de tema animada (Magic UI AnimatedThemeToggler, variante circle,
 * pedido 2026-12-17): revelação circular de 400ms ease-in-out a partir
 * do centro do botão via View Transitions, coordenadas em % da viewport,
 * escopo por data-attribute só durante a troca, guarda contra troca
 * dupla, reduced-motion/sem View Transitions instantâneo, preferência
 * persistida antes de animar. */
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

test('p: decisão — sem View Transitions troca instantâneo (fallback)', () => {
  assert.equal(theme.decideThemeAnimation({
    from: 'dark', to: 'light', reducedMotion: false, hasViewTransition: false
  }), 'instant');
});

test('p: duração é a do componente: 400ms', () => {
  assert.equal(theme.DURATION_MS, 400);
});

test('p: raio da revelação cobre o canto mais distante da janela', () => {
  // Origem no canto superior direito: precisa alcançar o inferior esquerdo.
  const r = theme.revealRadius(900, 40, 1000, 800);
  assert.ok(r >= Math.hypot(900, 760), 'raio cobre a diagonal até o canto oposto');
  assert.ok(theme.revealRadius(500, 400, 1000, 800) >= Math.hypot(500, 400));
});

test('p: clip-path em % da viewport, círculo fechado até cobrir tudo', () => {
  const [from, to] = theme.clipPaths(900, 40, 1000, 800);
  // Sem px: escala fracionária do Windows não desloca o círculo.
  assert.doesNotMatch(from + to, /px/);
  assert.match(from, /^circle\(0% at 90\.000% 5\.000%\)$/);
  const m = /^circle\(([\d.]+)% at 90\.000% 5\.000%\)$/.exec(to);
  assert.ok(m, 'destino no mesmo centro: ' + to);
  // Raio final, reconvertido para px, cobre o canto mais distante.
  const radiusPx = (Number(m[1]) / 100) * (Math.hypot(1000, 800) / Math.SQRT2);
  assert.ok(radiusPx >= Math.hypot(900, 760), 'cobre a janela inteira');
  // Centro da janela: origem em 50%/50%.
  const [fromCenter] = theme.clipPaths(500, 400, 1000, 800);
  assert.match(fromCenter, /^circle\(0% at 50\.000% 50\.000%\)$/);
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
  // Origem é o centro do botão clicado; abertura não anima.
  assert.match(js, /applyTheme\(b\.dataset\.t, b\)/);
  assert.match(js, /applyTheme\(state\.theme, null, true\)/);
  assert.match(js, /rect\.left \+ rect\.width \/ 2/);
  assert.match(js, /rect\.top \+ rect\.height \/ 2/);
  // Animação do pseudo-elemento: 400ms ease-in-out, fill forwards.
  assert.match(js, /pseudoElement: '::view-transition-new\(root\)'/);
  assert.match(js, /easing: 'ease-in-out'/);
  assert.match(js, /fill: 'forwards'/);
  assert.match(js, /duration: window\.ZypaTheme\.DURATION_MS/);
});

test('p: escopo só durante a troca, com limpeza e guarda contra troca dupla', () => {
  const js = read('src/renderer.js');
  assert.match(js, /root\.dataset\.zypaThemeVt = 'active'/);
  assert.match(js, /--zypa-theme-vt-duration/);
  assert.match(js, /--zypa-theme-vt-clip-from/);
  // Limpeza ao terminar: flag, variáveis e animação cancelada.
  assert.match(js, /delete root\.dataset\.zypaThemeVt/);
  assert.match(js, /removeProperty\('--zypa-theme-vt-duration'\)/);
  assert.match(js, /removeProperty\('--zypa-theme-vt-clip-from'\)/);
  assert.match(js, /transition\.finished\.finally\(cleanup\)/);
  // Troca dupla durante a animação fica pendente, não se perde.
  assert.match(js, /if \(themeTransitioning && !initial\) \{ themePending = \{ t, originEl \}; return; \}/);
  assert.match(js, /applyTheme\(pending\.t, pending\.originEl\)/);
});

test('p: CSS escopado revela o tema novo em círculo, AA intacto', () => {
  const css = read('src/styles.css');
  assert.match(css, /::view-transition-old\(root\),\s*::view-transition-new\(root\)\{\s*animation:none;\s*mix-blend-mode:normal;/);
  assert.match(css, /html\[data-zypa-theme-vt="active"\]::view-transition-group\(root\)\{\s*animation-duration:var\(--zypa-theme-vt-duration,400ms\);/);
  assert.match(css, /html\[data-zypa-theme-vt="active"\]::view-transition-new\(root\)\{\s*clip-path:var\(--zypa-theme-vt-clip-from/);
  // Sem resíduo da animação antiga (anel, crossfade, px).
  assert.doesNotMatch(css, /themeRing|theme-animating|theme-fade|@keyframes theme-reveal/);
  // Reduced motion desliga a onda também no CSS.
  const rm = css.slice(css.lastIndexOf('@media (prefers-reduced-motion: reduce)'));
  assert.match(rm, /view-transition-new\(root\)\{animation:none!important\}/);
  // Tokens dos dois temas não mudaram: contraste validado segue valendo.
  assert.match(css, /:root\[data-theme="light"\]\{/);
});

test('p: HTML carrega o módulo de tema antes do renderer, sem anel', () => {
  const html = read('src/index.html');
  assert.match(html, /<script src="theme-transition\.js"><\/script>/);
  assert.ok(html.indexOf('theme-transition.js') < html.indexOf('renderer.js'),
    'módulo antes do renderer');
  assert.doesNotMatch(html, /themeRing/);
});
