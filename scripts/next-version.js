// Decide a versão da próxima release automática (push na main).
// Regra sem loop e sem colisão:
// - Se package.json já está ACIMA da maior tag, usa o package.json
//   (bump manual minor/major feito pelo mantenedor).
// - Senão, maior tag + patch (1.6.0 -> 1.6.1 -> 1.6.2 ...).
// A versão é aplicada só no runner do CI; nenhum commit de bump é criado.
//
// 🔒 Tag futura envenenada (ex.: v99.0.0 plantada) não pode sequestrar a
// numeração: tags com major acima de package.major + 1, ou componentes
// absurdos, são ignoradas. Bump major legítimo passa antes pelo
// package.json (regra acima), então nenhuma release real é afetada.
'use strict';

const MAX_COMPONENT = 99999;

function parseVersion(v) {
  const m = String(v || '').trim().replace(/^v/i, '').match(/^(\d{1,6})\.(\d{1,6})\.(\d{1,6})$/);
  if (!m) return null;
  const parts = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (parts.some((n) => !Number.isSafeInteger(n) || n > MAX_COMPONENT)) return null;
  return parts;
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
    if (!v) continue;
    // 🔒 Anti-envenenamento: major muito acima do package.json é tag plantada
    // ou erro; ignorar em vez de pular a numeração para sempre.
    if (v[0] > pkg[0] + 1) continue;
    // minor/patch absurdos tambem sequestram a numeracao (v1.99.0)
    if (v[0] === pkg[0] && v[1] > pkg[1] + 24) continue;
    if (v[0] === pkg[0] && v[1] === pkg[1] && v[2] > pkg[2] + 999) continue;
    if (v[2] >= MAX_COMPONENT) continue; // overflow de patch colidiria
    if (!highest || compare(v, highest) > 0) highest = v;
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
