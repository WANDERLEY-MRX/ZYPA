'use strict';

/* Pasta do lote: vários arquivos caem numa pasta nova dentro do destino
 * escolhido, com nome curto editável. Nunca sobrescreve nem mistura com
 * pasta existente: colisão vira sufixo " (2)", " (3)"... */

const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
const MAX_NAME = 60;

function sanitizeFolderName(raw) {
  let s = String(raw == null ? '' : raw)
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '')
    .trim();
  // corta por code point: emoji no limite não vira surrogate órfão
  s = Array.from(s).slice(0, MAX_NAME).join('').replace(/[. ]+$/g, '').trim();
  if (!s) return '';
  if (RESERVED.test(s)) s = '_' + s;
  return s;
}

function suggestedBatchFolderName() {
  // Nome curto criado pelo app; o usuário renomeia depois se quiser.
  // Se já existir, createBatchFolder usa sufixo " (2)", " (3)"...
  return 'ZYPA lote';
}

/**
 * Cria a pasta do lote dentro de baseDir. Retorna { folder, name, renamed }.
 * Erros com code/message em PT-BR: BATCH_FOLDER_INVALID / _PERMISSION / _DISK.
 */
function createBatchFolder(baseDir, rawName, fs, path) {
  const name = sanitizeFolderName(rawName) || suggestedBatchFolderName();
  let candidate = name;
  for (let i = 2; i <= 1000; i++) { // (999) também é tentado
    const folder = path.join(baseDir, candidate);
    try {
      fs.mkdirSync(folder); // sem recursive: existe = EEXIST, nunca mistura
      return { folder, name: candidate, renamed: candidate !== name };
    } catch (e) {
      if (e && e.code === 'EEXIST') { candidate = `${name} (${i})`; continue; }
      const code = e && e.code;
      const err = new Error(
        code === 'ENOSPC'
          ? 'Disco cheio: não foi possível criar a pasta do lote. Libere espaço ou escolha outra pasta de destino.'
          : (code === 'EACCES' || code === 'EPERM' || code === 'EROFS')
            ? 'Sem permissão para criar a pasta do lote no destino escolhido. Escolha outra pasta onde salvar.'
            : 'Não foi possível criar a pasta do lote. Confira a pasta de destino e tente de novo.');
      err.code = code === 'ENOSPC' ? 'BATCH_FOLDER_DISK' : 'BATCH_FOLDER_PERMISSION';
      throw err;
    }
  }
  const err = new Error('Já existem muitas pastas com esse nome no destino. Escolha outro nome para a pasta do lote.');
  err.code = 'BATCH_FOLDER_INVALID';
  throw err;
}

module.exports = { sanitizeFolderName, suggestedBatchFolderName, createBatchFolder, MAX_NAME };
