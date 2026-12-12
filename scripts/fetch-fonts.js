// Baixa Inter + JetBrains Mono (subsets latin/latin-ext) do Google Fonts
// e gera src/fonts/fonts.css apontando para arquivos locais (app 100% offline).
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// SHA-256 pinado de cada fonte (arquivos atuais em src/fonts). Se o Google
// trocar o arquivo, o script FALHA em vez de embarcar fonte nova sem revisão:
// confira a origem/licença e atualize o pin de propósito. Pesos da mesma
// família/subset são o mesmo arquivo variável, por isso hashes repetem.
const FONT_SHA256 = {
  'inter-latin': '7607354f1c7c3affaa83d5efbc70b35528d5f4a9d2976f5537c21a5ffc9caa90',
  'inter-latin-ext': '8bfb02595f5ea5b0869793008207c2b3cd9f8bebb4760c53f761c23c5d80b110',
  'jetbrains-mono-latin': '83c005d49d8a6a50474c73a5a36ac0468076e9c4a29da7bdb14995d80560a5be',
  'jetbrains-mono-latin-ext': 'db5ff4db83e580426280e9337a58dc57d3a83784a1b03ad80914651594441d52'
};

const CSS_URL = 'https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800;900&family=JetBrains+Mono:wght@400;600&display=swap';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const SUBSETS = new Set(['latin', 'latin-ext']);

async function main() {
  const outDir = path.join(__dirname, '..', 'src', 'fonts');
  fs.mkdirSync(outDir, { recursive: true });

  const res = await fetch(CSS_URL, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error('HTTP ' + res.status + ' ao buscar CSS de fontes');
  const css = await res.text();

  const blocks = css.split(/\/\*\s*([a-z0-9-]+)\s*\*\//i);
  const faces = [];
  const pendingWrites = []; // só grava depois de TODAS conferirem o pin
  let total = 0;
  for (let i = 1; i < blocks.length; i += 2) {
    const subset = blocks[i].toLowerCase();
    if (!SUBSETS.has(subset)) continue;
    const block = blocks[i + 1] || '';
    const family = (block.match(/font-family:\s*'([^']+)'/) || [])[1];
    const weight = (block.match(/font-weight:\s*(\d+)/) || [])[1];
    const url = (block.match(/src:\s*url\(([^)]+)\)/) || [])[1];
    if (!family || !weight || !url) continue;
    // 🔒 Só as famílias esperadas e só do host oficial de arquivos.
    if (!['Inter', 'JetBrains Mono'].includes(family)) continue;
    const fontUrl = new URL(url);
    if (fontUrl.protocol !== 'https:' || fontUrl.hostname !== 'fonts.gstatic.com') {
      throw new Error('URL de fonte fora da allowlist: ' + fontUrl.hostname);
    }
    const slug = family.toLowerCase().replace(/\s+/g, '-');
    const file = `${slug}-${subset}-${weight}.woff2`;
    const fontRes = await fetch(fontUrl, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(30000) });
    if (!fontRes.ok) throw new Error('HTTP ' + fontRes.status + ' ao baixar ' + file);
    const buf = Buffer.from(await fontRes.arrayBuffer());
    if (buf.length > 2 * 1024 * 1024) throw new Error('Fonte grande demais: ' + file);
    const expected = FONT_SHA256[slug + '-' + subset];
    const got = crypto.createHash('sha256').update(buf).digest('hex');
    if (!expected || got !== expected) {
      throw new Error('SHA-256 da fonte ' + file + ' não confere com o pin (' + got.slice(0, 12) +
        '…). Se o Google atualizou a fonte, revise e atualize FONT_SHA256.');
    }
    pendingWrites.push({ file, buf });
    total += buf.length;
    faces.push({ family, weight, subset, file });
    console.log('ok', file, buf.length);
  }
  if (!faces.length) throw new Error('Nenhuma fonte encontrada no CSS');
  for (const w of pendingWrites) fs.writeFileSync(path.join(outDir, w.file), w.buf);

  const cssOut = faces.map(f => `/* ${f.family} ${f.weight} — ${f.subset} */\n@font-face {\n  font-family: '${f.family}';\n  font-style: normal;\n  font-weight: ${f.weight};\n  font-display: swap;\n  src: url('./${f.file}') format('woff2');\n}\n`).join('\n');
  fs.writeFileSync(path.join(outDir, 'fonts.css'), cssOut);
  console.log(`OK: ${faces.length} arquivos, ${(total / 1024).toFixed(0)} KB`);
}

if (require.main === module) {
  main().catch(e => { console.error(e); process.exit(1); });
}
module.exports = { FONT_SHA256 };
