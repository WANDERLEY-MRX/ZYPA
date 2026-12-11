'use strict';

/**
 * Erro com código estável usado entre main e renderer.
 * `message` é sempre seguro para exibir ao usuário final.
 */
class AppError extends Error {
  constructor(code, message, details) {
    // Mensagem exibível e logável: sem controles/ANSI, com teto de tamanho.
    super(String(message || 'Ocorreu um erro.')
      .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
      .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
      .slice(0, 1200));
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
  if (isAppError(e)) {
    const out = { ok: false, code: e.code, message: e.message };
    if (typeof e.details === 'string' && e.details) out.details = e.details.slice(0, 4000);
    return out;
  }
  return { ok: false, code: 'INTERNAL', message: 'Ocorreu um erro inesperado. Tente novamente.' };
}

module.exports = { AppError, isAppError, toPublicError };
