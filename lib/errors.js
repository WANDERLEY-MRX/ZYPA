'use strict';

/**
 * Erro com código estável usado entre main e renderer.
 * `message` é sempre seguro para exibir ao usuário final.
 */
class AppError extends Error {
  constructor(code, message, details) {
    super(message || 'Ocorreu um erro.');
    this.name = 'AppError';
    this.code = String(code || 'UNKNOWN');
    this.details = details;
  }
}

function isAppError(e) {
  // 🔒 SEGURANÇA: só AppError nosso; erro do Node (fs etc.) com code+message
  // não atravessa cru para o renderer (vazava caminho interno).
  return e instanceof AppError;
}

/** Converte qualquer erro em payload seguro para o renderer (sem stack, sem caminho interno). */
function toPublicError(e) {
  if (isAppError(e)) return { ok: false, code: e.code, message: e.message };
  return { ok: false, code: 'INTERNAL', message: 'Ocorreu um erro inesperado. Tente novamente.' };
}

module.exports = { AppError, isAppError, toPublicError };
