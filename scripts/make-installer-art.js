// Gera a arte do instalador NSIS (build/*.bmp) a partir da identidade do ZYPA:
// preto/branco/azul forte escuro (#000C20–#0A1F44), sem amarelo/dourado.
//
// BMP aqui é exceção declarada à regra "imagem sempre WebP": o NSIS (MUI2)
// só aceita BMP nas imagens de sidebar/header — WebP não é suportado.
// Tamanhos exigidos pelo electron-builder/MUI2:
//   installerSidebar.bmp / uninstallerSidebar.bmp  164x314
//   installerHeader.bmp                            150x57
//
// Uso: node scripts/make-installer-art.js   (requer devDependency sharp)
'use strict';
const fs = require('fs');
const path = require('path');

const NAVY_DEEP = '#000C20';
const NAVY = '#0A1F44';
// Contraste (WCAG 2.2 AA): branco sobre NAVY 16.25:1, MUTED sobre NAVY
// 9.44:1 (pior ponto do gradiente). NAVY_ACCENT era #2456A6 (2.29:1 sobre
// NAVY, abaixo dos 3:1 de componente); #3570C9 da 3.34:1 sobre NAVY e
// 4.31:1 sobre preto, mantendo o azul-marinho da identidade.
const NAVY_ACCENT = '#3570C9';
const WHITE = '#FFFFFF';
const MUTED = '#B9C6DE';

// Codifica RGB cru (3 bytes/pixel, linhas de cima para baixo) como BMP 24bpp
// sem compressão, linhas de baixo para cima com padding de 4 bytes — o formato
// que o NSIS/MUI2 espera. Exportado para teste.
function encodeBmp24(rgb, width, height) {
  if (rgb.length !== width * height * 3) {
    throw new Error(`encodeBmp24: esperado ${width * height * 3} bytes, veio ${rgb.length}`);
  }
  const rowBytes = Math.ceil((width * 3) / 4) * 4;
  const pixelBytes = rowBytes * height;
  const fileSize = 54 + pixelBytes;
  const buf = Buffer.alloc(fileSize);
  buf.write('BM', 0, 'ascii');
  buf.writeUInt32LE(fileSize, 2);
  buf.writeUInt32LE(54, 10); // offset dos pixels
  buf.writeUInt32LE(40, 14); // BITMAPINFOHEADER
  buf.writeInt32LE(width, 18);
  buf.writeInt32LE(height, 22); // positivo = bottom-up
  buf.writeUInt16LE(1, 26); // planes
  buf.writeUInt16LE(24, 28); // bpp
  buf.writeUInt32LE(0, 30); // sem compressão
  buf.writeUInt32LE(pixelBytes, 34);
  buf.writeInt32LE(2835, 38); // ~72 DPI
  buf.writeInt32LE(2835, 42);
  for (let y = 0; y < height; y++) {
    const srcRow = (height - 1 - y) * width * 3;
    const dstRow = 54 + y * rowBytes;
    for (let x = 0; x < width; x++) {
      const s = srcRow + x * 3;
      const d = dstRow + x * 3;
      buf[d] = rgb[s + 2]; // B
      buf[d + 1] = rgb[s + 1]; // G
      buf[d + 2] = rgb[s]; // R
    }
  }
  return buf;
}

// Marca Z (mesma geometria de assets/icon.svg) centrada em (cx, cy), lado `size`.
function zMark(cx, cy, size) {
  const x = cx - size / 2;
  const y = cy - size / 2;
  const s = size / 512;
  return `
  <g transform="translate(${x} ${y}) scale(${s})">
    <rect x="16" y="16" width="480" height="480" rx="112" fill="#000000"/>
    <rect x="16" y="16" width="480" height="480" rx="112" fill="none" stroke="${WHITE}" stroke-width="10" opacity="0.35"/>
    <text x="256" y="358" font-family="Arial, DejaVu Sans, sans-serif" font-size="300" font-weight="900" fill="${WHITE}" text-anchor="middle" letter-spacing="-12">Z</text>
    <circle cx="388" cy="148" r="26" fill="${WHITE}"/>
  </g>`;
}

function sidebarSvg(subtitle, footer) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="164" height="314" viewBox="0 0 164 314">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="${NAVY}"/>
      <stop offset="0.55" stop-color="${NAVY_DEEP}"/>
      <stop offset="1" stop-color="#000000"/>
    </linearGradient>
  </defs>
  <rect width="164" height="314" fill="url(#bg)"/>
  <rect x="0" y="0" width="164" height="3" fill="${NAVY_ACCENT}"/>
  ${zMark(82, 86, 92)}
  <text x="82" y="178" font-family="Arial, DejaVu Sans, sans-serif" font-size="30" font-weight="900" fill="${WHITE}" text-anchor="middle" letter-spacing="6">ZYPA</text>
  <rect x="62" y="190" width="40" height="2" fill="${NAVY_ACCENT}"/>
  <text x="82" y="212" font-family="Arial, DejaVu Sans, sans-serif" font-size="10.5" fill="${MUTED}" text-anchor="middle">${subtitle[0]}</text>
  <text x="82" y="227" font-family="Arial, DejaVu Sans, sans-serif" font-size="10.5" fill="${MUTED}" text-anchor="middle">${subtitle[1]}</text>
  <text x="82" y="294" font-family="Arial, DejaVu Sans, sans-serif" font-size="8.5" fill="${MUTED}" text-anchor="middle" opacity="0.8">${footer}</text>
</svg>`;
}

function headerSvg() {
  // O header do MUI2 fica sobre fundo branco, alinhado à direita: a arte
  // desbota do branco (esquerda) para o azul-marinho (direita) para fundir.
  return `<svg xmlns="http://www.w3.org/2000/svg" width="150" height="57" viewBox="0 0 150 57">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="${WHITE}"/>
      <stop offset="0.35" stop-color="${NAVY}"/>
      <stop offset="1" stop-color="${NAVY_DEEP}"/>
    </linearGradient>
  </defs>
  <rect width="150" height="57" fill="url(#bg)"/>
  ${zMark(76, 28, 34)}
  <text x="144" y="35" font-family="Arial, DejaVu Sans, sans-serif" font-size="16" font-weight="900" fill="${WHITE}" text-anchor="end" letter-spacing="1">ZYPA</text>
</svg>`;
}

const ART = [
  { file: 'installerSidebar.bmp', width: 164, height: 314, svg: () => sidebarSvg(['Baixador de vídeos', 'e MP3 do YouTube'], 'Windows 10/11 · 64 bits') },
  { file: 'uninstallerSidebar.bmp', width: 164, height: 314, svg: () => sidebarSvg(['Desinstalar', 'o ZYPA'], 'Seus dados são mantidos') },
  { file: 'installerHeader.bmp', width: 150, height: 57, svg: headerSvg },
];

async function main() {
  let sharp;
  try {
    sharp = (await import('sharp')).default;
  } catch {
    console.error('sharp não encontrado. Rode "npm ci" (devDependency) e tente de novo.');
    process.exit(1);
  }
  const buildDir = path.join(__dirname, '..', 'build');
  fs.mkdirSync(buildDir, { recursive: true });
  for (const art of ART) {
    // Renderiza em 4x e reduz: antialiasing de texto/bordas no tamanho final.
    const { data, info } = await sharp(Buffer.from(art.svg()), { density: 288 })
      .resize(art.width, art.height)
      .flatten({ background: '#000000' })
      .raw()
      .toBuffer({ resolveWithObject: true });
    if (info.width !== art.width || info.height !== art.height || info.channels !== 3) {
      throw new Error(`${art.file}: saída inesperada ${info.width}x${info.height}x${info.channels}`);
    }
    const bmp = encodeBmp24(data, art.width, art.height);
    fs.writeFileSync(path.join(buildDir, art.file), bmp);
    console.log('OK', art.file, `${art.width}x${art.height}`, bmp.length, 'bytes');
  }
}

if (require.main === module) {
  main().catch((e) => { console.error(e); process.exit(1); });
}

module.exports = { encodeBmp24, ART };
