// Prepara o staging (.pack/) que entra no app.asar: JS minificado
// (terser, sem source map, sem comentários), HTML/CSS sem comentários e
// package.json enxuto. A fonte do repo NÃO é tocada — `npm start` e os
// testes rodam no código legível; só o pacote distribuído vai minificado.
//
// Limite honesto: minificação dificulta leitura casual do asar, não
// impede inspeção de quem tem o PC (Electron sempre pode ser aberto).
// A defesa real da licença é o servidor: token assinado, 1 PC +
// 1 celular por chave e bloqueio online. Nenhum segredo mora no app (só chaves
// públicas), então não há string secreta para proteger aqui.
//
// Uso: node scripts/prepare-pack.js [pasta-destino]  (padrão: .pack)
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');

async function minifyJs(code, name) {
  const { minify } = require('terser');
  const out = await minify(code, {
    compress: { passes: 2 },
    // toplevel:false — nomes de topo ficam (globals compartilhados entre
    // os scripts clássicos do renderer e exports do CommonJS); só os
    // nomes locais são encurtados. Propriedades nunca são renomeadas.
    mangle: { toplevel: false },
    format: { comments: false },
    sourceMap: false
  });
  if (!out || typeof out.code !== 'string' || !out.code) {
    throw new Error('minificação falhou: ' + name);
  }
  if (out.code.includes('sourceMappingURL')) {
    throw new Error('source map vazou na minificação: ' + name);
  }
  // O código minificado precisa pelo menos parsear.
  new (require('vm').Script)(out.code, { filename: name });
  return out.code;
}

function stripHtmlComments(html) {
  return html.replace(/<!--[\s\S]*?-->/g, '');
}

function stripCssComments(css) {
  // Sem strings com /* neste CSS (conferido); colapsa só espaços em branco.
  return css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\n\s*\n+/g, '\n');
}

function slimPackageJson(pkg) {
  return {
    name: pkg.name,
    productName: pkg.productName,
    version: pkg.version,
    description: pkg.description,
    main: pkg.main,
    author: pkg.author,
    license: pkg.license,
    zypa: pkg.zypa
  };
}

const PACK_MARKER = '.zypa-pack-staging';

async function preparePack(destDir) {
  const dest = path.resolve(destDir || path.join(ROOT, '.pack'));
  if (dest === ROOT || dest === path.parse(dest).root) {
    throw new Error('destino de staging inválido');
  }
  // 🔒 Nunca apagar recursivamente pasta alheia (blindagem 2026-12-17):
  // só limpa o .pack do repo, pasta vazia ou staging anterior nosso
  // (com marcador). Destino com conteúdo estranho é recusado intacto.
  if (dest !== path.join(ROOT, '.pack') && fs.existsSync(dest)) {
    const entries = fs.readdirSync(dest);
    if (entries.length > 0 && !entries.includes(PACK_MARKER)) {
      throw new Error('destino de staging com conteúdo estranho, recusado: ' + dest);
    }
  }
  fs.rmSync(dest, { recursive: true, force: true });
  fs.mkdirSync(dest, { recursive: true });
  fs.writeFileSync(path.join(dest, PACK_MARKER), 'staging do ZYPA (prepare-pack)\n');

  const stats = [];
  async function putJs(rel) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const min = await minifyJs(src, rel);
    const out = path.join(dest, rel);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, min + '\n');
    stats.push({ rel, before: src.length, after: min.length });
  }
  function putCopy(rel, transform) {
    const srcPath = path.join(ROOT, rel);
    const out = path.join(dest, rel);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    if (transform) {
      const src = fs.readFileSync(srcPath, 'utf8');
      const done = transform(src);
      fs.writeFileSync(out, done);
      stats.push({ rel, before: src.length, after: done.length });
    } else {
      fs.copyFileSync(srcPath, out);
    }
  }

  await putJs('main.js');
  await putJs('preload.js');
  for (const name of fs.readdirSync(path.join(ROOT, 'lib')).filter((n) => n.endsWith('.js')).sort()) {
    await putJs(path.join('lib', name));
  }
  for (const name of ['renderer.js', 'batch-links.js', 'theme-transition.js', 'privacy-scroll.js']) {
    await putJs(path.join('src', name));
  }
  putCopy(path.join('src', 'index.html'), stripHtmlComments);
  putCopy(path.join('src', 'styles.css'), stripCssComments);
  putCopy(path.join('src', 'fonts', 'fonts.css'), stripCssComments);
  // Allowlist de extensões: arquivo esquecido/plantado não entra no
  // instalador público (blindagem 2026-12-17).
  for (const name of fs.readdirSync(path.join(ROOT, 'src', 'fonts'))) {
    if (name === 'fonts.css') continue;
    if (!/\.(woff2|txt)$/i.test(name)) continue;
    putCopy(path.join('src', 'fonts', name));
  }
  for (const name of fs.readdirSync(path.join(ROOT, 'assets'))) {
    if (!/\.(ico|svg|png|webp)$/i.test(name)) continue;
    putCopy(path.join('assets', name));
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  fs.writeFileSync(path.join(dest, 'package.json'),
    JSON.stringify(slimPackageJson(pkg), null, 2) + '\n');
  return stats;
}

if (require.main === module) {
  preparePack(process.argv[2]).then((stats) => {
    const before = stats.reduce((a, s) => a + s.before, 0);
    const after = stats.reduce((a, s) => a + s.after, 0);
    console.log(`prepare-pack: ${stats.length} arquivos de texto, ` +
      `${Math.round(before / 1024)} KB -> ${Math.round(after / 1024)} KB (minificado, sem source map)`);
  }).catch((e) => {
    console.error('prepare-pack falhou:', e && e.message || e);
    process.exit(1);
  });
}

module.exports = { preparePack, minifyJs, stripHtmlComments, stripCssComments, slimPackageJson, PACK_MARKER };
