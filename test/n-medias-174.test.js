'use strict';

// Frente N (1.7.4): médias/baixas + SignPath.
// Regressões das correções desta frente; itens de outras frentes
// (binaries/updater/clipboard) não são testados aqui.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function loadNetDownload() {
  const target = path.join(ROOT, 'lib', 'net-download.js');
  delete require.cache[target];
  const original = Module._load;
  Module._load = function (request) {
    if (request === 'electron') return { net: { request() { throw new Error('sem rede no teste'); } } };
    return original.apply(this, arguments);
  };
  try { return require(target); } finally { Module._load = original; }
}

// ---------- main.js: cancelamento, watchdog, conversão, checks ----------
test('n: cancelar análise não envenena a operação seguinte', () => {
  const main = read('main.js');
  // pendingCancel só arma sem processo nascido...
  assert.match(main, /\(downloadStarting \|\| analyzeActive\) && !activeProcess && !analyzeProcess/);
  // ...e a análise limpa o pendente ao terminar
  assert.match(main, /analyzeActive = false;\s*\n\s*analyzeProcess = null;\s*\n\s*pendingCancel = false;/);
});

test('n: kill falho não prende BUSY (watchdog nas 3 operações)', () => {
  const main = read('main.js');
  assert.match(main, /function armKillWatchdog/);
  assert.ok((main.match(/armKillWatchdog\(current, current\.forceSettle\)/g) || []).length >= 3);
  assert.match(main, /armKillWatchdog\(activeProcess, activeProcess\.forceSettle\)/);
});

test('n: renderer morto cancela download órfão antes de recarregar', () => {
  const main = read('main.js');
  const at = main.indexOf("render-process-gone");
  const slice = main.slice(at, at + 1600);
  assert.match(slice, /cancelActive\(\)/);
  assert.ok(slice.indexOf('cancelActive()') < slice.indexOf('reload()'));
});

test('n: conversão de extensão falha com aviso, MP4 transcodifica se copy não couber', () => {
  const main = read('main.js');
  assert.match(main, /conversionWarning/);
  assert.match(main, /warning: converted\.warning/);
  assert.match(main, /'libx264'/);
  assert.match(main, /concluído com aviso/);
});

test('n: set-settings não revalida pasta temporariamente fora', () => {
  const main = read('main.js');
  const at = main.indexOf("handle('set-settings'");
  const slice = main.slice(at, at + 600);
  assert.doesNotMatch(slice, /normalizeOutputDir/);
});

test('n: binário/update respeitam fila rodando; checks serializados', () => {
  const main = read('main.js');
  assert.ok((main.match(/queueBusy\.running\) throw/g) || []).length >= 4);
  assert.match(main, /depsCheckInFlight/);
  assert.match(main, /updateCheckInFlight/);
});

// ---------- runner: linhas \r e runCapture sem pendurar ----------
test('n: spawnManaged entrega linhas terminadas em \\r', async () => {
  const { spawnManaged } = require('../lib/runner');
  const lines = [];
  const child = spawnManaged(process.execPath,
    ['-e', "process.stdout.write('um\\rdois\\r\\ntrês\\nquatro')"],
    { onStdout: (s) => lines.push(s) });
  await new Promise((res) => child.on('close', res));
  await new Promise((res) => setTimeout(res, 50));
  assert.deepEqual(lines.map((l) => l.trim()), ['um', 'dois', 'três', 'quatro']);
});

test('n: runCapture tem watchdog pós-kill', () => {
  assert.match(read('lib/runner.js'), /armWatchdog/);
});

// ---------- security: /watch sem v, ADS/root-relative, ancestral UNC ----------
test('n: /watch sem v é recusado; com v passa', () => {
  const { assertYouTubeUrl } = require('../lib/security');
  assert.throws(() => assertYouTubeUrl('https://www.youtube.com/watch'), /vídeo/);
  assert.throws(() => assertYouTubeUrl('https://www.youtube.com/watch?list=PL123'), /vídeo/);
  assert.match(assertYouTubeUrl('https://www.youtube.com/watch?v=abc123XYZ_-'), /v=abc123XYZ_-/);
});

test('n: normalizeOutputDir recusa root-relative e ADS', () => {
  const { isRootRelativeOrAds, normalizeOutputDir } = require('../lib/security');
  assert.equal(isRootRelativeOrAds('\\Users\\x'), true);
  assert.equal(isRootRelativeOrAds('C:\\pasta:stream'), true);
  assert.equal(isRootRelativeOrAds('C:pasta'), true);
  assert.equal(isRootRelativeOrAds('C:\\pasta\\normal'), false);
  assert.throws(() => normalizeOutputDir('C:\\pasta:stream'), /válida/);
  assert.throws(() => normalizeOutputDir('\\pasta'), /válida/);
});

test('n: ancestral junction para UNC é recusado sem seguir o link', () => {
  const { assertLocalDir, normalizeOutputDir } = require('../lib/security');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zypa-n-'));
  try {
    const link = path.join(dir, 'atalho');
    try { fs.symlinkSync('\\\\servidor\\share', link, 'junction'); } catch { return; }
    const inside = path.join(link, 'sub');
    assert.throws(() => assertLocalDir(inside), /inválido/);
    assert.throws(() => normalizeOutputDir(inside), /rede|UNC/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('n: Windows simulado — junction UNC ilegível é recusada sem lstat/stat no link', () => {
  // Semântica real do Windows/libuv: Dirent do pai marca o reparse point
  // como link, readlink de junction fora de \??\<unidade>:\ lança
  // ENOTSUP e lstat SEGUIRIA a junction (SMB) antes de falhar. A
  // recusa tem que vir do Dirent+readlink, sem tocar lstat/stat/realpath
  // no link nem no caminho dentro dele.
  const { assertLocalDir, normalizeOutputDir } = require('../lib/security');
  const dir = path.join(os.tmpdir(), 'zypa-n-win');
  const link = path.join(dir, 'atalho');
  const inside = path.join(link, 'sub');
  const childOf = new Map();
  for (let cur = inside; path.dirname(cur) !== cur; cur = path.dirname(cur)) {
    childOf.set(path.dirname(cur), cur);
  }
  const touched = [];
  const enotsup = Object.assign(new Error('not supported'), { code: 'ENOTSUP' });
  const fsWin = {
    readdirSync: (parent) => {
      const child = childOf.get(parent);
      if (!child) return [];
      return [{ name: path.basename(child), isSymbolicLink: () => child === link }];
    },
    readlinkSync: (p) => { touched.push(['readlink', p]); throw enotsup; },
    lstatSync: (p) => { touched.push(['lstat', p]); throw Object.assign(new Error('enoent'), { code: 'ENOENT' }); },
    statSync: (p) => { touched.push(['stat', p]); return { isDirectory: () => true }; },
    realpathSync: (p) => { touched.push(['realpath', p]); return p; },
    accessSync: () => {},
    constants: fs.constants
  };
  assert.throws(() => assertLocalDir(inside, fsWin), /inválido/);
  assert.throws(() => normalizeOutputDir(inside, fsWin), /rede|UNC/);
  assert.deepEqual(touched.filter(([op]) => op !== 'readlink'), [],
    'nenhum lstat/stat/realpath pode seguir a junction');
  assert.ok(touched.some(([op, p]) => op === 'readlink' && p === link));
});

test('n: Windows simulado — alvo NT \\??\\UNC recusado, junction local aceita', () => {
  const { ancestorLinkPointsToUnc, assertLocalDir } = require('../lib/security');
  const dir = path.join(os.tmpdir(), 'zypa-n-win2');
  const link = path.join(dir, 'atalho');
  const inside = path.join(link, 'sub');
  const childOf = new Map();
  for (let cur = inside; path.dirname(cur) !== cur; cur = path.dirname(cur)) {
    childOf.set(path.dirname(cur), cur);
  }
  const fake = (target) => ({
    readdirSync: (parent) => {
      const child = childOf.get(parent);
      return child
        ? [{ name: path.basename(child), isSymbolicLink: () => child === link }]
        : [];
    },
    readlinkSync: () => target,
    lstatSync: () => ({ isSymbolicLink: () => false, isDirectory: () => true }),
    realpathSync: (p) => p,
    constants: fs.constants
  });
  for (const unc of ['\\??\\UNC\\servidor\\share', '\\\\?\\UNC\\servidor\\share',
                     '\\\\servidor\\share', '\\Device\\Mup\\servidor\\share']) {
    assert.equal(ancestorLinkPointsToUnc(inside, fake(unc)), true, unc);
  }
  assert.equal(ancestorLinkPointsToUnc(inside, fake('\\??\\C:\\Users\\x\\Videos')), false);
  const local = fake('C:\\Users\\x\\Videos');
  assert.equal(ancestorLinkPointsToUnc(inside, local), false);
  assert.equal(assertLocalDir(inside, local), path.resolve(inside));
});

// ---------- settings/qualidade ----------
test('n: 2160/1440 são tetos de verdade, não viram best', () => {
  const settings = require('../lib/settings');
  const cur = { ...settings.DEFAULTS };
  assert.equal(settings.mergeSettings(cur, { quality: '2160' }).quality, '2160');
  assert.equal(settings.mergeSettings(cur, { quality: '1440' }).quality, '1440');
  assert.equal(settings.mergeSettings(cur, { quality: 1500 }).quality, '1440');
  const { normalizeQuality, formatSelector } = require('../lib/ytdlp');
  assert.equal(normalizeQuality('1440'), '1440');
  assert.match(formatSelector('1440'), /height<=1440/);
  assert.match(read('src/index.html'), /data-q="2160"/);
  assert.match(read('src/index.html'), /data-q="1440"/);
});

// ---------- logger scrub ----------
test('n: scrub remove segredos nomeados, e-mail, caminho Unix e JWT', () => {
  const { scrub } = require('../lib/logger');
  const out = scrub(
    'Authorization: Bearer segredo123 api_key=abc123 contato pessoa@exemplo.com ' +
    'em /home/wanderley/Videos/x.mp4 e %USERPROFILE%\\Downloads ' +
    'jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.assinatura');
  assert.doesNotMatch(out, /segredo123|abc123|pessoa@exemplo|wanderley|eyJhbGci/);
});

// ---------- batch-folder ----------
test('n: pasta do lote tenta também o sufixo (999)', () => {
  const { createBatchFolder } = require('../lib/batch-folder');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zypa-n-lote-'));
  try {
    fs.mkdirSync(path.join(dir, 'ZYPA lote'));
    for (let i = 2; i <= 998; i++) fs.mkdirSync(path.join(dir, `ZYPA lote (${i})`));
    const created = createBatchFolder(dir, 'ZYPA lote', fs, path);
    assert.equal(created.name, 'ZYPA lote (999)');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------- version/manifest ----------
test('n: manifesto exige size e data possível; hash maiúsculo normaliza', () => {
  const { assertValidManifest, selectUpdateArtifact } = require('../lib/version');
  const now = Date.parse('2026-12-12T00:00:00Z');
  const base = {
    version: '1.7.4', url: 'https://github.com/x/y.exe',
    sha256: 'A'.repeat(64), size: 123, signature: 's',
    expiresAt: '2027-06-01T00:00:00Z'
  };
  assert.equal(assertValidManifest(base, { now }), true);
  assert.throws(() => assertValidManifest({ ...base, size: undefined }, { now }), /Tamanho/);
  assert.throws(() => assertValidManifest(
    { ...base, portable: { url: 'https://github.com/x/p.exe', sha256: 'b'.repeat(64) } },
    { now }), /portátil/);
  assert.throws(() => assertValidManifest(
    { ...base, expiresAt: '2027-02-30T00:00:00Z' }, { now }), /Validade/);
  assert.equal(selectUpdateArtifact(base, false).sha256, 'a'.repeat(64));
});

// ---------- ytdlp: erro, tracker, estimativa, nome único ----------
test('n: erro yt-dlp não vaza detalhe cru na message; details sanitizados', () => {
  const { classifyDownloadError } = require('../lib/ytdlp');
  const log = [
    'ERROR: HTTP Error 403: Forbidden',
    '  em C:\\Users\\wanderley\\Videos\\x.mp4 token=segredo https://youtube.com/watch?v=abc&si=rastreio'
  ].join('\n');
  const c = classifyDownloadError(log, 1);
  assert.doesNotMatch(c.message, /wanderley|segredo|rastreio|Detalhes/);
  assert.doesNotMatch(c.details, /wanderley|segredo|rastreio/);
});

test('n: tracker não salta p/ 85% em retry do mesmo Destination', () => {
  const { createProgressTracker } = require('../lib/ytdlp');
  const tr = createProgressTracker('mp4');
  tr.onLine('[download] Destination: C:\\D\\v.mp4');
  assert.equal(tr.onProgress({ pct: 50, speed: '1 MB/s', eta: 'x' }).pct, 42.5);
  const retry = tr.onLine('[download] Destination: C:\\D\\v.mp4');
  assert.ok(retry.pct <= 42.5, 'retry não vira stream de áudio: ' + retry.pct);
  const audio = tr.onLine('[download] Destination: C:\\D\\v.m4a');
  assert.equal(audio.pct, 85);
});

test('n: estimativa segue o seletor (mp4/avc1 + m4a), não o maior arquivo', () => {
  const { estimateSizes } = require('../lib/ytdlp');
  const { sizes, audioBytes } = estimateSizes([
    { ext: 'webm', vcodec: 'vp9', acodec: 'none', height: 2160, width: 3840, filesize: 9000 },
    { ext: 'mp4', vcodec: 'avc1.640028', acodec: 'none', height: 1080, width: 1920, filesize: 1000 },
    { ext: 'webm', vcodec: 'none', acodec: 'opus', filesize: 500 },
    { ext: 'm4a', vcodec: 'none', acodec: 'mp4a', filesize: 100 }
  ], 60);
  assert.equal(audioBytes, 100);
  assert.equal(sizes.best, 1100);
});

test('n: nome único considera .part solto e outras extensões', () => {
  const { uniqueBaseName } = require('../lib/ytdlp');
  const taken = new Set(['video.part', 'musica.mpeg', 'a (1).opus']);
  const exists = (n) => taken.has(n);
  assert.equal(uniqueBaseName('video', exists), 'video (1)');
  assert.equal(uniqueBaseName('musica', exists), 'musica (1)');
  assert.equal(uniqueBaseName('a', exists), 'a');
  taken.add('a.mp4.part');
  assert.equal(uniqueBaseName('a', exists), 'a (2)');
});

// ---------- net-download ----------
test('n: headers sensíveis não atravessam redirect p/ outro host', () => {
  const net = loadNetDownload();
  const out = net.stripSensitiveHeaders({
    Authorization: 'Bearer x', Cookie: 'a=b', 'X-Api-Key': 'k', Accept: '*/*'
  });
  assert.deepEqual(out, { Accept: '*/*' });
  assert.match(read('lib/net-download.js'), /stripSensitiveHeaders\(headers\)/);
  assert.doesNotMatch(read('lib/net-download.js'), /req\.followRedirect\(\)/);
});

test('n: retry cobre 429/5xx, deadline global e trava case-insensitive', () => {
  const net = loadNetDownload();
  for (const code of ['HTTP_429', 'HTTP_500', 'HTTP_502', 'HTTP_503', 'HTTP_504', 'NETWORK']) {
    assert.equal(net.isTransientDownloadError(code), true, code);
  }
  assert.equal(net.isTransientDownloadError('HTTP_404'), false);
  assert.equal(
    net.downloadKey('C:\\Dados\\Arquivo.exe', 'win32'),
    net.downloadKey('c:\\dados\\arquivo.exe', 'win32'));
  assert.match(read('lib/net-download.js'), /deadlineMs/);
});

// ---------- renderer ----------
test('n: renderer — formato, menor qualidade, preview, nome 1 item, persistência', () => {
  const r = read('src/renderer.js');
  assert.match(r, /function applyQualityAvailability/);
  assert.match(r, /applyQualityAvailability\(\);\s*\n\s*updateEstimate\(\);/);
  // Esc não aceita a menor qualidade
  assert.match(r, /addEventListener\('cancel', \(e\) => \{ e\.preventDefault\(\); closeLowQuality\(false\); \}\)/);
  // rebaixamento automático p/ 360 pede confirmação
  assert.match(r, /next === '360' && state\.quality !== '360'/);
  // settings restaurada sem confirmação sobe
  assert.match(r, /zypa-low-quality-confirmed-mp4/);
  // preview obsoleto descartado
  assert.match(r, /Link editado durante a análise/);
  // nome personalizado com 1 item
  assert.match(r, /targets\.length === 1/);
  // persistência imediata + beforeunload
  assert.match(r, /function persistQueueNow/);
  assert.match(r, /beforeunload/);
  // campos congelados no lote e nome da pasta limpável
  assert.match(r, /batchUiFrozen/);
  assert.match(r, /batchFolderNameCleared/);
  // qualidade disponível honesta
  assert.match(r, /o maior até/);
});

// ---------- scripts/workflow/instalador ----------
test('n: fetch-binaries substitui existente com backup/rollback', () => {
  const { replaceFileSync } = require('../scripts/fetch-binaries');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zypa-n-rep-'));
  try {
    const dest = path.join(dir, 'yt-dlp.exe');
    const tmp = path.join(dir, 'novo.part');
    fs.writeFileSync(dest, 'velho');
    fs.writeFileSync(tmp, 'novo');
    replaceFileSync(tmp, dest);
    assert.equal(fs.readFileSync(dest, 'utf8'), 'novo');
    assert.equal(fs.existsSync(tmp), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('n: assinador exige conferir com arquivo em dist/', () => {
  assert.match(read('scripts/sign-update.js'), /Instalador não encontrado em dist\/ para conferir/);
  assert.match(read('scripts/sign-update.js'), /toLowerCase\(\)/);
});

test('n: verify-build usa @electron/asar como dependência direta', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.ok(pkg.devDependencies['@electron/asar'], 'asar direto no package.json');
  const lock = JSON.parse(read('package-lock.json'));
  assert.equal(lock.packages[''].devDependencies['@electron/asar'],
    pkg.devDependencies['@electron/asar']);
});

test('n: desinstalador usa macros MUI_UNWELCOMEPAGE', () => {
  const nsh = read('build/installer.nsh');
  assert.match(nsh, /MUI_UNWELCOMEPAGE_TITLE "Desinstalar o ZYPA"/);
  assert.match(nsh, /MUI_UNWELCOMEPAGE_TEXT "Este assistente vai remover/);
});

test('n: release dispara p/ build/** e notas vêm do CHANGELOG', (t) => {
  const { releaseNotes } = require('../scripts/release-notes');
  const notes = releaseNotes(read('CHANGELOG.md'), '1.7.3');
  assert.equal(notes.version, '1.7.3');
  assert.match(notes.body, /Colar que enxerga/);
  assert.ok(notes.short.length > 10 && notes.short.length <= 300);
  const notes174 = releaseNotes(read('CHANGELOG.md'), '1.7.4');
  assert.equal(notes174.version, '1.7.4');
  assert.match(notes174.body, /Colar que funciona e se explica/);
  assert.ok(notes174.short.length > 10 && notes174.short.length <= 300);
  const yml = read('.github/workflows/release.yml');
  // Workflow novo aguardando publicação pelo navegador (integração sem
  // permissão workflows, 403); enquanto o antigo estiver no repo, pula só
  // a parte do workflow — mesmo padrão de c-supply-chain.
  if (!yml.includes('release-notes.js')) { t.skip('workflow novo ainda não publicado'); return; }
  assert.match(yml, /- 'build\/\*\*'/);
  assert.match(yml, /release-notes\.js/);
  assert.doesNotMatch(yml, /generate_release_notes: true/);
});

// ---------- SignPath: verdade no README/docs ----------
test('n: README/docs dizem aplicação negada e sem assinatura', () => {
  const readme = read('README.md');
  assert.doesNotMatch(readme, /Free code signing provided by SignPath/);
  assert.match(readme, /negada em\s*\n?\s*11 de dezembro de 2026/);
  assert.match(readme, /não tem assinatura de código/);
  const signing = read('docs/SIGNING.md');
  assert.match(signing, /negada em 11 de dezembro de 2026/);
  assert.doesNotMatch(signing, /já está no lugar/);
  assert.doesNotMatch(readme, /aplicação à SignPath Foundation está em andamento/);
});
