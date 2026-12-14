'use strict';

// Aceite da privacidade só depois de rolar até o fim.
// Mecanismo puro: o renderer usa, o teste prova. Margem pequena para
// não exigir o último pixel; conteúdo que já cabe inteiro libera.
(function (global) {
  var PRIVACY_VERSION = '2026-12-13.2';
  var BOTTOM_MARGIN_PX = 24;

  function isScrolledToBottom(el, marginPx) {
    if (!el) return false;
    var margin = typeof marginPx === 'number' ? marginPx : BOTTOM_MARGIN_PX;
    var scrollTop = Number(el.scrollTop) || 0;
    var clientHeight = Number(el.clientHeight) || 0;
    var scrollHeight = Number(el.scrollHeight) || 0;
    if (scrollHeight <= clientHeight) return true;
    return scrollTop + clientHeight >= scrollHeight - margin;
  }

  function scrollProgress(el) {
    if (!el) return 0;
    var max = (Number(el.scrollHeight) || 0) - (Number(el.clientHeight) || 0);
    if (max <= 0) return 1;
    var p = (Number(el.scrollTop) || 0) / max;
    return Math.max(0, Math.min(1, p));
  }

  function needsAcceptance(acceptedVersion) {
    return acceptedVersion !== PRIVACY_VERSION;
  }

  var api = {
    PRIVACY_VERSION: PRIVACY_VERSION,
    BOTTOM_MARGIN_PX: BOTTOM_MARGIN_PX,
    isScrolledToBottom: isScrolledToBottom,
    scrollProgress: scrollProgress,
    needsAcceptance: needsAcceptance
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.ZypaPrivacy = api;
})(typeof window !== 'undefined' ? window : globalThis);
