'use strict';

/* Decisão e geometria puras da animação de troca de tema (claro/escuro).
 * Roda no renderer (script clássico) e nos testes Node (require).
 * A animação em si é do renderer + CSS: revelação circular (variante
 * circle) expandindo do centro do botão de tema via View Transitions,
 * adaptada do AnimatedThemeToggler do Magic UI (Nazam Kalsi).
 * Aqui só mora a regra testável:
 * - reduced-motion, abertura do app, mesmo tema real ou sem
 *   View Transitions: troca instantânea;
 * - com View Transitions: círculo de 400ms ease-in-out a partir do botão.
 * Coordenadas em % da viewport, nunca px: em escala fracionária do
 * Windows (ex.: 150%) o clip-path em px do ::view-transition-new(root)
 * cai na posição errada na primeira transição. */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.ZypaTheme = api;
})(typeof window !== 'undefined' ? window : null, function () {
  function decideThemeAnimation(opts) {
    const o = opts || {};
    if (o.initial) return 'instant';
    if (!o.from || !o.to || o.from === o.to) return 'instant';
    if (o.reducedMotion) return 'instant';
    if (o.hasViewTransition) return 'view-transition';
    return 'instant';
  }

  // Raio que cobre a janela inteira a partir do ponto de origem:
  // distância até o canto mais distante.
  function revealRadius(x, y, width, height) {
    const dx = Math.max(x, width - x);
    const dy = Math.max(y, height - y);
    return Math.ceil(Math.hypot(dx, dy));
  }

  // clip-path inicial/final do círculo, em % da viewport.
  // O raio em % do circle() resolve contra hypot(w, h) / sqrt(2) da
  // caixa de referência, então convertemos o raio em px para essa base.
  function clipPaths(x, y, width, height) {
    const w = Math.max(1, width);
    const h = Math.max(1, height);
    const cx = (x / w) * 100;
    const cy = (y / h) * 100;
    const radiusPct =
      (revealRadius(x, y, w, h) / (Math.hypot(w, h) / Math.SQRT2)) * 100;
    const at = cx.toFixed(3) + '% ' + cy.toFixed(3) + '%';
    return [
      'circle(0% at ' + at + ')',
      'circle(' + radiusPct.toFixed(3) + '% at ' + at + ')'
    ];
  }

  return { decideThemeAnimation, revealRadius, clipPaths, DURATION_MS: 400 };
});
