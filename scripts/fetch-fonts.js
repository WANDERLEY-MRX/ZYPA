// Baixa Inter + JetBrains Mono (subsets latin/latin-ext) do Google Fonts
// e gera src/fonts/fonts.css apontando para arquivos locais (app 100% offline).
const fs = require('fs');
const path = require('path');

const CSS_URL = 'https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800;900&family=JetBrains+Mono:wght@400;600&display=swap';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const SUBSETS = new Set(['latin', 'latin-ext']);

async function main() {
  const outDir = path.join(__dirname, '..', 'src', 'fonts');
  fs.mkdirSync(outDir, { recursive: true });

  const res = await fetch(CSS_URL, { headers: { 'User-Agent': UA } });
  if (!res.ok) throw new Error('HTTP ' + res.status + ' ao buscar CSS de fontes');
  const css = await res.text();

  const blocks = css.split(/\/\*\s*([a-z0-9-]+)\s*\*\//i);
  const faces = [];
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
    const fontRes = await fetch(fontUrl, { headers: { 'User-Agent': UA } });
    if (!fontRes.ok) throw new Error('HTTP ' + fontRes.status + ' ao baixar ' + file);
    const buf = Buffer.from(await fontRes.arrayBuffer());
    if (buf.length > 2 * 1024 * 1024) throw new Error('Fonte grande demais: ' + file);
    fs.writeFileSync(path.join(outDir, file), buf);
    total += buf.length;
    faces.push({ family, weight, subset, file });
    console.log('ok', file, buf.length);
  }
  if (!faces.length) throw new Error('Nenhuma fonte encontrada no CSS');

  const cssOut = faces.map(f => `/* ${f.family} ${f.weight} — ${f.subset} */\n@font-face {\n  font-family: '${f.family}';\n  font-style: normal;\n  font-weight: ${f.weight};\n  font-display: swap;\n  src: url('./${f.file}') format('woff2');\n}\n`).join('\n');
  fs.writeFileSync(path.join(outDir, 'fonts.css'), cssOut);
  console.log(`OK: ${faces.length} arquivos, ${(total / 1024).toFixed(0)} KB`);
}

main().catch(e => { console.error(e); process.exit(1); });
