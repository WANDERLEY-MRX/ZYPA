// Decide a versão da próxima release automática (push na main).
// Regra sem loop e sem colisão:
// - Se package.json já está ACIMA da maior tag, usa o package.json
//   (bump manual minor/major feito pelo mantenedor).
// - Senão, maior tag + patch (1.6.0 -> 1.6.1 -> 1.6.2 ...).
// A versão é aplicada só no runner do CI; nenhum commit de bump é criado.
'use strict';

function parseVersion(v) {
  const m = String(v || '').trim().replace(/^v/i, '').match(/^(\d+)\.(\d+)\.(\d+)$/);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}
function compare(a, b) {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i] ? 1 : -1;
  }
  return 0;
}
function nextVersion(packageVersion, tags) {
  const pkg = parseVersion(packageVersion);
  if (!pkg) throw new Error('Versão do package.json inválida: ' + packageVersion);
  let highest = null;
  for (const tag of tags || []) {
    const v = parseVersion(tag);
    if (v && (!highest || compare(v, highest) > 0)) highest = v;
  }
  if (!highest || compare(pkg, highest) > 0) return pkg.join('.');
  return [highest[0], highest[1], highest[2] + 1].join('.');
}

if (require.main === module) {
  const pkg = require('../package.json');
  const tags = String(process.argv[2] || '').split(/[\s,]+/).filter(Boolean);
  process.stdout.write(nextVersion(pkg.version, tags) + '\n');
}

module.exports = { parseVersion, nextVersion };
