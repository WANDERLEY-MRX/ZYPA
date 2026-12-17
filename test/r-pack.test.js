// Frente R: pacote distribuído minificado (anti-leitura casual do asar).
// O staging .pack é o que entra no app.asar: JS sem comentários e sem
// source map, package.json enxuto, fonte do repo intacta.
// Limite honesto: quem tem o PC pode inspecionar o Electron; a defesa
// real da licença é o servidor (token assinado, 1 PC + 1 celular, bloqueio online).
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const { preparePack, slimPackageJson } = require('../scripts/prepare-pack');

test('r: staging minificado parseia, sem comentário/source map e menor que a fonte', async (t) => {
  const dest = fs.mkdtempSync(path.join(os.tmpdir(), 'zypa-pack-'));
  t.after(() => fs.rmSync(dest, { recursive: true, force: true }));
  const stats = await preparePack(dest);
  assert.ok(stats.length >= 20, 'arquivos de texto no staging: ' + stats.length);
  const before = stats.reduce((a, s) => a + s.before, 0);
  const after = stats.reduce((a, s) => a + s.after, 0);
  assert.ok(after < before * 0.75, `minificado ${after} < 75% de ${before}`);

  for (const rel of ['main.js', 'preload.js', 'lib/license.js', 'src/renderer.js']) {
    const code = fs.readFileSync(path.join(dest, rel), 'utf8');
    new vm.Script(code, { filename: rel }); // parseia
    assert.ok(!code.includes('sourceMappingURL'), rel + ' sem source map');
    assert.ok(!code.includes('/*'), rel + ' sem comentário de bloco');
    assert.ok(code.trim().split('\n').length <= 2, rel + ' minificado de verdade');
  }
  // Globals compartilhados do renderer sobrevivem (mangle só local).
  assert.ok(fs.readFileSync(path.join(dest, 'src/batch-links.js'), 'utf8').includes('ZypaBatch'));
  assert.ok(fs.readFileSync(path.join(dest, 'src/theme-transition.js'), 'utf8').includes('ZypaTheme'));
  // HTML/CSS sem comentários.
  assert.ok(!fs.readFileSync(path.join(dest, 'src/index.html'), 'utf8').includes('<!--'));
  assert.ok(!fs.readFileSync(path.join(dest, 'src/styles.css'), 'utf8').includes('/*'));
  // package.json enxuto: sem scripts/devDeps/build, com o que o app lê.
  const pkg = JSON.parse(fs.readFileSync(path.join(dest, 'package.json'), 'utf8'));
  assert.strictEqual(pkg.main, 'main.js');
  assert.ok(pkg.version && pkg.zypa && pkg.zypa.updateUrl, 'versão e updateUrl presentes');
  assert.ok(!pkg.scripts && !pkg.devDependencies && !pkg.build, 'sem receita de build no asar');
  // Módulo minificado de licença funciona (extração de chave).
  const lic = require(path.join(dest, 'lib', 'license.js'));
  assert.strictEqual(
    lic.extractLicenseKey('oi, minha chave é ZYPA-ABCDE-FGHJK-MNPQR-STVWX valeu'),
    'ZYPA-ABCDE-FGHJK-MNPQR-STVWX');
});

test('r: build empacota o staging e fuses de integridade seguem fechados', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.deepStrictEqual(pkg.build.files,
    [{ from: '.pack', to: '.', filter: ['**/*', '!**/.zypa-pack-staging'] }]);
  assert.match(pkg.scripts.prebuild, /prepare-pack\.js/);
  assert.strictEqual(pkg.build.asar, true);
  const fuses = pkg.build.electronFuses;
  assert.strictEqual(fuses.enableEmbeddedAsarIntegrityValidation, true);
  assert.strictEqual(fuses.onlyLoadAppFromAsar, true);
  assert.strictEqual(fuses.runAsNode, false);
  assert.strictEqual(fuses.enableNodeOptionsEnvironmentVariable, false);
  assert.strictEqual(fuses.enableNodeCliInspectArguments, false);
  assert.ok(pkg.devDependencies.terser, 'terser é devDependency (não vai no asar)');
  assert.deepStrictEqual(Object.keys(slimPackageJson(pkg)).sort(),
    ['author', 'description', 'license', 'main', 'name', 'productName', 'version', 'zypa']);
});
