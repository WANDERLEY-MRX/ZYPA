'use strict';

/* Instância antiga após atualização (botão Colar "não corrigido").
 *
 * O lock de instância única fazia a abertura da versão NOVA só focar a
 * janela da versão VELHA ainda rodando (renderer velho, bug velho) — o
 * usuário atualizava, abria o ZYPA e via o app antigo sem saber.
 *
 * Correção: cada abertura anuncia {version, execPath} no lock. Se a
 * segunda abertura é de OUTRA versão (portátil novo ao lado do velho
 * aberto) ou veio do instalador com --updated (arquivos trocados no
 * lugar), a instância velha se relança a partir do executável novo e
 * sai — quem fica na tela é o renderer novo. Mesma versão = só focar,
 * como sempre. Decisão pura e testável; o main executa.
 *
 * Segurança: o execPath anunciado só é aceito se for caminho absoluto,
 * sem UNC, e o nome do arquivo for do ZYPA (ZYPA.exe,
 * ZYPA-Portable-x.y.z.exe…) ou igual ao executável atual. Nenhum
 * argumento da segunda abertura é repassado ao relançamento. */

const VERSION_RE = /^\d+\.\d+\.\d+$/;
const ZYPA_EXE_RE = /^ZYPA(?:[-_ .].*)?\.exe$/i;

function basenameOf(p) {
  return String(p || '').split(/[\\/]/).filter(Boolean).pop() || '';
}

function validExecPath(p, currentExecPath) {
  if (typeof p !== 'string' || !p || p.length > 1024) return '';
  if (/^[\\/]{2}/.test(p)) return ''; // UNC nunca
  const isAbsolute = /^[A-Za-z]:[\\/]/.test(p) || p.startsWith('/');
  if (!isAbsolute) return '';
  const base = basenameOf(p);
  if (ZYPA_EXE_RE.test(base)) return p;
  if (currentExecPath && base && base === basenameOf(currentExecPath)) return p;
  return '';
}

/**
 * Decide o que fazer numa segunda abertura.
 * Entrada: { currentVersion, currentExecPath, argv, additionalData, busy }
 * Saída: { action: 'focus'|'relaunch'|'confirm-relaunch', execPath,
 *          incomingVersion, reason }
 * busy (download/análise rodando) pede confirmação antes de reiniciar.
 */
function decideSecondInstance(input) {
  const o = input && typeof input === 'object' ? input : {};
  const currentVersion = typeof o.currentVersion === 'string' ? o.currentVersion : '';
  const currentExecPath = typeof o.currentExecPath === 'string' ? o.currentExecPath : '';
  const argv = Array.isArray(o.argv) ? o.argv.filter((a) => typeof a === 'string') : [];
  const data = o.additionalData && typeof o.additionalData === 'object' ? o.additionalData : {};

  const incomingVersion = typeof data.version === 'string' && VERSION_RE.test(data.version)
    ? data.version : '';
  const updatedFlag = argv.includes('--updated');
  const versionChanged = !!(incomingVersion && currentVersion && incomingVersion !== currentVersion);

  if (!updatedFlag && !versionChanged) {
    return { action: 'focus', execPath: '', incomingVersion, reason: 'same-version' };
  }
  // --updated sem execPath anunciado (versão antiga abrindo a nova):
  // os arquivos foram trocados no lugar, relançar o próprio caminho já
  // sobe o renderer novo.
  const execPath = validExecPath(data.execPath, currentExecPath) || currentExecPath;
  if (!execPath) {
    return { action: 'focus', execPath: '', incomingVersion, reason: 'no-exec-path' };
  }
  return {
    action: o.busy ? 'confirm-relaunch' : 'relaunch',
    execPath,
    incomingVersion,
    reason: updatedFlag ? 'updated-flag' : 'version-changed'
  };
}

module.exports = { decideSecondInstance, validExecPath };
