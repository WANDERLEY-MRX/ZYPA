'use strict';

const $ = (id) => document.getElementById(id);
const state = {
  mode: 'mp4',
  quality: 'best',
  audioQuality: '320K',
  theme: localStorage.getItem('zypa-theme') || 'dark',
  info: null,
  infoUrl: '',
  downloading: false,
  depsReady: false,
  updateConfigured: false
};
const MP3_KBPS = { '320K': 320, '256K': 256, '192K': 192, '128K': 128, '96K': 96, '64K': 64 };

function toast(msg) {
  const t = document.createElement('div');
  t.className = 'toast';
  t.textContent = msg;
  $('toasts').appendChild(t);
  setTimeout(() => t.remove(), 3200);
}
function fmtDur(s) {
  if (!s && s !== 0) return '—';
  s = Math.round(s);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(ss).padStart(2, '0')}` : `${m}:${String(ss).padStart(2, '0')}`;
}
function fmtViews(n) {
  if (!n) return '— views';
  if (n >= 1e6) return (n / 1e6).toFixed(1) + 'M views';
  if (n >= 1e3) return (n / 1e3).toFixed(1) + 'K views';
  return n + ' views';
}
function fmtBytes(b) {
  if (!b || b <= 0) return '—';
  if (b >= 1073741824) return (b / 1073741824).toFixed(2).replace('.', ',') + ' GB';
  if (b >= 1048576) return (b / 1048576).toFixed(1).replace('.', ',') + ' MB';
  if (b >= 1024) return Math.round(b / 1024) + ' KB';
  return Math.round(b) + ' B';
}
function mp3Bytes(durationSec, q) {
  const kbps = MP3_KBPS[q] || 320;
  if (!durationSec || durationSec <= 0) return 0;
  return Math.round(durationSec * kbps * 1000 / 8 * 1.02);
}
function currentEstimate() {
  const info = state.info;
  if (!info) return { bytes: 0, note: '' };
  if (state.mode === 'mp3') {
    const b = mp3Bytes(info.duration, state.audioQuality);
    return {
      bytes: b,
      note: b ? `MP3 ${(MP3_KBPS[state.audioQuality] || 320)} kbps · ${fmtDur(info.duration)} de áudio` : 'duração desconhecida'
    };
  }
  const b = (info.sizes || {})[state.quality] || 0;
  const label = state.quality === 'best' ? 'máxima' : state.quality + 'p';
  return { bytes: b, note: b ? `MP4 ${label} · vídeo + áudio` : 'tamanho indisponível p/ esta qualidade' };
}
function updateEstimate() {
  const { bytes, note } = currentEstimate();
  $('estSize').textContent = bytes > 0 ? '~' + fmtBytes(bytes) : '—';
  $('estNote').textContent = state.info ? note : '';
}

// ---------- TEMA ----------
function applyTheme(t) {
  state.theme = t;
  localStorage.setItem('zypa-theme', t);
  let real = t;
  if (t === 'auto') real = window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  document.documentElement.dataset.theme = real;
  document.querySelectorAll('.theme-switch button').forEach((b) => b.classList.toggle('active', b.dataset.t === t));
}
document.querySelectorAll('.theme-switch button').forEach((b) => { b.onclick = () => applyTheme(b.dataset.t); });
applyTheme(state.theme);
window.matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => applyTheme(state.theme));
if (window.zypa && window.zypa.onSystemTheme) {
  window.zypa.onSystemTheme(() => { if (state.theme === 'auto') applyTheme('auto'); });
}

// ---------- MODO / QUALIDADE ----------
function applyModeUi() {
  const isMp3 = state.mode === 'mp3';
  document.querySelectorAll('#modeSeg button').forEach((b) => b.classList.toggle('active', b.dataset.mode === state.mode));
  $('extLabel').textContent = isMp3 ? '.mp3' : '.mp4';
  $('mp3Field').classList.toggle('hidden', !isMp3);
  $('qHint').textContent = isMp3 ? 'selecione a taxa do MP3 abaixo' : 'vídeo + áudio fundidos';
  document.querySelectorAll('#quals button').forEach((q) => { q.disabled = isMp3; });
  updateEstimate();
}
document.querySelectorAll('#modeSeg button').forEach((b) => {
  b.onclick = () => { state.mode = b.dataset.mode; applyModeUi(); };
});
document.querySelectorAll('#quals button').forEach((b) => {
  b.onclick = () => {
    document.querySelectorAll('#quals button').forEach((x) => x.classList.remove('active'));
    b.classList.add('active');
    state.quality = b.dataset.q;
    updateEstimate();
  };
});
document.querySelectorAll('#mp3quals button').forEach((b) => {
  b.onclick = () => {
    document.querySelectorAll('#mp3quals button').forEach((x) => x.classList.remove('active'));
    b.classList.add('active');
    state.audioQuality = b.dataset.mq;
    updateEstimate();
  };
});

// ---------- PASTA ----------
$('btnFolder').onclick = async () => {
  try {
    const f = await window.zypa.selectFolder();
    if (f) { $('folder').value = f; toast('Pasta definida ✓'); }
  } catch (e) {
    toast(e.message || 'Não foi possível abrir a pasta.');
  }
};
$('btnOpenFolder').onclick = async () => {
  if (!$('folder').value) return toast('Escolha uma pasta primeiro');
  try { await window.zypa.openFolder(); } catch { toast('Não foi possível abrir a pasta.'); }
};
$('btnPaste').onclick = async () => {
  try {
    const text = String(await window.zypa.readClipboard() || '');
    const parsed = parseBatchLinks(text);
    if (parsed.links.length > 1) {
      const stats = addLinksToQueue(parsed);
      reportQueueStats(stats, parsed);
      $('url').value = '';
    } else {
      $('url').value = text.trim();
    }
  }
  catch { toast('Não foi possível colar'); }
};
$('btnClear').onclick = () => { $('url').value = ''; $('url').focus(); };

// ---------- ABERTURA ----------
function setBoot(text, pct) {
  $('bootText').textContent = text;
  if (pct != null) {
    const v = Math.max(3, Math.min(100, pct));
    $('bootFill').style.width = v + '%';
    $('bootPct').textContent = Math.round(v) + '%';
  } else {
    $('bootPct').textContent = '';
  }
  $('btnBootRetry').classList.add('hidden');
}
function bootFail(msg) {
  $('bootText').textContent = msg;
  $('bootPct').textContent = '';
  $('btnBootRetry').classList.remove('hidden');
}
$('btnBootRetry').onclick = () => boot();

if (window.zypa && window.zypa.onInstallProgress) {
  window.zypa.onInstallProgress((p) => {
    const base = p.tool === 'yt-dlp' ? 10 : 35;
    const span = p.tool === 'yt-dlp' ? 25 : 65;
    const label = (p.phase === 'extraindo' || p.phase === 'pronto')
      ? 'Finalizando a preparação…'
      : 'Baixando componente faltante do GitHub (verificado)…';
    setBoot(label, base + (p.pct / 100) * span);
  });
}

async function boot() {
  state.depsReady = false;
  $('boot').classList.remove('done');
  setBoot('Preparando tudo para você…', 5);
  try {
    let d = await window.zypa.checkDependencies();
    if (!d.ytDlp.exists) {
      setBoot('Baixando o yt-dlp do GitHub (verificado por hash)…', 10);
      await window.zypa.installYtDlp();
      d = await window.zypa.checkDependencies();
    }
    if (!d.ffmpeg.exists) {
      setBoot('Baixando o ffmpeg do GitHub (verificado por hash)…', 35);
      await window.zypa.installFfmpeg();
      d = await window.zypa.checkDependencies();
    }
    if (!d.allOk) throw new Error('Não foi possível preparar os componentes. Tente novamente.');
    state.depsReady = true;
    setBoot('Pronto! ✓', 100);
    setTimeout(() => $('boot').classList.add('done'), 450);
  } catch (e) {
    const msg = e && e.code === 'NETWORK'
      ? 'Sem conexão no momento. Conecte-se e tente de novo.'
      : (e && e.message) || 'Não foi possível preparar o app. Tente novamente.';
    bootFail(msg);
  }
}

// ---------- ANALISAR ----------
function extractFilename(title) {
  let s = (title || 'zypa-video').replace(/[\u0000-\u001f<>:"/\\|?*%]/g, '').replace(/\s+/g, ' ').trim();
  s = s.replace(/[. ]+$/g, '').slice(0, 80).trim() || 'zypa-video';
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(s)) s = '_' + s;
  return s;
}
$('btnAnalyze').onclick = async () => {
  const url = $('url').value.trim();
  if (!url) return toast('Cole um link primeiro');
  const parsedMany = parseBatchLinks(url);
  if (parsedMany.links.length > 1) {
    const stats = addLinksToQueue(parsedMany);
    reportQueueStats(stats, parsedMany);
    $('url').value = '';
    return;
  }
  $('btnAnalyze').disabled = true;
  $('btnAnalyze').textContent = '⏳ Analisando…';
  $('analyzeError').classList.add('hidden');
  $('preview').classList.add('hidden');
  try {
    const info = await window.zypa.analyzeUrl(url);
    state.info = info;
    state.infoUrl = url;
    if (info.thumbnail) {
      $('thumb').src = info.thumbnail;
      $('thumb').classList.remove('hidden');
    } else {
      $('thumb').removeAttribute('src');
      $('thumb').classList.add('hidden');
    }
    $('vTitle').textContent = info.title || 'Sem título';
    $('vMeta').textContent = `${info.channel || '—'} · ${fmtDur(info.duration)} · ${fmtViews(info.viewCount)}`;
    $('vTags').textContent = '';
    (info.qualities.slice(0, 5).map((q) => q.label).concat([info.id || '']).filter(Boolean)).forEach((t) => {
      const sp = document.createElement('span');
      sp.textContent = t;
      $('vTags').appendChild(sp);
    });
    if (!info.qualities.length) {
      const sp = document.createElement('span');
      sp.textContent = 'MP4';
      $('vTags').appendChild(sp);
    }
    const avail = new Set(info.qualities.map((q) => String(q.height)));
    const sizes = info.sizes || {};
    document.querySelectorAll('#quals button').forEach((b) => {
      const sz = b.querySelector('[data-sz]');
      if (b.dataset.q === 'best') {
        b.disabled = false;
        b.style.opacity = '1';
        b.title = '';
        if (sz) sz.textContent = sizes.best ? '~' + fmtBytes(sizes.best) : '';
        return;
      }
      const ok = avail.has(b.dataset.q);
      b.disabled = !ok;
      b.style.opacity = ok ? '1' : '.3';
      b.title = ok ? '' : 'Não disponível neste vídeo';
      if (sz) sz.textContent = sizes[b.dataset.q] ? '~' + fmtBytes(sizes[b.dataset.q]) : '';
    });
    if (state.quality !== 'best' && !avail.has(String(state.quality))) {
      state.quality = 'best';
      document.querySelectorAll('#quals button').forEach((x) => x.classList.toggle('active', x.dataset.q === 'best'));
    }
    document.querySelectorAll('#mp3quals button').forEach((b) => {
      const sz = b.querySelector('[data-msz]');
      if (sz) {
        const bytes = mp3Bytes(info.duration, b.dataset.mq);
        sz.textContent = bytes > 0 ? '~' + fmtBytes(bytes) : '';
      }
    });
    updateEstimate();
    if (!$('filename').value) $('filename').value = extractFilename(info.title);
    $('preview').classList.remove('hidden');
    toast('Vídeo encontrado ✓');
  } catch (e) {
    $('analyzeError').textContent = (e && e.message) || 'Não foi possível ler o vídeo.';
    $('analyzeError').classList.remove('hidden');
  }
  $('btnAnalyze').disabled = false;
  $('btnAnalyze').textContent = 'Analisar';
};
$('url').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('btnAnalyze').click(); });

// ---------- DOWNLOAD ----------
if (window.zypa && window.zypa.onDownloadProgress) {
  window.zypa.onDownloadProgress((p) => {
    $('progressBox').classList.remove('hidden');
    $('barDl').style.width = Math.min(100, p.pct) + '%';
    $('pctLabel').textContent = Math.floor(p.pct) + '%';
    $('speedLabel').textContent = `${p.speed || '—'} · ETA ${p.eta || '—'}`;
    $('statusChip').textContent = p.status || 'baixando';
    if (currentItem && currentItem.status === 'working') {
      currentItem.pct = Math.min(100, p.pct || 0);
      currentItem.speed = p.speed || '—';
      currentItem.eta = p.eta || '—';
      updateQueueRowProgress(currentItem);
    }
  });
}

function showError(message) {
  $('dlError').textContent = '';
  const pre = document.createElement('div');
  pre.textContent = message;
  $('dlError').appendChild(pre);
}

// ---------- FILA (vários vídeos de uma vez, sem limite de itens) ----------
const queue = [];
let queueRunning = false;
let cancelAll = false;
let currentItem = null;
let queueSeq = 0;

function parseBatchLinks(text) {
  if (window.ZypaBatch && window.ZypaBatch.parseBatchLinks) {
    return window.ZypaBatch.parseBatchLinks(text);
  }
  return { links: [], invalid: 0, duplicates: 0 };
}

function firstLine(s) {
  return String(s || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean)[0] || '';
}

function addLinksToQueue(parsed, presetTitle) {
  const stats = { added: 0, alreadyInQueue: 0, invalid: parsed.invalid || 0, duplicates: parsed.duplicates || 0, truncated: parsed.truncated || 0 };
  for (const link of parsed.links) {
    const clash = queue.some((q) => q.key === link.key && (q.status === 'queued' || q.status === 'working'));
    if (clash) { stats.alreadyInQueue++; continue; }
    queue.push({
      uid: ++queueSeq,
      key: link.key,
      url: link.url,
      id: link.id || '',
      title: presetTitle || '',
      status: 'queued',
      pct: 0, speed: '—', eta: '—',
      file: null, error: ''
    });
    stats.added++;
  }
  renderQueue();
  return stats;
}

function reportQueueStats(stats, parsed) {
  const parts = [];
  if (stats.added) parts.push(`${stats.added} adicionado(s) à fila`);
  if (stats.alreadyInQueue || stats.duplicates) parts.push(`${stats.alreadyInQueue + stats.duplicates} duplicado(s) ignorado(s)`);
  const invalid = stats.invalid + (parsed ? parsed.invalid - (stats.invalid || 0) : 0);
  if (invalid > 0) parts.push(`${invalid} link(s) inválido(s) ignorado(s)`);
  if (stats.truncated) parts.push('limite de 1000 links por vez atingido');
  toast(parts.length ? parts.join(' · ') : 'Nenhum link válido do YouTube encontrado');
  if (stats.added) {
    $('queuePanel').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }
}

function queueStatusLabel(item) {
  if (item.status === 'working') return `Baixando ${Math.floor(item.pct || 0)}%`;
  if (item.status === 'done') return 'Concluído ✓';
  if (item.status === 'error') return 'Erro';
  if (item.status === 'canceled') return 'Cancelado';
  return 'Na fila';
}

function queueSubText(item) {
  if (item.status === 'working') return `${Math.floor(item.pct || 0)}% · ${item.speed || '—'} · ETA ${item.eta || '—'}`;
  if (item.status === 'done' && item.file) return String(item.file).split(/[\\/]/).pop();
  if (item.status === 'error') return firstLine(item.error);
  return item.url;
}

function updateDownloadButtonLabel() {
  if (queueRunning || state.downloading) return;
  const n = queue.filter((q) => q.status === 'queued').length;
  $('btnDownload').textContent = n ? `⬇ Baixar ${n} vídeo${n > 1 ? 's' : ''}` : '⬇ Baixar agora';
}

function renderQueue() {
  $('queuePanel').classList.toggle('hidden', queue.length === 0);
  const counts = { queued: 0, working: 0, done: 0, error: 0, canceled: 0 };
  queue.forEach((q) => { counts[q.status] = (counts[q.status] || 0) + 1; });
  const parts = [];
  if (counts.queued) parts.push(`${counts.queued} na fila`);
  if (counts.done) parts.push(`${counts.done} concluído(s)`);
  if (counts.error) parts.push(`${counts.error} com erro`);
  if (counts.canceled) parts.push(`${counts.canceled} cancelado(s)`);
  $('queueSummary').textContent = parts.join(' · ');
  $('queueTitle').textContent = `Fila de downloads (${queue.length})`;

  const btnAll = $('btnBatchDownload');
  btnAll.classList.toggle('hidden', queueRunning || counts.queued === 0);
  btnAll.textContent = counts.queued > 1 ? `Baixar todos (${counts.queued})` : 'Baixar vídeo';
  $('btnBatchCancelAll').classList.toggle('hidden', !queueRunning);
  $('btnQueueClear').disabled = queueRunning;

  const list = $('queueList');
  list.textContent = '';
  queue.forEach((item, idx) => {
    const li = document.createElement('li');
    li.className = 'queue-item' + (item.status === 'working' ? ' working' : '');
    li.dataset.uid = String(item.uid);

    const num = document.createElement('span');
    num.className = 'queue-num';
    num.textContent = String(idx + 1);
    li.appendChild(num);

    if (item.id) {
      const img = document.createElement('img');
      img.className = 'queue-thumb';
      img.src = `https://i.ytimg.com/vi/${item.id}/mqdefault.jpg`;
      img.alt = '';
      img.loading = 'lazy';
      img.referrerPolicy = 'no-referrer';
      img.addEventListener('error', () => img.remove());
      li.appendChild(img);
    }

    const main = document.createElement('div');
    main.className = 'queue-main';
    const title = document.createElement('strong');
    title.className = 'queue-title';
    title.textContent = item.title || (item.id ? `Vídeo ${item.id}` : item.url);
    title.title = item.url;
    const sub = document.createElement('span');
    sub.className = 'queue-sub';
    sub.textContent = queueSubText(item);
    main.append(title, sub);
    if (item.status === 'working') {
      const bar = document.createElement('div');
      bar.className = 'bar queue-bar';
      const fill = document.createElement('i');
      fill.style.width = Math.min(100, item.pct || 0) + '%';
      bar.appendChild(fill);
      main.appendChild(bar);
    }
    li.appendChild(main);

    const chip = document.createElement('span');
    chip.className = 'qchip' + (item.status === 'working' ? ' working' : item.status === 'done' ? ' done' : item.status === 'error' ? ' error' : '');
    chip.textContent = queueStatusLabel(item);
    li.appendChild(chip);

    const tools = document.createElement('span');
    tools.className = 'queue-tools';
    if (item.status === 'done' && item.file) {
      const b = document.createElement('button');
      b.className = 'mini'; b.type = 'button'; b.textContent = 'Mostrar';
      b.onclick = () => window.zypa.showInFolder(item.file).catch(() => toast('Arquivo não encontrado.'));
      tools.appendChild(b);
    }
    if (item.status === 'error' || item.status === 'canceled') {
      const b = document.createElement('button');
      b.className = 'mini'; b.type = 'button'; b.textContent = '↻ Tentar';
      b.onclick = () => {
        if (queueRunning) return;
        item.status = 'queued'; item.error = ''; item.pct = 0;
        renderQueue();
        runBatch();
      };
      tools.appendChild(b);
    }
    if (item.status !== 'working') {
      const b = document.createElement('button');
      b.className = 'mini'; b.type = 'button'; b.textContent = '✕'; b.title = 'Remover da fila';
      b.onclick = () => {
        const i = queue.indexOf(item);
        if (i >= 0) queue.splice(i, 1);
        renderQueue();
      };
      tools.appendChild(b);
    }
    if (tools.childNodes.length) li.appendChild(tools);
    list.appendChild(li);
  });
  updateDownloadButtonLabel();
}

function updateQueueRowProgress(item) {
  const row = $('queueList').querySelector(`[data-uid="${item.uid}"]`);
  if (!row) return;
  const fill = row.querySelector('.queue-bar i');
  if (fill) fill.style.width = Math.min(100, item.pct || 0) + '%';
  const chip = row.querySelector('.qchip');
  if (chip) chip.textContent = queueStatusLabel(item);
  const sub = row.querySelector('.queue-sub');
  if (sub) sub.textContent = queueSubText(item);
}

// painel de colar vários links
function setBatchPanel(open) {
  $('batchPanel').classList.toggle('hidden', !open);
  $('btnBatchToggle').textContent = open ? '✕ Fechar painel de vários links' : '＋ Adicionar vários vídeos de uma vez';
  if (open) $('batchText').focus();
}
$('btnBatchToggle').onclick = () => setBatchPanel($('batchPanel').classList.contains('hidden'));
$('btnBatchCancel').onclick = () => setBatchPanel(false);
$('batchText').addEventListener('input', () => {
  const p = parseBatchLinks($('batchText').value);
  const bits = [];
  if (p.links.length) bits.push(`${p.links.length} link(s) válido(s)`);
  if (p.invalid) bits.push(`${p.invalid} inválido(s)`);
  if (p.duplicates) bits.push(`${p.duplicates} duplicado(s)`);
  $('batchCount').textContent = bits.join(' · ');
  $('btnBatchAdd').disabled = p.links.length === 0;
});
$('btnBatchAdd').onclick = () => {
  const parsed = parseBatchLinks($('batchText').value);
  const stats = addLinksToQueue(parsed);
  reportQueueStats(stats, null);
  $('batchText').value = '';
  $('batchCount').textContent = '';
  $('btnBatchAdd').disabled = true;
  setBatchPanel(false);
};
$('btnAddCurrent').onclick = () => {
  const raw = $('url').value.trim();
  if (!raw) return toast('Cole um link primeiro');
  const parsed = parseBatchLinks(raw);
  if (!parsed.links.length) return toast('Cole um link válido do YouTube');
  const preset = (state.info && state.infoUrl === raw) ? state.info.title : '';
  const stats = addLinksToQueue(parsed, preset);
  reportQueueStats(stats, null);
  $('url').value = '';
  $('url').focus();
};
$('url').addEventListener('paste', (e) => {
  const text = e.clipboardData && e.clipboardData.getData ? e.clipboardData.getData('text') : '';
  const parsed = parseBatchLinks(text);
  if (parsed.links.length > 1) {
    e.preventDefault();
    const stats = addLinksToQueue(parsed);
    reportQueueStats(stats, null);
    $('url').value = '';
  }
});
$('btnQueueClear').onclick = () => {
  if (queueRunning) return;
  queue.length = 0;
  renderQueue();
  toast('Fila limpa');
};
$('btnBatchDownload').onclick = () => { runBatch(); };
$('btnBatchCancelAll').onclick = async () => {
  cancelAll = true;
  try {
    const ok = await window.zypa.cancelDownload();
    toast(ok ? 'Cancelando a fila…' : 'Nenhum download ativo');
  } catch { toast('Não foi possível cancelar'); }
};

function snapshotOpts() {
  return { mode: state.mode, quality: state.quality, audioQuality: state.audioQuality };
}

async function ensureOutputFolder() {
  if ($('folder').value) return true;
  try {
    const f = await window.zypa.selectFolder();
    if (!f) { toast('Escolha onde salvar'); return false; }
    $('folder').value = f;
    return true;
  } catch {
    toast('Escolha onde salvar');
    return false;
  }
}

function setDownloadingUi(on) {
  state.downloading = on;
  $('btnDownload').disabled = on;
  $('btnAnalyze').disabled = on;
  if (on) {
    $('btnDownload').textContent = '⏳ Baixando…';
    $('btnCancel').textContent = queueRunning ? 'Cancelar atual' : 'Cancelar';
    $('btnCancel').classList.remove('hidden');
  } else {
    $('btnCancel').classList.add('hidden');
    $('btnCancel').textContent = 'Cancelar';
    updateDownloadButtonLabel();
  }
  renderQueue();
}

function performDownload(url, filename, opts) {
  return window.zypa.startDownload({
    url,
    mode: opts.mode,
    quality: opts.mode === 'mp3' ? 'best' : opts.quality,
    audioQuality: opts.audioQuality,
    filename
  });
}

async function runBatch() {
  if (queueRunning) return;
  if (!state.depsReady) {
    showError('Aguarde a preparação inicial terminar.');
    $('dlError').classList.remove('hidden');
    return;
  }
  const targets = queue.filter((q) => q.status === 'queued');
  if (!targets.length) return;
  if (!(await ensureOutputFolder())) return;

  queueRunning = true;
  cancelAll = false;
  const opts = snapshotOpts();
  const usedNames = new Set();
  queue.filter((q) => q.status === 'done' && q.file).forEach((q) => {
    const base = String(q.file).split(/[\\/]/).pop().replace(/\.[^.]+$/, '').toLowerCase();
    if (base) usedNames.add(base);
  });
  $('dlError').classList.add('hidden');
  $('dlSuccess').classList.add('hidden');
  $('progressBox').classList.remove('hidden');
  $('barDl').style.width = '0%';
  $('pctLabel').textContent = '0%';
  setDownloadingUi(true);

  let doneCount = 0, errCount = 0, cancelCount = 0;
  try {
    for (const item of targets) {
      if (cancelAll) break;
      if (!queue.includes(item) || item.status !== 'queued') continue;
      currentItem = item;
      item.status = 'working';
      item.pct = 0; item.speed = '—'; item.eta = '—'; item.error = '';
      renderQueue();
      try {
        let filename = '';
        try {
          const info = await window.zypa.analyzeUrl(item.url);
          item.title = info.title;
          filename = extractFilename(info.title);
        } catch { filename = ''; }
        if (!filename) filename = item.title ? extractFilename(item.title) : ('zypa-' + (item.id || 'video'));
        if (usedNames.has(filename.toLowerCase())) {
          filename = filename + '-' + (item.id || item.uid);
        }
        usedNames.add(filename.toLowerCase());
        renderQueue();
        const r = await performDownload(item.url, filename, opts);
        item.status = 'done';
        item.file = r.file;
        item.pct = 100;
        doneCount++;
      } catch (e) {
        const msg = String((e && e.message) || e || '');
        if ((e && e.code === 'CANCELED') || /cancelad/i.test(msg)) {
          item.status = 'canceled';
          cancelCount++;
        } else {
          item.status = 'error';
          item.error = msg || 'Falha no download.';
          errCount++;
        }
      } finally {
        currentItem = null;
        renderQueue();
        if (cancelAll) break;
      }
    }
  } finally {
    queueRunning = false;
    cancelAll = false;
    currentItem = null;
    setDownloadingUi(false);
  }

  if (doneCount || errCount || cancelCount) {
    const bits = [`${doneCount} de ${targets.length} baixado(s)`];
    if (errCount) bits.push(`${errCount} com erro`);
    if (cancelCount) bits.push(`${cancelCount} cancelado(s)`);
    toast('Fila concluída: ' + bits.join(' · '));
  }
  if (doneCount > 0 && errCount === 0) {
    $('dlSuccess').textContent = '';
    const ok = document.createElement('span');
    ok.textContent = '✓ ';
    const strong = document.createElement('strong');
    strong.textContent = 'Concluído!';
    ok.appendChild(strong);
    ok.appendChild(document.createTextNode(` ${doneCount} vídeo(s) na fila foram salvos.`));
    const btn = document.createElement('button');
    btn.className = 'mini';
    btn.textContent = 'Abrir pasta';
    btn.onclick = () => window.zypa.openFolder().catch(() => toast('Não foi possível abrir a pasta.'));
    $('dlSuccess').append(ok, document.createTextNode(' '), btn);
    $('dlSuccess').classList.remove('hidden');
  }
}

$('btnDownload').onclick = async () => {
  $('dlError').classList.add('hidden');
  $('dlSuccess').classList.add('hidden');
  if (queueRunning) return;
  if (queue.some((q) => q.status === 'queued')) {
    await runBatch();
    return;
  }
  const url = $('url').value.trim();
  if (!url) return toast('Cole o link do vídeo');
  if (!state.depsReady) {
    showError('Aguarde a preparação inicial terminar.');
    $('dlError').classList.remove('hidden');
    return;
  }
  if (!(await ensureOutputFolder())) return;
  setDownloadingUi(true);
  $('progressBox').classList.remove('hidden');
  try {
    const r = await performDownload(
      url,
      $('filename').value || $('vTitle').textContent || 'zypa-video',
      snapshotOpts()
    );
    $('dlFile').textContent = String(r.file || '').split(/[\\/]/).pop();
    $('dlFile').classList.remove('hidden');
    $('dlSuccess').textContent = '';
    const ok = document.createElement('span');
    ok.textContent = '✓ ';
    const strong = document.createElement('strong');
    strong.textContent = 'Concluído!';
    ok.appendChild(strong);
    ok.appendChild(document.createTextNode(' Salvo como '));
    const nm = document.createElement('span');
    nm.className = 'mono';
    nm.textContent = String(r.file || '').split(/[\\/]/).pop();
    const btn = document.createElement('button');
    btn.className = 'mini';
    btn.id = 'btnShow';
    btn.textContent = 'Mostrar na pasta';
    btn.onclick = () => window.zypa.showInFolder().catch(() => toast('Arquivo não encontrado.'));
    $('dlSuccess').append(ok, nm, document.createTextNode(' '), btn);
    $('dlSuccess').classList.remove('hidden');
    toast('Download concluído ✓');
  } catch (e) {
    const msg = String((e && e.message) || e || '');
    if (e && e.code === 'CANCELED' || /cancelad/i.test(msg)) {
      toast('Cancelado');
    } else {
      showError(msg || 'Falha no download.');
      if (/atualize o yt-dlp/i.test(msg) && window.zypa.updateYtdlp) {
        const b = document.createElement('button');
        b.className = 'mini';
        b.textContent = 'Atualizar yt-dlp agora';
        b.onclick = async () => {
          b.disabled = true;
          b.textContent = 'Atualizando…';
          try {
            await window.zypa.updateYtdlp();
            toast('yt-dlp atualizado ✓ Tente de novo');
          } catch (ue) {
            toast('Falha ao atualizar: ' + (ue.message || ue));
          }
          b.disabled = false;
          b.textContent = 'Atualizar yt-dlp agora';
        };
        $('dlError').appendChild(document.createElement('br'));
        $('dlError').appendChild(b);
      }
      const c = document.createElement('button');
      c.className = 'mini';
      c.textContent = 'Copiar detalhes';
      c.onclick = async () => {
        try { await window.zypa.writeClipboard(msg); toast('Detalhes copiados'); }
        catch { toast('Não foi possível copiar'); }
      };
      $('dlError').appendChild(document.createElement('br'));
      $('dlError').appendChild(c);
      $('dlError').classList.remove('hidden');
    }
  }
  setDownloadingUi(false);
};
$('btnCancel').onclick = async () => {
  try {
    const ok = await window.zypa.cancelDownload();
    if (queueRunning) {
      toast(ok ? 'Cancelando o vídeo atual…' : 'Nenhum download ativo');
    } else {
      toast(ok ? 'Cancelado' : 'Nenhum download ativo');
    }
  } catch {
    toast('Não foi possível cancelar');
  }
};

// ---------- ATUALIZAÇÕES ----------
const upd = { state: 'idle', version: null };
function setUpdateBar({ text, action, onAction }) {
  $('updateBar').classList.remove('hidden');
  $('updateText').textContent = text;
  const btn = $('btnUpdateAction');
  if (action) {
    btn.classList.remove('hidden');
    btn.disabled = false;
    btn.textContent = action;
    btn.onclick = onAction;
  } else {
    btn.classList.add('hidden');
  }
  $('updProgWrap').classList.add('hidden');
}
function hideUpdateBar() {
  $('updateBar').classList.add('hidden');
  upd.state = 'idle';
}
$('btnUpdateDismiss').onclick = hideUpdateBar;

async function doDownloadUpdate() {
  if (upd.state !== 'available') return;
  upd.state = 'downloading';
  $('btnUpdateAction').disabled = true;
  $('btnUpdateAction').textContent = 'Baixando…';
  $('updProgWrap').classList.remove('hidden');
  try {
    await window.zypa.downloadUpdate();
    toast('Abrindo o instalador…');
  } catch (e) {
    upd.state = 'available';
    $('btnUpdateAction').disabled = false;
    $('btnUpdateAction').textContent = 'Tentar de novo';
    $('updProgWrap').classList.add('hidden');
    toast(e.message || 'Falha ao baixar a atualização.');
  }
}
function showAvailable(v, notes, size) {
  upd.state = 'available';
  upd.version = v;
  const extra = notes ? ' — ' + notes : '';
  const sizeTxt = size ? ` (${fmtBytes(size)})` : '';
  setUpdateBar({
    text: `Nova versão ${v} disponível${sizeTxt}${extra}`,
    action: 'Baixar e instalar',
    onAction: doDownloadUpdate
  });
}
if (window.zypa && window.zypa.onUpdate) {
  window.zypa.onUpdate((ev) => {
    if (ev && ev.type === 'available') showAvailable(ev.version, ev.notes, ev.size);
  });
}
if (window.zypa && window.zypa.onUpdateProgress) {
  window.zypa.onUpdateProgress((p) => {
    $('updProgWrap').classList.remove('hidden');
    $('updProg').style.width = Math.min(100, p.pct) + '%';
    $('btnUpdateAction').textContent = `Baixando ${p.pct}%`;
  });
}
$('btnCheckUpdate').onclick = async () => {
  toast('Verificando atualizações…');
  try {
    const r = await window.zypa.checkForUpdates();
    if (r.status === 'available') {
      showAvailable(r.version, r.notes, r.size);
    } else if (r.status === 'latest') {
      toast(`ZYPA atualizado ✓ (v${r.version})`);
    } else if (r.status === 'disabled') {
      toast('Canal de atualização não configurado.');
    } else {
      toast(r.message || 'Não foi possível verificar agora.');
    }
  } catch {
    toast('Não foi possível verificar agora.');
  }
};

// ---------- INIT ----------
async function loadSettings() {
  try {
    const s = await window.zypa.getSettings();
    if (s.outputDir) $('folder').value = s.outputDir;
    state.mode = s.mode || 'mp4';
    state.quality = s.quality || 'best';
    state.audioQuality = s.audioQuality || '320K';
    document.querySelectorAll('#quals button').forEach((b) => b.classList.toggle('active', b.dataset.q === state.quality));
    document.querySelectorAll('#mp3quals button').forEach((b) => b.classList.toggle('active', b.dataset.mq === state.audioQuality));
    applyModeUi();
  } catch {}
}

(async () => {
  try {
    const info = await window.zypa.getAppInfo();
    $('verLabel').textContent = 'v' + info.version;
    state.updateConfigured = !!info.updateConfigured;
    if (!state.updateConfigured) $('btnCheckUpdate').classList.add('hidden');
  } catch {}
  await loadSettings();
  await boot();
})();
