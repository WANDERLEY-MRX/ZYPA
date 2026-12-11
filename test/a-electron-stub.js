'use strict';

// Helper dos testes a-*: carrega lib/binaries.js / lib/updater.js fora do
// Electron, interceptando require('electron'), './net-download' e
// './update-pubkey'. Não é um arquivo *.test.js de propósito.

const Module = require('module');
const path = require('path');

const LIB = path.join(__dirname, '..', 'lib');

function loadLib(name, stubs) {
  const target = path.join(LIB, name);
  // Recarrega do zero para zerar estado de módulo (pending, locks, caches).
  for (const key of Object.keys(require.cache)) {
    if (key.startsWith(LIB)) delete require.cache[key];
  }
  const original = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === 'electron' && stubs.electron) return stubs.electron;
    if (request === './net-download' && stubs.netDownload) return stubs.netDownload;
    if (request === './update-pubkey' && stubs.updatePubkey) return stubs.updatePubkey;
    if (request === './runner' && stubs.runner) return stubs.runner;
    return original.apply(this, arguments);
  };
  try {
    return require(target);
  } finally {
    Module._load = original;
  }
}

module.exports = { loadLib };
