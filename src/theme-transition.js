'use strict';

/* Decisão pura da animação de troca de tema (claro/escuro).
 * Roda no renderer (script clássico) e nos testes Node (require).
 * A animação em si é do renderer + CSS (View Transitions com revelação
 * circular a partir do botão); aqui só mora a regra testável:
 * - reduced-motion, abertura do app ou mesmo tema real: instantâneo;
 * - com View Transitions: revelação circular na tela inteira;
 * - sem View Transitions: crossfade de superfícies (fallback). */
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
    return 'fade';
  }

  // Raio que cobre a janela inteira a partir do ponto de origem:
  // distância até o canto mais distante.
  function revealRadius(x, y, width, height) {
    const dx = Math.max(x, width - x);
    const dy = Math.max(y, height - y);
    return Math.ceil(Math.hypot(dx, dy));
  }

  return { decideThemeAnimation, revealRadius, DURATION_MS: 650 };
});
