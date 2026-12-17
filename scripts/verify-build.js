// Verifica o pacote gerado: asar, binários embutidos, fuses, manifesto e hashes.
// Uso: node scripts/verify-build.js
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const asar = require('@electron/asar');
const { getCurrentFuseWire, FuseV1Options, FuseState } = require('@electron/fuses');
const { verifyManifestSignature } = require('../lib/version');
const { publicKey } = require('../lib/update-pubkey');
const { assertAllowedDownloadUrl } = require('../lib/urls');

const ROOT = path.join(__dirname, '..');
const pkg = require(path.join(ROOT, 'package.json'));
const pins = require('./binaries.json');
const version = pkg.version;
const dist = path.join(ROOT, 'dist');
const unpacked = path.join(dist, 'win-unpacked');
const setup = path.join(dist, `ZYPA-Setup-${version}.exe`);
const portable = path.join(dist, `ZYPA-Portable-${version}.exe`);

let failures = 0;
function ok(msg) { console.log('  ok   ' + msg); }
function fail(msg) { failures++; console.error('  FALHA ' + msg); }
function check(cond, msg) { cond ? ok(msg) : fail(msg); }

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function hasMz(file) {
  try {
    const fd = fs.openSync(file, 'r');
    const b = Buffer.alloc(2);
    fs.readSync(fd, b, 0, 2, 0);
    fs.closeSync(fd);
    return b[0] === 0x4d && b[1] === 0x5a;
  } catch {
    return false;
  }
}

async function main() {
  console.log('ZYPA verify — versão ' + version);

  console.log('\n[1] Artefatos');
  check(fs.existsSync(setup), 'instalador NSIS existe');
  check(fs.existsSync(portable), 'portátil existe');
  if (fs.existsSync(setup)) {
    const mb = fs.statSync(setup).size / 1048576;
    check(mb > 80, `instalador tem ${mb.toFixed(1)} MB (binários embutidos)`);
  }
  if (fs.existsSync(portable)) {
    const mb = fs.statSync(portable).size / 1048576;
    check(mb > 80, `portátil tem ${mb.toFixed(1)} MB`);
  }
  if (fs.existsSync(setup)) check(hasMz(setup), 'instalador é um executável válido (MZ)');
  if (fs.existsSync(portable)) check(hasMz(portable), 'portátil é um executável válido (MZ)');

  console.log('\n[2] App desempacotado');
  const exe = path.join(unpacked, 'ZYPA.exe');
  const appAsar = path.join(unpacked, 'resources', 'app.asar');
  const appDir = path.join(unpacked, 'resources', 'app');
  check(fs.existsSync(exe), 'ZYPA.exe existe');
  check(fs.existsSync(appAsar), 'app.asar existe');
  check(!fs.existsSync(appDir), 'sem pasta app/ solta (código só no asar)');

  if (fs.existsSync(appAsar)) {
    const entries = asar.listPackage(appAsar).map((e) => '/' + e.replace(/\\/g, '/').replace(/^\/+/, ''));
    const has = (re) => entries.some((e) => re.test(e));
    check(has(/^\/main\.js$/), 'main.js dentro do asar');
    check(has(/^\/preload\.js$/), 'preload.js dentro do asar');
    check(has(/^\/lib\/security\.js$/), 'lib/security.js dentro do asar');
    check(has(/^\/src\/index\.html$/), 'interface dentro do asar');
    check(has(/^\/src\/fonts\/inter-latin-400\.woff2$/), 'fontes locais dentro do asar');
    check(has(/^\/src\/renderer\.js$/), 'renderer dentro do asar');
    check(has(/^\/src\/styles\.css$/), 'estilos dentro do asar');
    check(has(/^\/src\/fonts\/fonts\.css$/), 'CSS de fontes dentro do asar');
    check(has(/^\/assets\/icon-dark\.ico$/), 'ícone escuro dentro do asar');
    check(has(/^\/assets\/icon-light\.ico$/), 'ícone claro dentro do asar');
    check(has(/^\/package\.json$/), 'package.json dentro do asar');
    // Toda a lib/ do repo precisa estar no asar (arquivo esquecido = crash).
    const libDir = path.join(ROOT, 'lib');
    for (const name of fs.readdirSync(libDir).filter((n) => n.endsWith('.js'))) {
      check(has(new RegExp('^/lib/' + name.replace('.', '\\.') + '$')), 'lib/' + name + ' dentro do asar');
    }
    // 🔒 Allowlist exata (blindagem 2026-12-17): qualquer arquivo fora
    // do conjunto esperado reprova — esquecido/plantado não passa.
    const expected = new Set([
      '/main.js', '/preload.js', '/package.json',
      '/src/index.html', '/src/styles.css', '/src/renderer.js',
      '/src/batch-links.js', '/src/theme-transition.js',
      '/src/privacy-scroll.js', '/src/fonts/fonts.css'
    ]);
    for (const name of fs.readdirSync(libDir).filter((n) => n.endsWith('.js'))) {
      expected.add('/lib/' + name);
    }
    for (const name of fs.readdirSync(path.join(ROOT, 'src', 'fonts'))) {
      if (/\.(woff2|txt)$/i.test(name)) expected.add('/src/fonts/' + name);
    }
    for (const name of fs.readdirSync(path.join(ROOT, 'assets'))) {
      if (/\.(ico|svg|png|webp)$/i.test(name)) expected.add('/assets/' + name);
    }
    // Entradas de diretório do asar vêm sem barra final (/assets, /lib...):
    // diretório que só contém arquivos esperados não é arquivo extra.
    const dirs = new Set([...expected].map((e) => e.slice(0, e.lastIndexOf('/'))).filter(Boolean));
    const extras = entries.filter((e) => !e.endsWith('/') && !expected.has(e) && !dirs.has(e));
    check(extras.length === 0,
      'asar sem arquivo extra' + (extras.length ? ': ' + extras.join(', ') : ''));
    check(!has(/^\/node_modules\//), 'sem node_modules no asar');
    check(!has(/^\/bin\//), 'binários fora do asar');
    check(!has(/^\/scripts\//), 'scripts de build fora do asar');
    check(!has(/^\/test\//), 'testes fora do asar');
    check(!has(/^\/docs\//), 'docs fora do asar');
    check(!has(/^\/update\//), 'manifesto de update fora do asar');
    check(!has(/\.(pem|key|p12|pfx|map)$/i), 'sem chave/source map no asar');
    check(!has(/(^|\/)\.env(\.|$)/), 'sem .env no asar');
    // Código distribuído minificado (scripts/prepare-pack.js): sem
    // comentários, sem source map, poucas linhas. Fonte legível fica no repo.
    for (const rel of ['main.js', 'preload.js', 'lib/license.js', 'src/renderer.js']) {
      try {
        const code = asar.extractFile(appAsar, rel).toString('utf8');
        check(!code.includes('sourceMappingURL') && !code.includes('/*') &&
          code.trim().split('\n').length <= 2, rel + ' minificado no asar');
      } catch {
        fail(rel + ' legível no asar para conferir minificação');
      }
    }
  }

  console.log('\n[3] Binários embutidos');
  const bin = path.join(unpacked, 'resources', 'bin');
  const yt = path.join(bin, 'yt-dlp.exe');
  const ff = path.join(bin, 'ffmpeg.exe');
  const fp = path.join(bin, 'ffprobe.exe');
  const man = path.join(bin, 'manifest.json');
  check(fs.existsSync(yt), 'yt-dlp.exe embutido');
  check(fs.existsSync(ff), 'ffmpeg.exe embutido');
  check(fs.existsSync(fp), 'ffprobe.exe embutido');
  check(fs.existsSync(path.join(bin, 'ffmpeg-LICENSE.txt')), 'licença do ffmpeg embutida');
  check(fs.existsSync(man), 'manifest.json dos binários embutido');
  if (fs.existsSync(yt)) {
    check(hasMz(yt), 'yt-dlp.exe é um executável válido');
    check(sha256(yt) === String(pins.ytdlp.sha256).toLowerCase(), 'SHA-256 do yt-dlp confere com o pin');
  }
  for (const [f, label, pin] of [
    [ff, 'ffmpeg.exe', pins.ffmpeg.exeSha256],
    [fp, 'ffprobe.exe', pins.ffmpeg.ffprobeSha256]
  ]) {
    if (fs.existsSync(f)) {
      check(hasMz(f), label + ' é um executável válido');
      check(fs.statSync(f).size > 20 * 1048576, label + ' tem tamanho plausível');
      // SC-01: hash do exe conferido, não só tamanho/MZ.
      check(typeof pin === 'string' && sha256(f) === pin.toLowerCase(), 'SHA-256 do ' + label + ' confere com o pin');
    }
  }
  if (fs.existsSync(bin)) {
    const allowedBin = new Set(['yt-dlp.exe', 'ffmpeg.exe', 'ffprobe.exe', 'manifest.json', 'ffmpeg-LICENSE.txt']);
    const extras = fs.readdirSync(bin).filter((n) => !allowedBin.has(n));
    check(extras.length === 0, 'resources/bin só tem arquivos permitidos' +
      (extras.length ? ' (extras: ' + extras.join(', ') + ')' : ''));
  }
  if (fs.existsSync(man)) {
    try {
      const m = JSON.parse(fs.readFileSync(man, 'utf8'));
      check(m.ytdlp && m.ytdlp.version === pins.ytdlp.version, 'versão do yt-dlp registrada');
      check(m.ytdlp && String(m.ytdlp.sha256).toLowerCase() === String(pins.ytdlp.sha256).toLowerCase(), 'hash do yt-dlp registrado');
      check(m.ffmpeg && String(m.ffmpeg.sha256).toLowerCase() === String(pins.ffmpeg.sha256).toLowerCase(), 'hash do zip do ffmpeg registrado');
      check(m.ffmpeg && String(m.ffmpeg.exeSha256).toLowerCase() === String(pins.ffmpeg.exeSha256).toLowerCase(), 'hash do ffmpeg.exe registrado');
      check(m.ffmpeg && String(m.ffmpeg.ffprobeSha256).toLowerCase() === String(pins.ffmpeg.ffprobeSha256).toLowerCase(), 'hash do ffprobe.exe registrado');
      check(m.ffmpeg && m.ffmpeg.source === pins.ffmpeg.source, 'origem do ffmpeg registrada');
    } catch {
      fail('manifest.json inválido');
    }
  }

  console.log('\n[4] Fuses');
  if (!fs.existsSync(exe)) fail('ZYPA.exe ausente: fuses não verificados');
  if (fs.existsSync(exe)) {
    const wire = await getCurrentFuseWire(exe);
    const want = {
      [FuseV1Options.RunAsNode]: FuseState.DISABLE,
      [FuseV1Options.EnableCookieEncryption]: FuseState.ENABLE,
      [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: FuseState.DISABLE,
      [FuseV1Options.EnableNodeCliInspectArguments]: FuseState.DISABLE,
      [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: FuseState.ENABLE,
      [FuseV1Options.OnlyLoadAppFromAsar]: FuseState.ENABLE,
      [FuseV1Options.GrantFileProtocolExtraPrivileges]: FuseState.DISABLE
    };
    for (const [key, value] of Object.entries(want)) {
      const name = FuseV1Options[key];
      check(wire[key] === value, 'fuse ' + name);
    }
  }

  console.log('\n[5] Manifesto de atualização');
  // 🔒 Verifica o arquivo EXATO que será publicado (dist/versao.json).
  const updateFile = path.join(dist, 'versao.json');
  const updateSrc = path.join(ROOT, 'update', 'versao.json');
  if (fs.existsSync(updateFile) && fs.existsSync(updateSrc)) {
    check(fs.readFileSync(updateFile, 'utf8') === fs.readFileSync(updateSrc, 'utf8'),
      'dist/versao.json é idêntico ao update/versao.json assinado');
  }
  if (fs.existsSync(updateFile)) {
    try {
      const m = JSON.parse(fs.readFileSync(updateFile, 'utf8'));
      check(m.version === version, 'versão do manifesto confere');
      check(fs.existsSync(setup) && String(m.sha256).toLowerCase() === sha256(setup), 'SHA-256 do instalador confere');
      check(fs.existsSync(setup) && m.size === fs.statSync(setup).size, 'tamanho do instalador confere');
      check(typeof m.signature === 'string' && m.signature.length > 40, 'manifesto assinado');
      check(verifyManifestSignature(m, publicKey), 'assinatura Ed25519 confere com a chave embutida');
      const exp = Date.parse(m.expiresAt || '');
      check(Number.isFinite(exp) && exp > Date.now(), 'manifesto com expiresAt válido e no futuro');
      check(Number.isFinite(exp) && exp - Date.now() <= 400 * 24 * 60 * 60 * 1000,
        'expiresAt dentro do teto de 400 dias');
      check(m.url === 'https://github.com/WANDERLEY-MRX/ZYPA/releases/download/v' + version +
        '/ZYPA-Setup-' + version + '.exe', 'URL do instalador é a exata da release');
      if (fs.existsSync(portable)) {
        check(!!m.portable, 'manifesto traz dados do portátil');
        if (m.portable) {
          check(String(m.portable.sha256).toLowerCase() === sha256(portable), 'SHA-256 do portátil confere');
          check(m.portable.size === fs.statSync(portable).size, 'tamanho do portátil confere');
          check(m.portable.url === 'https://github.com/WANDERLEY-MRX/ZYPA/releases/download/v' +
            version + '/ZYPA-Portable-' + version + '.exe', 'URL do portátil é a exata da release');
        }
      }
      try {
        assertAllowedDownloadUrl(m.url);
        ok('URL do instalador usa host permitido');
      } catch {
        fail('URL do instalador fora da allowlist');
      }
    } catch {
      fail('dist/versao.json inválido');
    }
  } else if (process.env.ZYPA_VERIFY_SKIP_MANIFEST === '1') {
    // Só o job de build do CI usa isto (o manifesto nasce no publish, que
    // confere assinatura/hash de novo). Fora do CI, não pule.
    console.log('  AVISO: manifesto NÃO verificado (ZYPA_VERIFY_SKIP_MANIFEST=1)');
  } else {
    fail('dist/versao.json ausente — rode npm run make:manifest + sign:update antes de publicar');
  }

  console.log('\n[6] Checksums');
  const lines = [];
  for (const file of [setup, portable]) {
    if (!fs.existsSync(file)) continue;
    const hash = sha256(file);
    lines.push(`${hash}  ${path.basename(file)}`);
    ok(path.basename(file) + '  ' + hash.slice(0, 16) + '…');
  }
  if (fs.existsSync(updateFile)) {
    lines.push(`${sha256(updateFile)}  versao.json`);
  }
  if (lines.length && fs.existsSync(dist)) {
    fs.writeFileSync(path.join(dist, 'checksums.txt'), lines.join('\n') + '\n');
    ok('dist/checksums.txt gerado');
  } else {
    fail('sem artefatos para gerar checksums.txt');
  }

  console.log('');
  if (failures) {
    console.error(`FALHOU: ${failures} verificação(ões).`);
    process.exit(1);
  }
  console.log('TUDO CERTO: pacote pronto para distribuir.');
}

main().catch((e) => {
  console.error('ERRO:', e && e.stack || e);
  process.exit(1);
});
