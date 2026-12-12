// Frente D: instalador NSIS customizado + SignPath preparado (não ativo).
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const pkg = JSON.parse(read('package.json'));

// --- Config NSIS no package.json ---
test('d: nsis assistido per-user sem admin, PT-BR, com arte e include', () => {
  const nsis = pkg.build.nsis;
  assert.strictEqual(nsis.oneClick, false, 'assistido, não one-click');
  assert.strictEqual(nsis.perMachine, false);
  assert.strictEqual(nsis.allowElevation, false, 'sem pedir admin');
  assert.strictEqual(nsis.allowToChangeInstallationDirectory, true, 'escolha de pasta');
  assert.strictEqual(nsis.deleteAppDataOnUninstall, false, 'dados preservados');
  assert.strictEqual(nsis.runAfterFinish, true, 'conclusão abre o ZYPA');
  assert.strictEqual(String(nsis.language), '1046', 'PT-BR');
  assert.strictEqual(nsis.installerSidebar, 'build/installerSidebar.bmp');
  assert.strictEqual(nsis.uninstallerSidebar, 'build/uninstallerSidebar.bmp');
  assert.strictEqual(nsis.installerHeader, 'build/installerHeader.bmp');
  assert.strictEqual(nsis.include, 'build/installer.nsh');
  assert.ok(fs.existsSync(path.join(ROOT, nsis.include)), 'installer.nsh existe');
  // BMPs são gerados no prebuild (não versionados): o gerador precisa existir
  // e estar ligado ao prebuild para o build no CI produzi-los.
  assert.ok(fs.existsSync(path.join(ROOT, 'scripts/make-installer-art.js')));
  assert.match(pkg.scripts.prebuild, /make-installer-art/);
});

// --- BMPs: header e dimensões que o MUI2 exige ---
function bmpInfo(rel) {
  const b = fs.readFileSync(path.join(ROOT, rel));
  assert.strictEqual(b.toString('ascii', 0, 2), 'BM', `${rel}: assinatura BM`);
  assert.strictEqual(b.readUInt32LE(2), b.length, `${rel}: tamanho no header confere`);
  assert.strictEqual(b.readUInt16LE(28), 24, `${rel}: 24bpp`);
  assert.strictEqual(b.readUInt32LE(30), 0, `${rel}: sem compressão`);
  const width = b.readInt32LE(18);
  const height = b.readInt32LE(22);
  const rowBytes = Math.ceil((width * 3) / 4) * 4;
  assert.strictEqual(b.length, 54 + rowBytes * height, `${rel}: pixels completos`);
  return { width, height };
}

test('d: BMPs do instalador têm as dimensões do MUI2', (t) => {
  if (!fs.existsSync(path.join(ROOT, 'build/installerSidebar.bmp'))) {
    try {
      require('child_process').execFileSync(process.execPath, [path.join(ROOT, 'scripts/make-installer-art.js')], { stdio: 'pipe' });
    } catch {
      t.skip('sharp indisponível neste ambiente; BMPs geram no prebuild/CI');
      return;
    }
  }
  assert.deepStrictEqual(bmpInfo('build/installerSidebar.bmp'), { width: 164, height: 314 });
  assert.deepStrictEqual(bmpInfo('build/uninstallerSidebar.bmp'), { width: 164, height: 314 });
  assert.deepStrictEqual(bmpInfo('build/installerHeader.bmp'), { width: 150, height: 57 });
});

test('d: encodeBmp24 gera BMP válido e rejeita tamanho errado', () => {
  const { encodeBmp24, ART } = require('../scripts/make-installer-art');
  const bmp = encodeBmp24(Buffer.alloc(2 * 2 * 3, 0x7f), 2, 2);
  assert.strictEqual(bmp.toString('ascii', 0, 2), 'BM');
  assert.strictEqual(bmp.readInt32LE(18), 2);
  assert.strictEqual(bmp.readInt32LE(22), 2);
  assert.throws(() => encodeBmp24(Buffer.alloc(3), 2, 2));
  // O gerador cobre exatamente os três arquivos que o package.json aponta.
  assert.deepStrictEqual(
    ART.map((a) => `build/${a.file}`).sort(),
    [pkg.build.nsis.installerHeader, pkg.build.nsis.installerSidebar, pkg.build.nsis.uninstallerSidebar].sort(),
  );
});

// --- installer.nsh: só hooks documentados, fluxo assistido intacto ---
test('d: installer.nsh usa hooks do electron-builder em PT-BR', () => {
  const nsh = read('build/installer.nsh');
  for (const macro of ['customWelcomePage', 'customFinishPage', 'customUnWelcomePage', 'customHeader']) {
    assert.match(nsh, new RegExp(`!macro ${macro}\\b`), `macro ${macro}`);
  }
  assert.match(nsh, /!insertmacro MUI_PAGE_WELCOME/);
  assert.match(nsh, /!insertmacro MUI_PAGE_FINISH/);
  assert.match(nsh, /!insertmacro MUI_UNPAGE_WELCOME/);
  assert.match(nsh, /Bem-vindo ao ZYPA/);
  assert.match(nsh, /Abrir o ZYPA agora/);
  assert.match(nsh, /Desinstalar o ZYPA/);
  // customFinishPage substitui a página padrão: StartApp precisa existir
  // reproduzindo o template (atalho + --updated), senão "abrir" quebra.
  assert.match(nsh, /Function StartApp/);
  assert.match(nsh, /ExecShellAsUser.*\$launchLink/);
  assert.match(nsh, /--updated/);
  // Nada de elevar, apagar dados ou redefinir páginas do template.
  assert.doesNotMatch(nsh, /RequestExecutionLevel|RMDir|DeleteRegKey|MUI_PAGE_DIRECTORY|MUI_PAGE_INSTFILES/);
});

// --- SignPath: gated, pin por SHA, antes do manifesto ---
test('d: passo SignPath gated por SIGNPATH_ENABLED e pinado por SHA', (t) => {
  const yml = read('.github/workflows/release.yml');
  if (!yml.includes('signpath/')) { t.skip('workflow SignPath ainda não publicado'); return; }
  const signAt = yml.indexOf('signpath/github-action-submit-signing-request@');
  assert.ok(signAt > -1, 'action do SignPath presente');
  assert.match(yml, /signpath\/github-action-submit-signing-request@[a-f0-9]{40} # v\d/);
  // Os três passos (upload, assinar, trocar) carregam o mesmo gate.
  const gates = yml.match(/if: vars\.SIGNPATH_ENABLED == 'true'/g) || [];
  assert.strictEqual(gates.length, 3, 'upload + assinatura + troca gated');
  assert.match(yml, /api-token: \$\{\{ secrets\.SIGNPATH_API_TOKEN \}\}/);
  assert.match(yml, /github-artifact-id: \$\{\{ steps\.upload-unsigned\.outputs\.artifact-id \}\}/);
  assert.match(yml, /wait-for-completion: true/);
  // Assinatura antes do manifesto/checksums: hash publicado é do assinado.
  assert.ok(signAt < yml.indexOf('- name: Gerar e assinar manifesto'), 'assina antes do manifesto');
  assert.ok(signAt < yml.indexOf('checksums.txt'), 'assina antes dos checksums');
});

// --- Docs: sem afirmação falsa de assinatura ---
test('d: SIGNING.md declara não-assinado e lista as pendências', () => {
  const doc = read('docs/SIGNING.md');
  assert.match(doc, /NÃO assinado/);
  assert.match(doc, /licença.*OSI|OSI/i);
  assert.match(doc, /MFA|dois fatores/i);
  assert.match(doc, /SIGNPATH_ENABLED/);
  assert.match(doc, /SIGNPATH_API_TOKEN/);
  assert.match(doc, /revisão manual/i);
  // Atribuição exata presente, mas condicionada à aprovação/assinatura real.
  assert.ok(doc.includes('Free code signing provided by SignPath.io, certificate by SignPath Foundation'));
  assert.match(doc, /não pode entrar antes|NÃO.*antes|só depois/i);
  const xml = read('docs/signpath-artifact-configuration.xml');
  assert.match(xml, /<zip-file>/);
  assert.match(xml, /ZYPA-Setup-\*\.exe/);
  assert.match(xml, /ZYPA-Portable-\*\.exe/);
  assert.match(xml, /authenticode-sign/);
});

test('d: README não afirma assinatura que ainda não existe', () => {
  const readme = read('README.md');
  // Aplicação NEGADA em 2026-12-11: sem atribuição de assinatura e sem
  // afirmar certificado que não existe (1.7.4).
  assert.doesNotMatch(readme, /Free code signing provided by SignPath/);
  assert.match(readme, /Code signing policy/);
  assert.match(readme, /negada em/);
  assert.match(readme, /não tem assinatura de código|não tem certificado de assinatura de código/);
});
