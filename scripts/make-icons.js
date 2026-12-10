// Gera icon.ico / icon-light.ico / icon-dark.ico + PNGs (tamanhos compatíveis com NSIS/Windows)
const fs = require('fs');
const path = require('path');

async function main() {
  const sharp = (await import('sharp')).default;
  const pngToIco = (await import('png-to-ico')).default;
  const assets = path.join(__dirname, '..', 'assets');
  fs.mkdirSync(assets, { recursive: true });

  const mkSvg = (bg, fg, dot) => `
  <svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 512 512">
    <rect x="8" y="8" width="496" height="496" rx="120" fill="${bg}"/>
    <rect x="8" y="8" width="496" height="496" rx="120" fill="none" stroke="${fg}" stroke-width="14" opacity="0.3"/>
    <text x="252" y="362" font-family="Arial, sans-serif" font-size="300" font-weight="900" fill="${fg}" text-anchor="middle">Z</text>
    <circle cx="386" cy="146" r="28" fill="${dot}"/>
  </svg>`;

  const variants = [
    { name: 'icon', bg: '#000000', fg: '#ffffff', dot: '#ffffff' },
    { name: 'icon-dark', bg: '#000000', fg: '#ffffff', dot: '#ffffff' },
    { name: 'icon-light', bg: '#ffffff', fg: '#000000', dot: '#000000' },
  ];
  const sizes = [16, 24, 32, 48, 64, 128, 256];

  for (const v of variants) {
    const svg = mkSvg(v.bg, v.fg, v.dot);
    const pngs = [];
    for (const s of sizes) {
      const p = path.join(assets, `.tmp-${v.name}-${s}.png`);
      await sharp(Buffer.from(svg)).resize(s, s).png().toFile(p);
      pngs.push(p);
    }
    const buf = await pngToIco(pngs);
    fs.writeFileSync(path.join(assets, `${v.name}.ico`), buf);
    for (const p of pngs) { try { fs.unlinkSync(p); } catch {} }
    // PNG de preview 256
    await sharp(Buffer.from(svg)).resize(256, 256).png().toFile(path.join(assets, `${v.name}-256.png`));
    console.log('OK', v.name + '.ico', buf.length + ' bytes');
  }
  console.log('Icons prontos em assets/');
}
main().catch(e => { console.error(e); process.exit(1); });
