'use strict';

const $ = (id) => document.getElementById(id);
const state = {
  mode: 'mp4',
  quality: 'best',
  audioQuality: '320K',
  theme: localStorage.getItem('zypa-theme') || 'dark',
  info: null,
  infoUrl: '',
  autoFilename: '',
  downloading: false,
  depsReady: false,
  updateConfigured: false,
  appVersion: '',
  logPath: '',
  license: null
};
const MP3_KBPS = { '320K': 320, '256K': 256, '192K': 192, '128K': 128, '96K': 96, '64K': 64 };

function toast(msg) {
  const t = document.createElement('div');
  t.className = 'toast';
  t.setAttribute('role', 'status');
  t.textContent = msg;
  $('toasts').appendChild(t);
  // saída pelo mesmo caminho da entrada, mais rápida (180ms no CSS)
  setTimeout(() => t.classList.add('toast-out'), 3020);
  setTimeout(() => t.remove(), 3200);
}

// ---------- MOVIMENTO (frente F) ----------
// Progresso é transform scaleX escrito direto no preenchimento: composite-
// only, sem layout a cada evento e sem variável herdada recalculando filhos.
function reducedMotion() {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}
function setBarFill(fill, pct, instant) {
  const v = Math.max(0, Math.min(100, Number(pct) || 0));
  if (instant) {
    // reset não anima de volta: barra nova começa do zero, sem rebobinar
    fill.style.transition = 'none';
    fill.style.transform = `scaleX(${v / 100})`;
    void fill.offsetWidth;
    fill.style.transition = '';
  } else {
    fill.style.transform = `scaleX(${v / 100})`;
  }
}
// Sem % confiável (analisando/retry): brilho indeterminado e progressbar
// sem aria-valuenow — leitor de tela ouve "indeterminado", não um % falso.
function setBarIndeterminate(bar, on) {
  bar.classList.toggle('indeterminate', !!on);
  if (on) bar.removeAttribute('aria-valuenow');
}
function statusKind(status) {
  if (status === 'analisando') return 'analyzing';
  if (status === 'convertendo') return 'converting';
  if (status === 'concluído') return 'done';
  if (status === 'erro') return 'error';
  if (status === 'cancelado') return 'canceled';
  if (/^tentando/.test(status || '')) return 'retrying';
  return 'downloading';
}
// Chip principal: pop só quando o ESTADO troca, nunca a cada % (sem piscar).
function setStatusChip(text, kind) {
  const chip = $('statusChip');
  const k = kind || statusKind(text);
  const changed = chip.dataset.state !== k;
  chip.textContent = text;
  chip.dataset.state = k;
  if (changed) {
    chip.classList.remove('chip-pop');
    void chip.offsetWidth;
    chip.classList.add('chip-pop');
  }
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
  return { bytes: b, note: b ? `MP4 ${label} · vídeo + áudio` : 'sem tamanho pra esta qualidade' };
}
function updateEstimate() {
  const { bytes, note } = currentEstimate();
  $('estSize').textContent = bytes > 0 ? '~' + fmtBytes(bytes) : '—';
  $('estNote').textContent = state.info ? note : '';
}

// ---------- SETTINGS (persiste ao escolher, não só ao baixar — F-11) ----------
let persistTimer = null;
function persistSettingsSoon() {
  clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    if (window.zypa && window.zypa.setSettings) {
      window.zypa.setSettings({
        mode: state.mode, quality: state.quality, audioQuality: state.audioQuality
      }).catch(() => {});
    }
  }, 250);
}
function syncPressed(selector, attr, value) {
  document.querySelectorAll(selector).forEach((b) => {
    const on = b.dataset[attr] === String(value);
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
}

// ---------- TEMA ----------
// Troca claro/escuro ANIMADA: revelação circular (variante circle) que
// nasce no centro do botão de tema e expande até cobrir a janela em
// 400ms ease-in-out, via View Transitions — adaptada do
// AnimatedThemeToggler do Magic UI (Nazam Kalsi). O snapshot do tema
// novo entra recortado por clip-path circle() sobre o antigo: cada
// região mostra um tema inteiro por vez, contraste AA dos dois lados
// durante e depois, sem cor intermediária. Coordenadas em % da
// viewport (px cai na posição errada em escala fracionária do Windows).
// O escopo (data-zypa-theme-vt + variáveis) só existe durante a troca,
// para não afetar nenhuma outra transição. Troca dupla durante a
// animação fica pendente e entra ao terminar, sem perder o clique.
// prefers-reduced-motion ou sem View Transitions: troca instantânea.
// A preferência salva ANTES de animar: fechar no meio não perde a escolha.
let themeTransitioning = false;
let themePending = null;
function setThemeDom(t, real) {
  document.documentElement.dataset.theme = real;
  document.querySelectorAll('.theme-switch button').forEach((b) => {
    b.classList.toggle('active', b.dataset.t === t);
    b.setAttribute('aria-pressed', b.dataset.t === t ? 'true' : 'false');
  });
}
function applyTheme(t, originEl, initial) {
  state.theme = t;
  localStorage.setItem('zypa-theme', t);
  let real = t;
  if (t === 'auto') real = window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  if (themeTransitioning && !initial) { themePending = { t, originEl }; return; }
  const from = document.documentElement.dataset.theme;
  const mode = window.ZypaTheme.decideThemeAnimation({
    from, to: real, initial: !!initial,
    reducedMotion: reducedMotion(),
    hasViewTransition: typeof document.startViewTransition === 'function'
  });
  if (mode === 'instant') { setThemeDom(t, real); return; }
  const anchor = originEl || document.querySelector('.theme-switch');
  const rect = anchor ? anchor.getBoundingClientRect() : null;
  const x = rect ? rect.left + rect.width / 2 : window.innerWidth - 80;
  const y = rect ? rect.top + rect.height / 2 : 40;
  const root = document.documentElement;
  const clipPath = window.ZypaTheme.clipPaths(x, y, window.innerWidth, window.innerHeight);
  root.dataset.zypaThemeVt = 'active';
  root.style.setProperty('--zypa-theme-vt-duration', window.ZypaTheme.DURATION_MS + 'ms');
  // Fixa o círculo fechado via CSS para o tema novo nunca pintar sem
  // recorte entre o snapshot e a animação começar.
  root.style.setProperty('--zypa-theme-vt-clip-from', clipPath[0]);
  themeTransitioning = true;
  let anim = null;
  const cleanup = () => {
    themeTransitioning = false;
    delete root.dataset.zypaThemeVt;
    root.style.removeProperty('--zypa-theme-vt-duration');
    root.style.removeProperty('--zypa-theme-vt-clip-from');
    if (anim) { try { anim.cancel(); } catch { /* já terminou */ } anim = null; }
    if (themePending) {
      const pending = themePending;
      themePending = null;
      applyTheme(pending.t, pending.originEl);
    }
  };
  let transition;
  try {
    transition = document.startViewTransition(() => setThemeDom(t, real));
  } catch {
    cleanup();
    setThemeDom(t, real);
    return;
  }
  if (transition && transition.finished && typeof transition.finished.finally === 'function') {
    transition.finished.finally(cleanup).catch(() => {});
  } else {
    cleanup();
  }
  if (transition && transition.ready && typeof transition.ready.then === 'function') {
    transition.ready.then(() => {
      anim = root.animate(
        { clipPath },
        {
          duration: window.ZypaTheme.DURATION_MS,
          easing: 'ease-in-out',
          fill: 'forwards',
          pseudoElement: '::view-transition-new(root)'
        });
    }).catch(() => {});
  }
}
document.querySelectorAll('.theme-switch button').forEach((b) => { b.onclick = () => applyTheme(b.dataset.t, b); });
applyTheme(state.theme, null, true);
window.matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => applyTheme(state.theme));
if (window.zypa && window.zypa.onSystemTheme) {
  window.zypa.onSystemTheme(() => { if (state.theme === 'auto') applyTheme('auto'); });
}

// ---------- MODO / QUALIDADE ----------
function applyQualityAvailability() {
  // Botões MP4 refletem o vídeo analisado (ou todos livres sem análise),
  // nunca o formato anterior: analisar em MP3 e voltar p/ MP4 deixava
  // as qualidades desabilitadas para sempre.
  const info = state.info;
  const sides = info && Array.isArray(info.qualities)
    ? info.qualities.map((q) => q.height) : [];
  const sizes = (info && info.sizes) || {};
  document.querySelectorAll('#quals button').forEach((b) => {
    const sz = b.querySelector('[data-sz]');
    if (sz) sz.textContent = sizes[b.dataset.q] ? '~' + fmtBytes(sizes[b.dataset.q]) : '';
    if (!info || b.dataset.q === 'best') {
      b.disabled = state.mode === 'mp3';
      b.style.opacity = '1';
      b.title = '';
      return;
    }
    const q = Number(b.dataset.q);
    const nearest = sides.filter((h) => h <= q).sort((x, y) => y - x)[0];
    const ok = nearest != null;
    b.disabled = !ok || state.mode === 'mp3';
    b.style.opacity = ok ? '1' : '.3';
    // "Disponível" honesto: 360p num vídeo 144p baixa 144p, e diz isso.
    b.title = !ok ? 'Não tem neste vídeo'
      : nearest < q ? `Neste vídeo baixa em ${nearest}p (o maior até ${q}p)` : '';
  });
}
function applyModeUi() {
  const isMp3 = state.mode === 'mp3';
  syncPressed('#modeSeg button', 'mode', state.mode);
  $('extLabel').textContent = isMp3 ? '.mp3' : '.mp4';
  // Um formato, um campo: MP3 mostra só kbps, MP4 só resolução.
  $('mp3Field').classList.toggle('hidden', !isMp3);
  $('mp4Field').classList.toggle('hidden', isMp3);
  $('mp3Field').setAttribute('aria-hidden', isMp3 ? 'false' : 'true');
  $('mp4Field').setAttribute('aria-hidden', isMp3 ? 'true' : 'false');
  applyQualityAvailability();
  updateEstimate();
}
// Menor qualidade (360p / 64 kbps) pede confirmação uma vez por escolha;
// a melhor qualidade nunca pede. Trocar aplica 720p / 192 kbps.
let lowQualityResolve = null;
function confirmLowestQuality(mode) {
  lowQualityMode = mode;
  const isMp3 = mode === 'mp3';
  $('lowQualityText').textContent = isMp3
    ? '64 kbps soa abafado. Usar mesmo assim ou trocar pra 192 kbps?'
    : '360p fica borrado em tela grande. Usar mesmo assim ou trocar pra 720p?';
  const dlg = $('lowQualityDialog');
  return new Promise((resolve) => {
    lowQualityResolve = resolve;
    if (dlg && typeof dlg.showModal === 'function') {
      if (!dlg.open) dlg.showModal();
      $('btnLowQualityBetter').focus();
    } else {
      resolve(false); // sem dialog nativo, cai p/ a melhor (nunca aceita em silêncio)
    }
  });
}
let lowQualityMode = 'mp4';
function closeLowQuality(keepLowest) {
  const dlg = $('lowQualityDialog');
  if (dlg && dlg.open) dlg.close();
  if (keepLowest) {
    // Confirmação explícita fica registrada: settings restaurada com a
    // menor qualidade só é aceita sem perguntar se já houve confirmação.
    try { localStorage.setItem('zypa-low-quality-confirmed-' + lowQualityMode, '1'); } catch {}
  }
  if (lowQualityResolve) { const r = lowQualityResolve; lowQualityResolve = null; r(keepLowest); }
}
// Privacidade (LGPD): abre do rodapé e da tela de ativação.
// Aceite só depois de rolar até o fim (margem pequena, teclado vale:
// a caixa de rolagem recebe foco e PageDown/End rolam). O aceite fica
// registrado neste PC com a versão da política; mudou a versão, pede
// de novo. Isto nunca trava a atualização do app.
const PRIVACY_ACCEPT_KEY = 'zypa-privacy-accepted-version';
function privacyAcceptedVersion() {
  try { return localStorage.getItem(PRIVACY_ACCEPT_KEY) || ''; } catch { return ''; }
}
function privacyNeedsAcceptance() {
  const api = window.ZypaPrivacy;
  return api ? api.needsAcceptance(privacyAcceptedVersion()) : false;
}
function syncPrivacyAccept() {
  const box = $('privacyScroll');
  const btn = $('btnPrivacyClose');
  const api = window.ZypaPrivacy;
  const done = api ? api.isScrolledToBottom(box) : true;
  btn.disabled = !done;
  btn.textContent = done ? 'Li e aceito' : 'Role até o fim';
  $('privacyHint').textContent = done
    ? 'Pronto. Toca em Li e aceito.'
    : 'Role até o fim para aceitar.';
  const fill = $('privacyProgressFill');
  if (fill && api) fill.style.transform = 'scaleX(' + api.scrollProgress(box) + ')';
  return done;
}
function openPrivacy() {
  const dlg = $('privacyDialog');
  if (dlg && typeof dlg.showModal === 'function' && !dlg.open) {
    dlg.showModal();
    const box = $('privacyScroll');
    // Quem já aceitou esta versão pode reler e fechar sem rolar tudo:
    // o aceite já está registrado. Quem não aceitou, rola até o fim.
    if (!privacyNeedsAcceptance()) box.scrollTop = box.scrollHeight;
    else box.scrollTop = 0;
    syncPrivacyAccept();
    box.focus();
  }
}
$('privacyScroll').addEventListener('scroll', syncPrivacyAccept, { passive: true });
$('btnPrivacy').onclick = openPrivacy;
$('btnPrivacyLicense').onclick = openPrivacy;
$('btnPrivacyClose').onclick = () => {
  if (!syncPrivacyAccept()) return;
  try {
    localStorage.setItem(PRIVACY_ACCEPT_KEY,
      window.ZypaPrivacy ? window.ZypaPrivacy.PRIVACY_VERSION : '');
  } catch {}
  $('privacyDialog').close();
};
// Esc não pula o aceite pendente; com aceite registrado, fecha normal.
$('privacyDialog').addEventListener('cancel', (e) => {
  if (privacyNeedsAcceptance()) e.preventDefault();
});

$('btnLowQualityKeep').onclick = () => closeLowQuality(true);
$('btnLowQualityBetter').onclick = () => closeLowQuality(false);
// Esc/clique fora NÃO aceita a menor qualidade: cai para a melhor.
$('lowQualityDialog').addEventListener('cancel', (e) => { e.preventDefault(); closeLowQuality(false); });
document.querySelectorAll('#modeSeg button').forEach((b) => {
  b.onclick = () => { state.mode = b.dataset.mode; applyModeUi(); persistSettingsSoon(); renderQueue(); };
});
document.querySelectorAll('#quals button').forEach((b) => {
  b.onclick = async () => {
    if (b.disabled) return;
    let q = b.dataset.q;
    const api = batchApi();
    if (api.isLowestQuality && api.isLowestQuality('mp4', q) && state.quality !== q) {
      if (!(await confirmLowestQuality('mp4'))) q = api.betterQuality('mp4');
    }
    state.quality = q;
    syncPressed('#quals button', 'q', state.quality);
    updateEstimate();
    persistSettingsSoon();
  };
});
document.querySelectorAll('#mp3quals button').forEach((b) => {
  b.onclick = async () => {
    let q = b.dataset.mq;
    const api = batchApi();
    if (api.isLowestQuality && api.isLowestQuality('mp3', q) && state.audioQuality !== q) {
      if (!(await confirmLowestQuality('mp3'))) q = api.betterQuality('mp3');
    }
    state.audioQuality = q;
    syncPressed('#mp3quals button', 'mq', state.audioQuality);
    updateEstimate();
    persistSettingsSoon();
  };
});

// ---------- PASTA ----------
$('btnFolder').onclick = async () => {
  try {
    const f = await window.zypa.selectFolder();
    if (f) {
      $('folder').value = f;
      toast(queueRunning
        ? 'Pasta nova vale pro próximo lote. Este continua na anterior.'
        : 'Pasta definida ✓');
    }
  } catch (e) {
    toast(e.message || 'Não deu pra escolher a pasta.');
  }
};
async function openFolderVisible() {
  try {
    const ok = await window.zypa.openFolder();
    if (ok === false) toast('Não achei essa pasta. Escolhe de novo.');
  } catch (e) {
    toast((e && e.message) || 'Não deu pra abrir a pasta.');
  }
}
$('btnOpenFolder').onclick = async () => {
  if (!$('folder').value) return toast('Escolhe uma pasta primeiro');
  await openFolderVisible();
};
let pasteBusy = false;
let lastPasteDiagnostic = '';
function hidePasteDiag() {
  lastPasteDiagnostic = '';
  const box = $('pasteDiag');
  if (box) box.classList.add('hidden');
}
function showPasteDiag(info, headline) {
  const api = batchApi();
  const diag = api.buildPasteDiagnostic
    ? api.buildPasteDiagnostic({ version: state.appVersion, logPath: state.logPath, ...info })
    : '';
  lastPasteDiagnostic = diag;
  $('pasteDiagTitle').textContent = headline;
  $('pasteDiagText').textContent =
    'Motivo: ' + (info.kindLabel || info.kind || info.reason || 'desconhecido') +
    ' · fonte: ' + (info.source || 'nenhuma') +
    ' · formatos: ' + ((info.formats || []).join(', ') || 'nenhum') +
    '. Tente copiar de novo ou usar Ctrl+V no campo.';
  $('pasteDiagLog').textContent = state.logPath ? 'Log: ' + state.logPath : '';
  $('pasteDiag').classList.remove('hidden');
}
$('btnClosePasteDiag').onclick = hidePasteDiag;
$('btnCopyPasteDiag').onclick = async () => {
  if (!lastPasteDiagnostic) return;
  try {
    await window.zypa.writeClipboard(lastPasteDiagnostic);
    toast('Copiado ✓');
  } catch {
    toast('Não deu pra copiar');
  }
};
$('btnPaste').onclick = async () => {
  if (pasteBusy) return;
  pasteBusy = true;
  $('btnPaste').disabled = true;
  const btnLabel = $('btnPaste').textContent;
  $('btnPaste').textContent = 'Colando…';
  hidePasteDiag();
  const api = batchApi();
  const sanitize = (v) => (api.sanitizeClipboardText ? api.sanitizeClipboardText(v) : (typeof v === 'string' ? v.trim() : ''));
  let clip = null;
  let fallback = 'não usado';
  let fallbackError = '';
  try {
    try {
      clip = await window.zypa.readClipboard();
    } catch (e) {
      // Erro de leitura/contrato nunca vira "área vazia".
      showPasteDiag({
        kind: 'erro-de-leitura', kindLabel: 'erro ao ler a área de transferência',
        errorCode: (e && e.code) || 'IPC', fallback
      }, 'Não consegui ler o que você copiou');
      toast('Não consegui ler. Tenta Ctrl+V no campo.');
      return;
    }
    let text = sanitize(clip && clip.text);
    if (!text && navigator.clipboard && typeof navigator.clipboard.readText === 'function') {
      // Fallback do navegador (permissão clipboard-read liberada só
      // para zypa://app no main): se ele negar, isso é registrado —
      // não vira aviso de área vazia.
      try {
        text = sanitize(await navigator.clipboard.readText());
        fallback = text ? 'leu texto' : 'voltou vazio';
      } catch (e) {
        fallbackError = (e && e.name) || 'Error';
        fallback = 'negado (' + fallbackError + ')';
      }
    } else if (!text) {
      fallback = 'indisponível';
    }
    const diagInfo = {
      source: (clip && clip.source) || (text ? 'navegador' : ''),
      formats: (clip && clip.formats) || [],
      lengths: (clip && clip.lengths) || {},
      errors: (clip && clip.errors) || [],
      attempts: (clip && clip.attempts) || 0,
      truncated: !!(clip && clip.truncated),
      reason: (clip && clip.reason) || '',
      fallback
    };
    if (!text) {
      const kind = api.pasteFailureKind
        ? api.pasteFailureKind({ ...diagInfo, fallbackError })
        : 'unreadable';
      if (kind === 'empty') {
        toast('Nada copiado ainda. Copia um link e toca em Colar.');
      } else {
        showPasteDiag({
          ...diagInfo, kind,
          kindLabel: 'copiado, mas sem texto aproveitável'
        }, 'Não consegui aproveitar a cópia');
        toast('Não achei link na cópia. Detalhes abaixo do campo.');
      }
      return;
    }
    const plan = api.planPaste ? api.planPaste(text) : null;
    if (!plan || plan.action === 'empty' || plan.action === 'invalid') {
      showPasteDiag({
        ...diagInfo, kind: 'sem-link-valido',
        kindLabel: 'texto sem link do YouTube'
      }, 'Isso não tem link do YouTube');
      toast('Sem link do YouTube na cópia. Nada colado.');
      return;
    }
    if (clip && clip.truncated) {
      toast(clip.preservedUrls
        ? 'Texto enorme: cortei o excesso, os links ficaram. Confere a fila.'
        : 'Texto enorme e cortado. Confere se entrou tudo.');
    }
    if (plan.action === 'batch') {
      const stats = addLinksToQueue(plan.parsed);
      reportQueueStats(stats, plan.parsed, plan.parsed.links.length);
      if (stats.added > 0) $('url').value = '';
      invalidatePreview();
      updateUrlHint();
    } else {
      // Link único válido: entra no campo e já pode Analisar/Adicionar.
      $('url').value = plan.url;
      invalidatePreview();
      updateUrlHint();
      $('url').focus();
      toast('Link colado ✓ Agora Analisar.');
    }
  } catch (e) {
    showPasteDiag({
      kind: 'erro-interno', kindLabel: 'erro interno ao colar',
      errorCode: (e && e.code) || '', fallback
    }, 'Não consegui colar');
    toast('Não deu pra colar. Detalhes abaixo do campo.');
  } finally {
    pasteBusy = false;
    $('btnPaste').disabled = false;
    $('btnPaste').textContent = btnLabel;
  }
};
$('btnClear').onclick = () => { $('url').value = ''; invalidatePreview(); updateUrlHint(); $('url').focus(); };

// ---------- LICENÇA (ativação: mesma chave, 1 PC + 1 celular) ----------
// A trava de verdade fica no processo principal; aqui é a tela e as
// mensagens. Status nunca traz chave nem token — só plano e prazos.
function fmtLicenseDate(iso) {
  const ms = Date.parse(iso || '');
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  return pad(d.getDate()) + '/' + pad(d.getMonth() + 1) + '/' + d.getFullYear();
}
function licenseSummary(st) {
  if (!st) return '';
  const plan = st.planLabel ? 'Licença ' + st.planLabel : 'Licença ativa';
  const exp = st.licenseExpiresAt
    ? 'vence em ' + fmtLicenseDate(st.licenseExpiresAt)
    : (st.plan === 'vitalicio' ? 'não vence' : '');
  const key = st.keyPrefix ? 'chave ' + st.keyPrefix + '…' : '';
  return [plan, exp, key].filter(Boolean).join(' · ');
}
function updateLicenseFooter(st) {
  const el = $('licenseFootLabel');
  if (!el) return;
  el.textContent = st && st.active ? licenseSummary(st)
    : (st && st.configured === false ? 'ativação em breve' : 'sem licença ativa');
}
let licenseDiagnostic = '';
function showLicenseMsg(msg, details) {
  const el = $('licenseMsg');
  licenseDiagnostic = details ? ((msg || '') + '\n' + details) : '';
  el.textContent = msg ? (msg + (details ? '\n' + details : '')) : '';
  el.classList.toggle('hidden', !msg);
  const btn = $('btnLicenseDiag');
  if (btn) btn.classList.toggle('hidden', !licenseDiagnostic);
}
function showLicenseGate(st, opts = {}) {
  state.license = st || state.license;
  const cur = state.license;
  const expired = !!(cur && !cur.active && (cur.state === 'expired' || cur.code === 'LICENSE_EXPIRED'));
  const blocked = !!(cur && !cur.active && (cur.state === 'denied' || cur.code === 'LICENSE_BLOCKED'));
  $('licenseGate').dataset.state = cur && cur.active ? 'active' : expired ? 'expired' : blocked ? 'blocked' : 'activate';
  $('licenseTitle').textContent = cur && cur.active ? 'Sua licença'
    : expired ? 'Seu prazo acabou'
    : blocked ? 'Licença bloqueada'
    : 'Ative seu ZYPA';
  $('licenseSub').innerHTML = expired
    ? 'Renova e cola a chave nova aqui. Semana <strong>R$ 7,90</strong> · Mês <strong>R$ 14,90</strong> · Ano <strong>R$ 24,90</strong> · Vitalício <strong>R$ 37,00</strong> — no WhatsApp ou na DM <strong>@wanderley.hq</strong>.'
    : blocked
      ? 'Fala com quem te vendeu o ZYPA, no WhatsApp ou na DM <strong>@wanderley.hq</strong>. Atualizar o app continua liberado.'
      : 'Cole a chave da compra. A mesma chave vale para <strong>1 PC e 1 celular</strong>. Neste PC, funciona sem internet por até 3 dias.';
  const current = $('licenseCurrent');
  if (cur && cur.active) {
    current.textContent = '✓ ' + licenseSummary(cur) +
      '. Pra trocar, cola a nova abaixo.';
    current.classList.remove('hidden');
  } else {
    current.classList.add('hidden');
  }
  showLicenseMsg(opts.message || (cur && !cur.active ? cur.message : ''));
  const canRetry = !!(cur && cur.configured !== false && !cur.active &&
    cur.state && cur.state !== 'needs-activation' && cur.state !== 'not-configured');
  $('btnLicenseRetry').classList.toggle('hidden', !canRetry);
  $('btnLicenseBack').classList.toggle('hidden', !(opts.canGoBack && cur && cur.active));
  $('licenseGate').classList.remove('hidden');
  setTimeout(() => { try { $('licenseKey').focus(); } catch {} }, 60);
}
function hideLicenseGate() {
  $('licenseGate').classList.add('hidden');
  showLicenseMsg('');
}
function isLicenseError(e) {
  return !!(e && typeof e.code === 'string' && e.code.startsWith('LICENSE_'));
}
async function showLicenseGateFromError(e) {
  let st = null;
  try { st = await window.zypa.getLicenseStatus(false); } catch {}
  showLicenseGate(st, { message: (e && e.message) || (st && st.message) || '' });
  updateLicenseFooter(st);
}
async function afterLicenseActive(st) {
  state.license = st;
  updateLicenseFooter(st);
  hideLicenseGate();
  $('licenseKey').value = '';
  if (!state.depsReady) await boot();
}
// Formata enquanto digita/cola: ZYPA-XXXXX-XXXXX-XXXXX-XXXXX.
// Colar a mensagem inteira também funciona — a chave é encontrada nela.
function extractKeyText(text) {
  const up = String(text || '').toUpperCase();
  const m = up.match(/ZYPA[\s-]?[0-9A-Z]{5}(?:[\s-]?[0-9A-Z]{5}){3}/);
  return m ? m[0] : up.trim();
}
function formatLicenseField() {
  const input = $('licenseKey');
  const raw = extractKeyText(input.value);
  const chars = raw.replace(/[^A-Z0-9]/g, '');
  let body;
  if (chars.startsWith('ZYPA')) body = chars.slice(4);
  else if (chars.length <= 4 && 'ZYPA'.startsWith(chars)) { input.value = chars; return; }
  else body = chars;
  body = body.slice(0, 20);
  const groups = body.match(/.{1,5}/g) || [];
  input.value = 'ZYPA' + groups.map((g) => '-' + g).join('');
}
$('licenseKey').addEventListener('input', formatLicenseField);
$('licenseKey').addEventListener('paste', (ev) => {
  let text = ev.clipboardData && ev.clipboardData.getData('text');
  if (!text && ev.clipboardData) {
    const html = ev.clipboardData.getData('text/html') || '';
    text = html.replace(/<[^>]*>/g, ' ');
  }
  if (typeof text === 'string' && text) {
    ev.preventDefault();
    $('licenseKey').value = extractKeyText(text);
    formatLicenseField();
  }
});
$('licenseKey').addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter') { ev.preventDefault(); $('btnLicenseActivate').click(); }
});
$('btnLicensePaste').onclick = async () => {
  // Mesmo caminho do Colar principal: leitura multi-formato do main,
  // reserva navigator.clipboard e diagnóstico visível quando não lê —
  // nunca "nada copiado" mentindo nem falha silenciosa.
  let clip = null;
  let fallback = 'não usado';
  try {
    clip = await window.zypa.readClipboard();
  } catch (e) {
    showLicenseMsg('Não consegui ler o que você copiou. Cola com Ctrl+V no campo.',
      'Diagnóstico colar: erro-de-leitura · ' + ((e && e.code) || 'IPC'));
    $('licenseKey').focus();
    return;
  }
  let text = clip && typeof clip.text === 'string' ? clip.text : '';
  if (!text.trim() && navigator.clipboard && typeof navigator.clipboard.readText === 'function') {
    try {
      text = await navigator.clipboard.readText();
      fallback = text && text.trim() ? 'leu texto' : 'voltou vazio';
    } catch (e) {
      fallback = 'negado (' + ((e && e.name) || 'Error') + ')';
    }
  } else if (!text.trim()) {
    fallback = 'indisponível';
  }
  if (!text || !text.trim()) {
    const formats = clip && Array.isArray(clip.formats) && clip.formats.length
      ? clip.formats.join(',') : '-';
    const reason = (clip && clip.reason) || 'vazio';
    if (reason === 'empty' && fallback === 'voltou vazio') {
      showLicenseMsg('Nada copiado ainda. Copia a chave e toca em Colar.');
    } else {
      showLicenseMsg('Não consegui aproveitar a cópia. Cola com Ctrl+V no campo.',
        'Diagnóstico colar: ' + reason + ' · formatos ' + formats + ' · reserva ' + fallback);
    }
    $('licenseKey').focus();
    return;
  }
  $('licenseKey').value = extractKeyText(text);
  formatLicenseField();
  showLicenseMsg('');
  $('licenseKey').focus();
};
$('btnLicenseActivate').onclick = async () => {
  const btn = $('btnLicenseActivate');
  const key = $('licenseKey').value.trim();
  if (!key) { showLicenseMsg('Cola a chave da compra pra ativar.'); $('licenseKey').focus(); return; }
  btn.disabled = true;
  btn.textContent = 'Ativando…';
  showLicenseMsg('');
  try {
    const st = await window.zypa.activateLicense(key);
    toast('ZYPA ativado ✓' + (st && st.planLabel ? ' Plano ' + st.planLabel : ''));
    await afterLicenseActive(st);
  } catch (e) {
    showLicenseMsg((e && e.message) || 'Não deu pra ativar. Tenta de novo.',
      e && typeof e.details === 'string' ? e.details : '');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Ativar neste PC';
  }
};
$('btnLicenseDiag').onclick = async () => {
  if (!licenseDiagnostic) return;
  try {
    await window.zypa.writeClipboard(licenseDiagnostic);
    toast('Diagnóstico copiado ✓');
  } catch {
    toast('Não consegui copiar.');
  }
};
$('btnLicenseRetry').onclick = async () => {
  const btn = $('btnLicenseRetry');
  btn.disabled = true;
  btn.textContent = 'Validando…';
  try {
    const st = await window.zypa.validateLicense();
    if (st && st.active) {
      toast('Licença validada ✓');
      await afterLicenseActive(st);
    } else {
      showLicenseGate(st);
    }
  } catch (e) {
    showLicenseMsg((e && e.message) || 'Não deu pra validar. Confere a internet e tenta de novo.');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Validar de novo';
  }
};
$('btnLicenseBack').onclick = () => hideLicenseGate();
$('btnLicenseOpen').onclick = async () => {
  let st = state.license;
  try { st = await window.zypa.getLicenseStatus(false); } catch {}
  showLicenseGate(st, { canGoBack: true });
};
if (window.zypa && window.zypa.onLicenseChanged) {
  window.zypa.onLicenseChanged((st) => {
    if (!st) return;
    state.license = st;
    updateLicenseFooter(st);
    // Bloqueio/vencimento aprendido com o app aberto: a tela aparece.
    if (!st.active && $('licenseGate').classList.contains('hidden')) {
      showLicenseGate(st);
    }
  });
}

// ---------- ABERTURA ----------
function setBoot(text, pct) {
  $('bootText').textContent = text;
  if (pct != null) {
    const v = Math.max(3, Math.min(100, pct));
    setBarFill($('bootFill'), v);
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
    if (!p) return;
    const base = p.tool === 'yt-dlp' ? 10 : 35;
    const span = p.tool === 'yt-dlp' ? 25 : 65;
    const label = (p.phase === 'extraindo' || p.phase === 'pronto')
      ? 'Quase lá…'
      : 'Baixando o que falta…';
    setBoot(label, base + ((Number(p.pct) || 0) / 100) * span);
  });
}

async function boot() {
  state.depsReady = false;
  $('boot').classList.remove('done');
  setBoot('Preparando…', 5);
  try {
    let d = await window.zypa.checkDependencies();
    if (!d.ytDlp.exists) {
      setBoot('Baixando o yt-dlp…', 10);
      await window.zypa.installYtDlp();
      d = await window.zypa.checkDependencies();
    }
    if (!d.ffmpeg.exists || !d.ffprobe.exists) {
      setBoot('Baixando o ffmpeg…', 35);
      await window.zypa.installFfmpeg();
      d = await window.zypa.checkDependencies();
    }
    if (!d.allOk) throw new Error('Não deu pra preparar. Tenta de novo.');
    state.depsReady = true;
    scheduleTitleFetch(); // fila restaurada sem nome busca em 2º plano
    setBoot('Pronto! ✓', 100);
    setTimeout(() => $('boot').classList.add('done'), 450);
  } catch (e) {
    const msg = e && e.code === 'NETWORK'
      ? 'Sem internet. Conecta e tenta de novo.'
      : (e && e.message) || 'Não deu pra preparar. Tenta de novo.';
    bootFail(msg);
    if (isLicenseError(e)) showLicenseGateFromError(e);
  }
}

// ---------- ANALISAR ----------
function extractFilename(title) {
  if (window.ZypaBatch && window.ZypaBatch.filenameFromTitle) {
    return window.ZypaBatch.filenameFromTitle(title);
  }
  let s = (title || 'zypa-video').replace(/[\u0000-\u001f<>:"/\\|?*%]/g, '').replace(/\s+/g, ' ').trim();
  // corta por code point: emoji no limite não vira surrogate órfão (onda-08)
  s = Array.from(s.replace(/[. ]+$/g, '')).slice(0, 80).join('').trim() || 'zypa-video';
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(s)) s = '_' + s;
  return s;
}
// estado obsoleto (onda2-04): trocar o link invalida preview/nome/qualidades
function invalidatePreview() {
  const url = $('url').value.trim();
  if (state.info && url === state.infoUrl) return;
  state.info = null;
  state.infoUrl = '';
  $('preview').classList.add('hidden');
  $('analyzeError').classList.add('hidden');
  if (state.autoFilename && $('filename').value === state.autoFilename) {
    $('filename').value = '';
  }
  state.autoFilename = '';
  applyQualityAvailability();
  document.querySelectorAll('#mp3quals button [data-msz]').forEach((sz) => { sz.textContent = ''; });
  updateEstimate();
}
$('url').addEventListener('input', invalidatePreview);

async function analyzeCurrent(url) {
  const info = await window.zypa.analyzeUrl(url);
  if (!info || typeof info !== 'object') throw new Error('Não consegui ler esse vídeo.');
  if (!Array.isArray(info.qualities)) info.qualities = [];
  if (typeof info.title !== 'string') info.title = 'Sem título';
  if (typeof info.channel !== 'string') info.channel = '';
  if (window.ZypaBatch && window.ZypaBatch.cleanTitleText) {
    info.title = window.ZypaBatch.cleanTitleText(info.title) || 'Sem título';
  }
  // Link editado durante a análise: o preview é do link antigo e não
  // pode aparecer como se fosse do atual.
  if ($('url').value.trim() && $('url').value.trim() !== url) {
    invalidatePreview();
    return info;
  }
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
  applyQualityAvailability();
  const sides = info.qualities.map((q) => q.height);
  const maxSide = sides.length ? Math.max(...sides) : 0;
  if (state.quality !== 'best' && maxSide && Number(state.quality) > maxSide) {
    // cai para a maior qualidade que o vídeo realmente tem (não p/ Máxima)
    const opts = [2160, 1440, 1080, 720, 480, 360].filter((q) => q <= maxSide);
    let next = opts.length ? String(opts[0]) : 'best';
    // Rebaixamento automático para a MENOR qualidade também pede
    // confirmação — não é atalho para contornar o aviso.
    if (next === '360' && state.quality !== '360') {
      if (!(await confirmLowestQuality('mp4'))) {
        next = opts.includes(480) ? '480' : 'best';
      }
    }
    state.quality = next;
    syncPressed('#quals button', 'q', state.quality);
    applyQualityAvailability();
    persistSettingsSoon();
  }
  document.querySelectorAll('#mp3quals button').forEach((b) => {
    const sz = b.querySelector('[data-msz]');
    if (sz) {
      const bytes = mp3Bytes(info.duration, b.dataset.mq);
      sz.textContent = bytes > 0 ? '~' + fmtBytes(bytes) : '';
    }
  });
  updateEstimate();
  if (!$('filename').value || $('filename').value === state.autoFilename) {
    state.autoFilename = extractFilename(info.title);
    $('filename').value = state.autoFilename;
  }
  $('preview').classList.remove('hidden');
  return info;
}

// Campo único inteligente: a dica diz o que vai acontecer ANTES do clique.
function updateUrlHint() {
  const hint = $('urlHint');
  if (!hint) return;
  const n = parseBatchLinks($('url').value).links.length;
  hint.textContent = n > 1
    ? `${n} links. Vão pra fila, um por vez.`
    : n === 1
      ? 'Um link. Toca em Analisar, ou joga na fila.'
      : 'Um link: Analisar. Vários: vão pra fila sozinhos.';
}
$('url').addEventListener('input', updateUrlHint);

let analyzeBusy = false;
$('btnAnalyze').onclick = async () => {
  if (analyzeBusy) return;
  const url = $('url').value.trim();
  if (!url) return toast('Cola um link primeiro');
  const parsedMany = parseBatchLinks(url);
  if (parsedMany.links.length > 1) {
    const stats = addLinksToQueue(parsedMany);
    reportQueueStats(stats, parsedMany, parsedMany.links.length);
    if (stats.added > 0) $('url').value = '';
    invalidatePreview();
    updateUrlHint();
    return;
  }
  // análise manual tem prioridade: a busca de nome em 2º plano para e a
  // que já estiver voando termina antes (main aceita uma análise por vez)
  analyzeBusy = true;
  manualAnalyzeActive = true;
  $('btnAnalyze').disabled = true;
  $('btnAnalyze').textContent = '⏳ Analisando…';
  try {
    await settleTitleFetch();
    $('analyzeError').classList.add('hidden');
    $('preview').classList.add('hidden');
    await analyzeCurrent(url);
    toast('Vídeo encontrado ✓');
  } catch (e) {
    if (isLicenseError(e)) showLicenseGateFromError(e);
    $('analyzeError').textContent = (e && e.message) || 'Não consegui ler esse vídeo.';
    $('analyzeError').classList.remove('hidden');
  } finally {
    analyzeBusy = false;
    $('btnAnalyze').disabled = false;
    $('btnAnalyze').textContent = 'Analisar';
    manualAnalyzeActive = false;
    scheduleTitleFetch();
  }
};
$('url').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('btnAnalyze').click(); });

// ---------- DOWNLOAD ----------
if (window.zypa && window.zypa.onDownloadProgress) {
  window.zypa.onDownloadProgress((p) => {
    if (!p) return;
    const pct = Math.max(0, Math.min(100, Number(p.pct) || 0));
    $('progressBox').classList.remove('hidden');
    const bar = $('barDl').parentElement;
    setBarIndeterminate(bar, false);
    setBarFill($('barDl'), pct);
    bar.setAttribute('aria-valuenow', String(Math.floor(pct)));
    bar.classList.toggle('converting', p.status === 'convertendo');
    $('pctLabel').textContent = Math.floor(pct) + '%';
    $('speedLabel').textContent = `${p.speed || '—'} · ${p.eta || 'calculando…'}`;
    setStatusChip(p.status || 'baixando');
    if (currentItem && currentItem.status === 'working') {
      currentItem.pct = pct;
      currentItem.speed = p.speed || '—';
      currentItem.eta = p.eta || '—';
      currentItem.converting = p.status === 'convertendo';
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
let cancelCurrent = false;
let currentItem = null;
let queueSeq = 0;
let manualAnalyzeActive = false; // análise manual pausa a busca de nome
const QUEUE_MAX = (window.ZypaBatch && window.ZypaBatch.MAX_LINKS) || 1000;
const QUEUE_STORE_KEY = 'zypa-queue-v1';
const rowNodes = new Map(); // uid -> <li> (render incremental, onda-06)
let batchUiFrozen = false; // campos lote/nome congelados durante o lote
let batchFolderNameCleared = false; // usuário limpou: não repõe sozinho
$('batchFolderName').addEventListener('input', () => {
  batchFolderNameCleared = !$('batchFolderName').value;
});
// Entrada animada só p/ item recém-adicionado, no máximo 8 por colagem com
// atrasos não-uniformes (choreograph): os demais nascem parados — fila de
// 1000 nunca anima 1000 nós nem faz o item 20 esperar 20x o atraso.
const ENTER_DELAYS_MS = [0, 40, 75, 105, 130, 150, 165, 175];
const enterUids = new Map(); // uid -> atraso ms

function batchApi() { return window.ZypaBatch || {}; }

// fila persiste (F-09): fechar/reabrir não perde o lote; working volta queued
let persistQueueTimer = null;
function persistQueueNow() {
  clearTimeout(persistQueueTimer);
  persistQueueTimer = null;
  try {
    const data = queue.slice(0, QUEUE_MAX).map((q) => ({
      key: q.key, url: q.url, id: q.id, title: q.title,
      status: q.status === 'working' ? 'queued' : q.status,
      file: q.file || null,
      error: q.status === 'error' ? String(q.error || '').slice(0, 4000) : '',
      errorCode: q.errorCode || ''
    }));
    localStorage.setItem(QUEUE_STORE_KEY, JSON.stringify(data));
  } catch {}
  notifyQueueState();
}
function persistQueueSoon() {
  clearTimeout(persistQueueTimer);
  persistQueueTimer = setTimeout(persistQueueNow, 200);
}
// Fechar/recarregar não perde os últimos 200ms de fila.
window.addEventListener('beforeunload', () => { if (persistQueueTimer) persistQueueNow(); });
function notifyQueueState() {
  if (window.zypa && window.zypa.setQueueState) {
    window.zypa.setQueueState({
      running: queueRunning,
      pending: queue.filter((q) => q.status === 'queued' || q.status === 'working').length
    }).catch(() => {});
  }
}
function restoreQueue() {
  try {
    const raw = localStorage.getItem(QUEUE_STORE_KEY);
    if (!raw) return;
    const data = JSON.parse(raw);
    if (!Array.isArray(data)) return;
    for (const q of data.slice(0, QUEUE_MAX)) {
      if (!q || typeof q.url !== 'string' || !q.url) continue;
      queue.push({
        uid: ++queueSeq,
        key: String(q.key || q.url),
        url: q.url,
        id: String(q.id || ''),
        title: batchApi().cleanTitleText ? batchApi().cleanTitleText(q.title) : String(q.title || ''),
        titleState: q.title ? 'done' : 'pending',
        info: null, infoAt: 0, infoUrl: '',
        status: ['queued', 'done', 'error', 'canceled'].includes(q.status) ? q.status : 'queued',
        pct: q.status === 'done' ? 100 : 0, speed: '—', eta: 'calculando…',
        file: q.file || null,
        error: String(q.error || ''),
        errorCode: String(q.errorCode || ''),
        attempts: 0
      });
    }
    if (queue.length) {
      renderQueue();
      const pending = queue.filter((q) => q.status === 'queued').length;
      if (pending) toast(`Fila de volta: ${pending} esperando`);
    }
  } catch {}
}

function parseBatchLinks(text) {
  if (window.ZypaBatch && window.ZypaBatch.parseBatchLinks) {
    return window.ZypaBatch.parseBatchLinks(text);
  }
  return { links: [], invalid: 0, duplicates: 0 };
}

function firstLine(s) {
  return String(s || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean)[0] || '';
}

function addLinksToQueue(parsed, preset) {
  // preset (título/análise do link analisado) só vale p/ UM link: vários
  // links de uma vez buscam o próprio nome, nunca herdam o do vizinho
  const single = parsed.links.length === 1;
  const presetTitle = single ? (typeof preset === 'string' ? preset : (preset && preset.title) || '') : '';
  const presetInfo = single && preset && typeof preset === 'object' ? preset.info : null;
  const stats = {
    added: 0, alreadyInQueue: 0, invalid: parsed.invalid || 0,
    duplicates: parsed.duplicates || 0, truncated: parsed.truncated || 0,
    playlists: parsed.playlists || 0, capped: 0
  };
  let enterCount = 0;
  for (const link of parsed.links) {
    // teto TOTAL da fila (core-06), não só por colagem
    if (queue.length >= QUEUE_MAX) { stats.capped++; continue; }
    const clash = queue.some((q) => q.key === link.key && (q.status === 'queued' || q.status === 'working'));
    if (clash) { stats.alreadyInQueue++; continue; }
    const uid = ++queueSeq;
    if (enterCount < ENTER_DELAYS_MS.length) enterUids.set(uid, ENTER_DELAYS_MS[enterCount++]);
    queue.push({
      uid,
      key: link.key,
      url: link.url,
      id: link.id || '',
      title: batchApi().cleanTitleText ? batchApi().cleanTitleText(presetTitle) : (presetTitle || ''),
      titleState: presetTitle ? 'done' : 'pending',
      info: presetInfo || null,
      infoAt: presetInfo ? Date.now() : 0,
      infoUrl: presetInfo ? link.url : '',
      status: 'queued',
      pct: 0, speed: '—', eta: 'calculando…',
      file: null, error: '', errorCode: '', attempts: 0
    });
    stats.added++;
  }
  renderQueue();
  persistQueueNow(); // item novo não espera o debounce
  scheduleTitleFetch(); // nome em 2º plano, sequencial e espaçado
  return stats;
}

function reportQueueStats(stats, parsed, detectedMany) {
  const parts = [];
  if (detectedMany > 1) parts.push(`Detectei ${detectedMany} links — montei a fila`);
  if (stats.added) parts.push(`${stats.added} adicionado(s) à fila`);
  if (stats.alreadyInQueue || stats.duplicates) parts.push(`${stats.alreadyInQueue + stats.duplicates} duplicado(s) ignorado(s)`);
  const invalid = stats.invalid + (parsed ? parsed.invalid - (stats.invalid || 0) : 0);
  if (invalid > 0) parts.push(`${invalid} link(s) inválido(s) ignorado(s)`);
  if (stats.truncated) parts.push('limite de 1000 links por vez atingido');
  if (stats.capped) parts.push(`fila cheia (máx. ${QUEUE_MAX}) — ${stats.capped} não entraram`);
  if (stats.playlists) parts.push(`${stats.playlists} link(s) de playlist/canal ignorado(s) — cole links de vídeos`);
  toast(parts.length ? parts.join(' · ') : 'Nenhum link do YouTube aí');
  if (stats.added) {
    $('queuePanel').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }
}

// ---------- BUSCA DE NOME EM 2º PLANO (frente H) ----------
// Ao entrar na fila, o item ganha título + nome de arquivo previsto sem
// baixar nada: UMA análise por vez, pausa entre buscas, cooldown após
// erro transitório e parada imediata quando o lote/download manual
// começa. A análise fica guardada no item e é REAPROVEITADA no download
// (shouldReuseAnalysis) — é isso que corta metade das requisições por
// item e reduz o 403/429/antibot transitório no meio do lote.
let titleFetchPromise = null;
let titleFetchCooldownUntil = 0;
function titleFetchBusy() {
  return queueRunning || state.downloading || manualAnalyzeActive || !state.depsReady;
}
function sleepUnlessBusy(ms) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const tick = () => {
      if (titleFetchBusy() || Date.now() - t0 >= ms) return resolve();
      setTimeout(tick, Math.min(200, ms));
    };
    tick();
  });
}
let titleFetchRetryTimer = null;
function scheduleTitleFetch() {
  if (titleFetchPromise) return titleFetchPromise;
  // Chamado enquanto ocupado (analisando/baixando/preparando): NÃO morre
  // em silêncio deixando "Buscando nome…" eterno — reagenda até liberar.
  if (titleFetchBusy()) {
    if (!titleFetchRetryTimer) {
      titleFetchRetryTimer = setTimeout(() => {
        titleFetchRetryTimer = null;
        scheduleTitleFetch();
      }, 1500);
    }
    return null;
  }
  const api = batchApi();
  if (!api.nextTitleFetchItem || !window.zypa || !window.zypa.analyzeUrl) return null;
  titleFetchPromise = (async () => {
    try {
      for (;;) {
        if (titleFetchBusy()) break;
        const wait = titleFetchCooldownUntil - Date.now();
        if (wait > 0) { await sleepUnlessBusy(wait); continue; }
        const item = api.nextTitleFetchItem(queue, titleFetchBusy());
        if (!item) break;
        item.titleState = 'loading';
        renderQueue();
        try {
          const info = await window.zypa.analyzeUrl(item.url);
          // limpar/remover no meio: resultado de item fora da fila é descartado
          if (queue.includes(item) && !item._removing) {
            item.title = api.cleanTitleText ? api.cleanTitleText(info.title) : String(info.title || '');
            info.title = item.title;
            item.info = info;
            item.infoAt = Date.now();
            item.infoUrl = item.url;
            item.titleState = item.title ? 'done' : 'failed';
            renderQueue();
            persistQueueSoon(); // título persiste na fila salva
          }
        } catch (e) {
          const code = (e && e.code) || '';
          if (queue.includes(item) && !item._removing) {
            // BUSY/cancelado não é falha do item: volta p/ pendente e para
            item.titleState = (code === 'BUSY' || code === 'CANCELED' || code.startsWith('LICENSE_')) ? 'pending' : 'failed';
            renderQueue();
            persistQueueSoon();
          }
          if (code === 'BUSY' || code === 'CANCELED' || code.startsWith('LICENSE_')) break;
          const cls = api.classifyQueueError ? api.classifyQueueError(code) : { class: '' };
          // Transitório: volta p/ pendente e tenta de novo (máx. 2 retries)
          // em vez de ficar "Nome não carregado" para sempre na sessão.
          if (cls.transient && queue.includes(item) && !item._removing) {
            item.titleAttempts = (item.titleAttempts || 0) + 1;
            if (item.titleAttempts <= 2) {
              item.titleState = 'pending';
              renderQueue();
            }
          }
          const cooldown = api.titleFetchCooldownMs ? api.titleFetchCooldownMs(cls.class) : 0;
          if (cooldown) titleFetchCooldownUntil = Date.now() + cooldown;
        }
        await sleepUnlessBusy(api.TITLE_FETCH_PAUSE_MS || 1200);
      }
    } catch {
      // item preso em 'loading' volta p/ pendente (nunca "Buscando nome…" eterno)
      queue.forEach((q) => { if (q.titleState === 'loading') q.titleState = 'pending'; });
    } finally {
      titleFetchPromise = null;
    }
  })();
  return titleFetchPromise;
}
/** Espera a busca voando terminar (nunca cancela: cancelar envenenaria a próxima operação no main). */
async function settleTitleFetch() {
  if (titleFetchPromise) { try { await titleFetchPromise; } catch {} }
}

function queueStatusLabel(item) {
  if (item.status === 'working' && item.phase) return item.phase;
  if (item.status === 'working') return `Baixando ${Math.floor(item.pct || 0)}%`;
  if (item.status === 'done') return 'Concluído ✓';
  if (item.status === 'error') return 'Erro';
  if (item.status === 'canceled') return 'Cancelado';
  return 'Na fila';
}

function queueSubText(item) {
  if (item.status === 'working' && item.phase) return item.phaseDetail || item.url;
  if (item.status === 'working') return `${Math.floor(item.pct || 0)}% · ${item.speed || '—'} · ${item.eta || 'calculando…'}`;
  if (item.status === 'done' && item.file) return String(item.file).split(/[\\/]/).pop();
  if (item.status === 'error') return firstLine(item.error);
  if (item.title && batchApi().predictedFilename) {
    const dur = item.info && item.info.duration ? ` · ${fmtDur(item.info.duration)}` : '';
    return `Arquivo: ${batchApi().predictedFilename(item.title, state.mode)}${dur}`;
  }
  return item.url;
}

function updateDownloadButtonLabel() {
  if (queueRunning || state.downloading) return;
  const n = queue.filter((q) => q.status === 'queued').length;
  $('btnDownload').textContent = n ? `⬇ Baixar ${n} vídeo${n > 1 ? 's' : ''}` : '⬇ Baixar agora';
}

function buildQueueRow(item, idx) {
  const li = document.createElement('li');
  li.dataset.uid = String(item.uid);
  const num = document.createElement('span');
  num.className = 'queue-num';
  li.appendChild(num);
  // capas só nas primeiras linhas: 1000 itens não disparam 1000 imagens
  if (item.id && idx < 60) {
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
  const sub = document.createElement('span');
  sub.className = 'queue-sub';
  const bar = document.createElement('div');
  bar.className = 'bar queue-bar hidden';
  bar.setAttribute('role', 'progressbar');
  bar.setAttribute('aria-valuemin', '0');
  bar.setAttribute('aria-valuemax', '100');
  const fill = document.createElement('i');
  bar.appendChild(fill);
  const details = document.createElement('pre');
  details.className = 'queue-error-details hidden';
  main.append(title, sub, bar, details);
  li.appendChild(main);
  const chip = document.createElement('span');
  chip.className = 'qchip';
  li.appendChild(chip);
  const tools = document.createElement('span');
  tools.className = 'queue-tools';
  li.appendChild(tools);
  li._refs = { num, title, sub, bar, fill, details, chip, tools };
  li.addEventListener('animationend', (e) => {
    if (e.animationName === 'queue-enter') { li._enter = false; li.classList.remove('queue-enter'); }
  });
  return li;
}

function fillQueueTools(item, tools) {
  tools.textContent = '';
  const mk = (label, title, onclick, disabled) => {
    const b = document.createElement('button');
    b.className = 'mini'; b.type = 'button'; b.textContent = label;
    if (title) b.title = title;
    if (disabled) b.disabled = true;
    b.onclick = onclick;
    tools.appendChild(b);
    return b;
  };
  if (item.status === 'done' && item.file) {
    mk('Mostrar', 'Mostrar na pasta', async () => {
      try {
        const ok = await window.zypa.showInFolder(item.file);
        if (ok === false) toast('Não achei o arquivo nessa pasta.');
      } catch { toast('Não achei o arquivo.'); }
    });
  }
  if (item.status === 'error') {
    // F-05: detalhes copiáveis + atualizar yt-dlp a partir do item falho
    mk(item.showDetails ? 'Ocultar' : 'Detalhes', 'Ver o erro completo', () => {
      item.showDetails = !item.showDetails;
      renderQueue();
    });
    mk('Copiar', 'Copiar detalhes do erro', async () => {
      try {
        await window.zypa.writeClipboard(String(item.error || '').slice(0, 60000));
        toast('Copiado ✓');
      } catch { toast('Não deu pra copiar'); }
    });
    const cls = batchApi().classifyQueueError
      ? batchApi().classifyQueueError(item.errorCode) : { suggestUpdate: false };
    if (cls.suggestUpdate && window.zypa.updateYtdlp) {
      mk('Atualizar yt-dlp', queueRunning ? 'Aguarde o lote pausar/terminar' : 'Atualizar o yt-dlp e tentar de novo',
        async (ev) => {
          const b = ev.currentTarget;
          b.disabled = true; b.textContent = 'Atualizando…';
          manualAnalyzeActive = true;
          await settleTitleFetch();
          try {
            await window.zypa.updateYtdlp();
            toast('yt-dlp atualizado ✓ Tenta de novo neste item.');
          } catch (ue) {
            toast('Não deu pra atualizar: ' + ((ue && ue.message) || ue));
          }
          manualAnalyzeActive = false;
          renderQueue();
          scheduleTitleFetch();
        }, queueRunning);
    }
  }
  if (item.status === 'error' || item.status === 'canceled') {
    mk('↻ Tentar', 'Tentar este item de novo', () => {
      if (queueRunning || state.downloading) return;
      item.status = 'queued'; item.error = ''; item.errorCode = '';
      if (!item.title) item.titleState = 'pending';
      item.pct = 0; item.attempts = 0; item.showDetails = false;
      renderQueue(); persistQueueSoon();
      runBatch();
    }, queueRunning || state.downloading);
  }
  if (item.status !== 'working') {
    mk('✕', 'Remover da fila', () => {
      if (item._removing) return;
      item._removing = true; // lote não pega item saindo (ver runBatch)
      renderQueue();
      // saída de 180ms (CSS) e só então sai do dado; reduced-motion = já.
      // Limpar a fila no meio cancela o nó e o splice vira no-op seguro.
      setTimeout(() => {
        const i = queue.indexOf(item);
        if (i >= 0) queue.splice(i, 1);
        renderQueue(); persistQueueSoon();
      }, reducedMotion() ? 0 : 180);
    });
  }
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
  $('queueTitle').textContent = `Fila (${queue.length})`;

  const btnAll = $('btnBatchDownload');
  btnAll.classList.toggle('hidden', queueRunning || state.downloading || counts.queued === 0);
  btnAll.textContent = counts.queued > 1 ? `Baixar todos (${counts.queued})` : 'Baixar vídeo';
  $('btnBatchCancelAll').classList.toggle('hidden', !queueRunning);
  $('btnQueueClear').disabled = queueRunning;
  // Vários arquivos: escolhe o NOME DA PASTA (não nome de arquivo).
  // Durante o lote os campos ficam congelados: o campo de nome não
  // reaparece no meio quando a contagem cai para 1.
  const isBatch = queueRunning ? batchUiFrozen : counts.queued + counts.working >= 2;
  $('batchFolderField').classList.toggle('hidden', !isBatch);
  $('filenameField').classList.toggle('hidden', isBatch);
  if (isBatch && !$('batchFolderName').value && !batchFolderNameCleared) {
    $('batchFolderName').value = 'ZYPA lote'; // curto, criado pelo app; editável/limpável
  }

  // render incremental (onda-06): reutiliza nós por uid, só atualiza texto
  const list = $('queueList');
  const alive = new Set();
  queue.forEach((item, idx) => {
    alive.add(item.uid);
    let li = rowNodes.get(item.uid);
    if (!li) {
      li = buildQueueRow(item, idx);
      rowNodes.set(item.uid, li);
      if (enterUids.has(item.uid)) {
        li._enter = true;
        li.style.setProperty('--enter-delay', enterUids.get(item.uid) + 'ms');
        enterUids.delete(item.uid);
      }
    }
    const r = li._refs;
    li.className = 'queue-item is-' + item.status
      + (item.status === 'working' ? ' working' : '')
      + (li._enter ? ' queue-enter' : '')
      + (item._removing ? ' queue-exit' : '');
    r.num.textContent = String(idx + 1);
    r.title.textContent = batchApi().queueHeading
      ? batchApi().queueHeading(item)
      : (item.title || (item.id ? `Vídeo ${item.id}` : item.url));
    r.title.title = item.title ? `${item.title}\n${item.url}` : item.url;
    r.sub.textContent = queueSubText(item);
    r.sub.title = r.sub.textContent;
    const working = item.status === 'working';
    r.bar.classList.toggle('hidden', !working);
    if (working) {
      // analisando/retry não tem %: brilho indeterminado, sem aria-valuenow
      setBarIndeterminate(r.bar, !!item.phase);
      r.bar.classList.toggle('converting', !!item.converting && !item.phase);
      setBarFill(r.fill, item.pct || 0);
      if (!item.phase) {
        r.bar.setAttribute('aria-valuenow', String(Math.floor(Math.min(100, item.pct || 0))));
      }
      r.bar.setAttribute('aria-label', `Progresso de ${r.title.textContent}`);
    }
    const showDet = item.status === 'error' && item.showDetails;
    r.details.classList.toggle('hidden', !showDet);
    if (showDet) r.details.textContent = String(item.error || '');
    const chipKind = working
      ? (/^(Analisando|Preparando)/.test(item.phase || '') ? 'analyzing'
        : /^Tentando/.test(item.phase || '') ? 'retrying' : 'working')
      : item.status;
    r.chip.className = 'qchip ' + chipKind;
    r.chip.textContent = queueStatusLabel(item);
    if (li._chipKind !== undefined && li._chipKind !== chipKind) {
      r.chip.classList.remove('chip-pop');
      void r.chip.offsetWidth;
      r.chip.classList.add('chip-pop');
    }
    li._chipKind = chipKind;
    const toolSig = [item.status, item.showDetails ? 1 : 0, queueRunning ? 1 : 0, state.downloading ? 1 : 0, item.errorCode || ''].join('|');
    if (li._toolSig !== toolSig) {
      li._toolSig = toolSig;
      fillQueueTools(item, r.tools);
    }
    if (list.children[idx] !== li) list.insertBefore(li, list.children[idx] || null);
  });
  for (const [uid, li] of rowNodes) {
    if (!alive.has(uid)) { li.remove(); rowNodes.delete(uid); }
  }
  updateDownloadButtonLabel();
}

function updateQueueRowProgress(item) {
  const row = $('queueList').querySelector(`[data-uid="${item.uid}"]`);
  if (!row) return;
  const fill = row.querySelector('.queue-bar i');
  if (fill) setBarFill(fill, item.pct || 0);
  const bar = row.querySelector('.queue-bar');
  if (bar) {
    setBarIndeterminate(bar, false);
    bar.classList.toggle('converting', !!item.converting);
    bar.setAttribute('aria-valuenow', String(Math.floor(Math.min(100, item.pct || 0))));
  }
  const chip = row.querySelector('.qchip');
  if (chip) chip.textContent = queueStatusLabel(item);
  const sub = row.querySelector('.queue-sub');
  if (sub) sub.textContent = queueSubText(item);
}

// painel de colar vários links
function setBatchPanel(open) {
  $('batchPanel').classList.toggle('hidden', !open);
  const btn = $('btnBatchToggle');
  btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  const strong = btn.querySelector('strong');
  if (strong) strong.textContent = open ? 'Fechar vários links' : 'Vários links';
  if (open) $('batchText').focus();
}
$('btnBatchToggle').onclick = () => setBatchPanel($('batchPanel').classList.contains('hidden'));
$('btnBatchCancel').onclick = () => setBatchPanel(false);
let batchParseTimer = null;
$('batchText').addEventListener('input', () => {
  clearTimeout(batchParseTimer);
  batchParseTimer = setTimeout(() => {
  const p = parseBatchLinks($('batchText').value);
  const bits = [];
  if (p.links.length) bits.push(`${p.links.length} link(s) válido(s)`);
  if (p.invalid) bits.push(`${p.invalid} inválido(s)`);
  if (p.duplicates) bits.push(`${p.duplicates} duplicado(s)`);
  if (p.playlists) bits.push(`${p.playlists} playlist/canal (não entra)`);
  $('batchCount').textContent = bits.join(' · ');
  $('btnBatchAdd').disabled = p.links.length === 0;
  }, 250);
});
$('btnBatchAdd').onclick = () => {
  const parsed = parseBatchLinks($('batchText').value);
  const stats = addLinksToQueue(parsed);
  reportQueueStats(stats, null);
  if (stats.added > 0) {
    $('batchText').value = '';
    $('batchCount').textContent = '';
    $('btnBatchAdd').disabled = true;
    setBatchPanel(false);
  } // added=0: mantem a lista colada e o painel aberto p/ corrigir
};
$('btnAddCurrent').onclick = () => {
  const raw = $('url').value.trim();
  if (!raw) return toast('Cola um link primeiro');
  const parsed = parseBatchLinks(raw);
  if (!parsed.links.length) return toast('Cola um link do YouTube');
  // já analisado: título E análise vão junto (download não reanalisa)
  const preset = (state.info && state.infoUrl === raw)
    ? { title: state.info.title, info: state.info } : '';
  const stats = addLinksToQueue(parsed, preset);
  reportQueueStats(stats, null, parsed.links.length > 1 ? parsed.links.length : 0);
  if (stats.added > 0) $('url').value = '';
  invalidatePreview();
  updateUrlHint();
  $('url').focus();
};
$('url').addEventListener('paste', (e) => {
  const text = e.clipboardData && e.clipboardData.getData ? e.clipboardData.getData('text') : '';
  if (text.length > 2 * 1024 * 1024) toast('Texto enorme e cortado. Confere se entrou tudo.');
  const parsed = parseBatchLinks(text);
  if (parsed.links.length > 1) {
    e.preventDefault();
    const stats = addLinksToQueue(parsed);
    reportQueueStats(stats, null, parsed.links.length);
    if (stats.added > 0) $('url').value = '';
    invalidatePreview();
    updateUrlHint();
  }
});
$('btnQueueClear').onclick = () => {
  if (queueRunning) return;
  queue.length = 0; // busca de nome voando descarta o resultado ao voltar
  enterUids.clear();
  renderQueue();
  persistQueueNow();
  toast('Fila limpa');
};
$('btnBatchDownload').onclick = () => { runBatch(); };
function mainProcessLikelyActive() {
  // durante backoff do retry não há processo no main: mandar cancelar
  // criaria um cancelamento pendente que atingiria o próximo item
  return !(currentItem && /^Tentando de novo/.test(currentItem.phase || ''));
}
$('btnBatchCancelAll').onclick = async () => {
  cancelAll = true;
  cancelCurrent = true;
  if (!mainProcessLikelyActive()) return toast('Cancelando a fila…');
  try {
    const ok = await window.zypa.cancelDownload();
    toast(ok ? 'Cancelando a fila…' : 'Nada baixando agora');
  } catch { toast('Não deu pra cancelar'); }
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

function performDownload(url, filename, opts, extra) {
  return window.zypa.startDownload({
    url,
    mode: opts.mode,
    quality: opts.mode === 'mp3' ? 'best' : opts.quality,
    audioQuality: opts.audioQuality,
    filename,
    expectedFolder: (extra && extra.expectedFolder) || '',
    estimatedBytes: (extra && extra.estimatedBytes) || 0
  });
}

/** Espera cancelável (retry/pausa entre itens respondem ao cancelar). */
function sleepCancelable(ms) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const tick = () => {
      if (cancelAll || cancelCurrent || Date.now() - t0 >= ms) return resolve();
      setTimeout(tick, Math.min(200, ms));
    };
    tick();
  });
}

let batchStarting = false;
async function runBatch() {
  if (queueRunning || batchStarting || state.downloading) return;
  batchStarting = true;
  try { await runBatchInner(); }
  finally { batchStarting = false; }
}
async function runBatchInner() {
  if (!state.depsReady) {
    showError('Espera a preparação terminar.');
    $('dlError').classList.remove('hidden');
    return;
  }
  const targets = queue.filter((q) => q.status === 'queued');
  if (!targets.length) return;
  if (!(await ensureOutputFolder())) return;
  // Vários arquivos: cria a pasta do lote e TODOS caem nela.
  let batchFolder = '';
  if (targets.length > 1 && window.zypa.createBatchFolder) {
    try {
      const created = await window.zypa.createBatchFolder($('batchFolderName').value);
      if (created && typeof created.folder === 'string' && created.folder) {
        batchFolder = created.folder;
        toast(created.renamed
          ? `Já existia pasta com esse nome — criei "${created.name}" para este lote, sem misturar`
          : `Pasta do lote criada: ${created.name}`);
      }
    } catch (e) {
      showError((e && e.message) || 'Não deu pra criar a pasta do lote.');
      $('dlError').classList.remove('hidden');
      return;
    }
  }

  queueRunning = true;
  batchUiFrozen = targets.length > 1;
  cancelAll = false;
  cancelCurrent = false;
  const opts = snapshotOpts();               // formato/qualidade congelados
  const folderSnapshot = batchFolder || $('folder').value;  // pasta congelada (F-09/lote)
  const api = batchApi();
  const maxRetries = api.MAX_AUTO_RETRIES != null ? api.MAX_AUTO_RETRIES : 2;
  const usedNames = new Set();
  queue.filter((q) => q.status === 'done' && q.file).forEach((q) => {
    const base = String(q.file).split(/[\\/]/).pop().replace(/\.[^.]+$/, '').toLowerCase();
    if (base) usedNames.add(base);
  });
  $('dlError').classList.add('hidden');
  $('dlSuccess').classList.add('hidden');
  $('progressBox').classList.remove('hidden');
  setBarFill($('barDl'), 0, true);
  $('barDl').parentElement.classList.remove('converting');
  setBarIndeterminate($('barDl').parentElement, true);
  $('pctLabel').textContent = '—';
  $('speedLabel').textContent = '— · calculando…';
  setStatusChip('analisando');
  setDownloadingUi(true);
  notifyQueueState();
  // lote tem prioridade: busca de nome para; a que voava termina e o
  // resultado é reaproveitado no item dela (sem cancelar no main)
  await settleTitleFetch();
  if (cancelCurrent && !cancelAll) cancelAll = true; // cancelou na espera

  let doneCount = 0, errCount = 0, cancelCount = 0, retriedCount = 0;
  let circuit = { cls: '', count: 0, tripped: false };
  let pausedByCircuit = false;
  let firstItem = true;
  let prevOutcome = null; // pausa maior após retry/erro transitório
  try {
    for (const item of targets) {
      if (cancelAll) break;
      if (!queue.includes(item) || item.status !== 'queued' || item._removing) continue;
      if (!firstItem) {
        cancelCurrent = false;
        await sleepCancelable(api.itemPauseMs ? api.itemPauseMs(prevOutcome) : (api.ITEM_PAUSE_MS || 1500));
        // "Cancelar atual" na pausa vale p/ o próximo item: pula ele.
        if (cancelCurrent && !cancelAll) {
          item.status = 'canceled'; item.phase = ''; cancelCount++;
          cancelCurrent = false;
          renderQueue(); persistQueueSoon();
          continue;
        }
      }
      firstItem = false;
      if (cancelAll) break;
      currentItem = item;
      cancelCurrent = false;
      item.status = 'working';
      item.pct = 0; item.speed = '—'; item.eta = 'calculando…'; item.error = ''; item.errorCode = '';
      item.phase = ''; item.phaseDetail = '';
      renderQueue();

      let itemRetried = false;
      prevOutcome = null;
      try {
        // Retry automático só p/ transitório (403/429/antibot/rede), com
        // backoff+jitter — mesma política pura testada em batch-links.
        const runAttempt = api.withTransientRetry
          ? (task) => api.withTransientRetry(task, {
              sleep: sleepCancelable,
              shouldStop: () => cancelAll || cancelCurrent,
              onRetry: ({ attempt, delayMs, error }) => {
                itemRetried = true;
                retriedCount++;
                item.phase = `Tentando de novo (${attempt}/${maxRetries})…`;
                item.phaseDetail = `${firstLine((error && error.message) || error)} · aguardando ${Math.round(delayMs / 1000)}s`;
                item.converting = false;
                $('barDl').parentElement.classList.remove('converting');
                setBarIndeterminate($('barDl').parentElement, true);
                $('pctLabel').textContent = '—';
                setStatusChip('tentando de novo', 'retrying');
                renderQueue();
              }
            })
          : (task) => task(1);
        await runAttempt(async (attempt) => {
          item.attempts = attempt;
          // REUSO (frente H): análise da busca de nome vale por 30min —
          // baixar NÃO analisa de novo nem no retry. Sem reuso, analisa:
          // título + gate live/playlist; erro permanente não tenta baixar.
          const reuse = !!(api.shouldReuseAnalysis && api.shouldReuseAnalysis(item));
          item.phase = reuse ? 'Preparando…' : 'Analisando…';
          item.phaseDetail = item.title || item.url;
          item.converting = false;
          setBarFill($('barDl'), 0, true);
          $('barDl').parentElement.classList.remove('converting');
          setBarIndeterminate($('barDl').parentElement, true);
          $('pctLabel').textContent = '—';
          $('speedLabel').textContent = '— · calculando…';
          setStatusChip('analisando');
          renderQueue();
          let info;
          if (reuse) {
            info = item.info;
          } else {
            info = await window.zypa.analyzeUrl(item.url);
            if (cancelAll || cancelCurrent) throw { code: 'CANCELED', message: 'Cancelado.' };
            item.info = info;
            item.infoAt = Date.now();
            item.infoUrl = item.url;
          }
          item.title = api.cleanTitleText ? api.cleanTitleText(info.title) : info.title;
          info.title = item.title;
          item.titleState = item.title ? 'done' : item.titleState;
          let filename = extractFilename(info.title);
          // Um item só: o nome personalizado do campo vale (era ignorado).
          if (targets.length === 1) {
            const custom = $('filename').value.trim();
            if (custom && custom !== state.autoFilename) filename = custom;
          }
          if (usedNames.has(filename.toLowerCase())) {
            filename = filename + '-' + (item.id || item.uid);
          }
          item.phase = '';
          item.phaseDetail = '';
          renderQueue();
          const estimatedBytes = opts.mode === 'mp3'
            ? mp3Bytes(info.duration, opts.audioQuality)
            : ((info.sizes || {})[opts.quality] || 0);
          const r = await performDownload(item.url, filename, opts, {
            expectedFolder: folderSnapshot,
            estimatedBytes
          });
          usedNames.add(filename.toLowerCase());
          if (r.warning) toast(r.warning);
          item.status = 'done';
          item.file = r.file;
          item.pct = 100;
          item.phase = '';
          if (r.renamed) {
            toast(`"${filename}" já existia na pasta — salvei como ${r.savedAs}`);
          }
        });
        doneCount++;
        prevOutcome = { retried: itemRetried };
        circuit = api.circuitStep ? api.circuitStep(circuit, { ok: true }) : circuit;
      } catch (e) {
        const code = (e && e.code) || '';
        const msg = String((e && e.message) || e || '');
        if (code === 'CANCELED' || cancelAll || cancelCurrent || /cancelad/i.test(msg)) {
          item.status = 'canceled';
          item.phase = '';
          cancelCount++;
        } else if (code.startsWith('LICENSE_')) {
          item.status = 'queued'; // licença caiu: lote pausa, nada se perde
          item.phase = '';
          pausedByCircuit = true;
          showError(msg);
          $('dlError').classList.remove('hidden');
          showLicenseGateFromError(e);
        } else if (code === 'FOLDER_CHANGED') {
          item.status = 'queued'; // volta p/ fila; lote pausa com aviso
          item.phase = '';
          pausedByCircuit = true;
          showError(msg);
          $('dlError').classList.remove('hidden');
          toast('Lote pausado: a pasta mudou no meio.');
        } else {
          const cls = api.classifyQueueError
            ? api.classifyQueueError(code)
            : { class: '', transient: false, systemic: false, permanent: false };
          item.status = 'error';
          item.error = (msg || 'Falha no download.') +
            (e && e.details ? '\n\nDetalhes:\n' + e.details : '');
          item.errorCode = code;
          item.phase = '';
          errCount++;
          prevOutcome = { transientError: cls.transient, retried: itemRetried };
          // circuit breaker: erro sistêmico repetido pausa o lote
          if (api.circuitStep) {
            circuit = api.circuitStep(circuit, { class: cls.class, systemic: cls.systemic });
            if (circuit.tripped) {
              pausedByCircuit = true;
              const rest = queue.filter((q) => q.status === 'queued').length;
              showError(
                `Lote pausado: ${circuit.count} erros seguidos (${cls.class}). ` +
                `Parece limite do YouTube, rede ou disco — não os vídeos. ` +
                `${rest} ficaram na fila. Espera uns minutos e toca em "Baixar todos".`);
              $('dlError').classList.remove('hidden');
              toast('Lote pausado. A fila ficou guardada.');
            }
          }
        }
      }
      currentItem = null;
      renderQueue();
      persistQueueNow(); // desfecho do item gravado já
      if (pausedByCircuit || cancelAll) break;
    }
  } finally {
    queueRunning = false;
    batchUiFrozen = false;
    cancelAll = false;
    cancelCurrent = false;
    currentItem = null;
    $('barDl').parentElement.classList.remove('converting');
    setBarIndeterminate($('barDl').parentElement, false);
    if (doneCount > 0 && errCount === 0 && !pausedByCircuit) {
      setBarFill($('barDl'), 100);
      $('pctLabel').textContent = '100%';
      setStatusChip('concluído');
    } else if (errCount > 0 || pausedByCircuit) {
      setStatusChip('erro');
    } else if (cancelCount > 0) {
      setStatusChip('cancelado');
    }
    setDownloadingUi(false);
    renderQueue();
    persistQueueSoon();
    notifyQueueState();
    scheduleTitleFetch();
  }

  const stillQueued = queue.filter((q) => q.status === 'queued').length;
  if (stillQueued > 0 && !pausedByCircuit && !cancelAll) {
    toast(`${stillQueued} esperando na fila. Toca em "Baixar todos".`);
  }
  if (doneCount || errCount || cancelCount) {
    const bits = [`${doneCount} baixado(s)`];
    if (retriedCount) bits.push(`${retriedCount} nova(s) tentativa(s) automática(s)`);
    if (errCount) bits.push(`${errCount} com erro`);
    if (cancelCount) bits.push(`${cancelCount} cancelado(s)`);
    if (pausedByCircuit) bits.push('lote pausado');
    toast('Fila: ' + bits.join(' · '));
  }
  if (errCount > 0 && !pausedByCircuit) {
    // Resumo honesto do lote parcial: o que baixou, o que falhou e onde
    // tentar de novo. Um item falhar não apaga os que deram certo.
    const total = doneCount + errCount + cancelCount;
    showError(
      `${doneCount} de ${total} baixaram. ${errCount} falhou(aram) e ficou(aram) na fila com o motivo — ` +
      'confere o item e toca em tentar de novo. Pode ser vídeo removido, privado, limite do YouTube ou rede.');
    $('dlError').classList.remove('hidden');
  }
  if (doneCount > 0 && errCount === 0 && !pausedByCircuit) {
    $('dlSuccess').textContent = '';
    const ok = document.createElement('span');
    ok.textContent = '✓ ';
    const strong = document.createElement('strong');
    strong.textContent = 'Concluído!';
    ok.appendChild(strong);
    ok.appendChild(document.createTextNode(` ${doneCount} salvos.`));
    const btn = document.createElement('button');
    btn.className = 'mini';
    btn.textContent = 'Abrir pasta';
    btn.onclick = () => openFolderVisible();
    $('dlSuccess').append(ok, document.createTextNode(' '), btn);
    $('dlSuccess').classList.remove('hidden');
  }
}

let downloadStartingUi = false;
$('btnDownload').onclick = async () => {
  if (downloadStartingUi || state.downloading) return;
  downloadStartingUi = true;
  try { await downloadCurrent(); }
  finally { downloadStartingUi = false; }
};
async function downloadCurrent() {
  cancelCurrent = false;
  $('dlError').classList.add('hidden');
  $('dlSuccess').classList.add('hidden');
  if (queueRunning) return;
  if (queue.some((q) => q.status === 'queued')) {
    await runBatch();
    return;
  }
  const url = $('url').value.trim();
  if (!url) return toast('Cola o link do vídeo');
  if (!state.depsReady) {
    showError('Espera a preparação terminar.');
    $('dlError').classList.remove('hidden');
    return;
  }
  if (!(await ensureOutputFolder())) return;
  setDownloadingUi(true);
  await settleTitleFetch();
  $('progressBox').classList.remove('hidden');
  setBarFill($('barDl'), 0, true);
  $('barDl').parentElement.classList.remove('converting');
  setBarIndeterminate($('barDl').parentElement, true);
  $('pctLabel').textContent = '—';
  $('speedLabel').textContent = '— · calculando…';
  setStatusChip('analisando');
  try {
    if (cancelCurrent) throw { code: 'CANCELED', message: 'Cancelado.' };
    // sem análise válida p/ ESTE link, analisa antes: nome certo, gate
    // live/playlist e estimativa p/ checar espaço (nada de "—.mp4")
    if (!state.info || state.infoUrl !== url) {
      await analyzeCurrent(url);
    }
    if (cancelCurrent) throw { code: 'CANCELED', message: 'Cancelado.' };
    const est = currentEstimate();
    if (est.bytes > 3.8 * 1073741824) {
      toast('Mais de 3,8 GB: pen drive FAT32 não aceita. Usa NTFS/exFAT ou qualidade menor.');
    }
    const r = await performDownload(
      url,
      $('filename').value || extractFilename(state.info.title),
      snapshotOpts(),
      { expectedFolder: $('folder').value, estimatedBytes: est.bytes }
    );
    if (r.renamed) toast(`Esse nome já existia. Salvei como ${r.savedAs}.`);
    if (r.warning) toast(r.warning);
    $('barDl').parentElement.classList.remove('converting');
    setBarIndeterminate($('barDl').parentElement, false);
    setBarFill($('barDl'), 100);
    $('barDl').parentElement.setAttribute('aria-valuenow', '100');
    $('pctLabel').textContent = '100%';
    setStatusChip('concluído');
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
    btn.onclick = async () => {
      try {
        const ok = await window.zypa.showInFolder();
        if (ok === false) toast('Não achei o arquivo nessa pasta.');
      } catch { toast('Não achei o arquivo.'); }
    };
    $('dlSuccess').append(ok, nm, document.createTextNode(' '), btn);
    $('dlSuccess').classList.remove('hidden');
    toast('Download concluído ✓');
  } catch (e) {
    const msg = String((e && e.message) || e || '');
    $('barDl').parentElement.classList.remove('converting');
    setBarIndeterminate($('barDl').parentElement, false);
    if (e && e.code === 'CANCELED' || /cancelad/i.test(msg)) {
      setStatusChip('cancelado');
      toast('Cancelado');
    } else {
      setStatusChip('erro');
      if (isLicenseError(e)) showLicenseGateFromError(e);
      showError((msg || 'Falha no download.') +
        (e && e.details ? '\n\nDetalhes:\n' + e.details : ''));
      if (/atualize o yt-dlp/i.test(msg) && window.zypa.updateYtdlp) {
        const b = document.createElement('button');
        b.className = 'mini';
        b.textContent = 'Atualizar yt-dlp agora';
        b.onclick = async () => {
          b.disabled = true;
          b.textContent = 'Atualizando…';
          manualAnalyzeActive = true;
          await settleTitleFetch();
          try {
            await window.zypa.updateYtdlp();
            toast('yt-dlp atualizado ✓ Tenta de novo.');
          } catch (ue) {
            toast('Não deu pra atualizar: ' + (ue.message || ue));
          }
          manualAnalyzeActive = false;
          scheduleTitleFetch();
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
        try { await window.zypa.writeClipboard(msg); toast('Copiado ✓'); }
        catch { toast('Não deu pra copiar'); }
      };
      $('dlError').appendChild(document.createElement('br'));
      $('dlError').appendChild(c);
      $('dlError').classList.remove('hidden');
    }
  }
  setDownloadingUi(false);
  scheduleTitleFetch();
};
$('btnCancel').onclick = async () => {
  cancelCurrent = true;
  if (!mainProcessLikelyActive()) return toast('Cancelando o vídeo atual…');
  try {
    const ok = await window.zypa.cancelDownload();
    if (queueRunning) {
      toast(ok ? 'Cancelando este vídeo…' : 'Nada baixando agora');
    } else {
      toast(ok ? 'Cancelado' : 'Nada baixando agora');
    }
  } catch {
    toast('Não deu pra cancelar');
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
  setBarFill($('updProg'), 0, true);
  $('updProgWrap').setAttribute('aria-valuenow', '0');
  $('updProgWrap').classList.remove('hidden');
  try {
    await window.zypa.downloadUpdate();
    toast('Abrindo o instalador…');
  } catch (e) {
    upd.state = 'available';
    $('btnUpdateAction').disabled = false;
    $('btnUpdateAction').textContent = 'Tentar de novo';
    $('updProgWrap').classList.add('hidden');
    toast(e.message || 'Não deu pra baixar a atualização.');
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
    if (!p) return;
    const pct = Math.max(0, Math.min(100, Number(p.pct) || 0));
    $('updProgWrap').classList.remove('hidden');
    setBarFill($('updProg'), pct);
    $('updProgWrap').setAttribute('aria-valuenow', String(Math.floor(pct)));
    $('btnUpdateAction').textContent = `Baixando ${Math.floor(pct)}%`;
  });
}
async function checkUpdateNow() {
  toast('Procurando atualização…');
  try {
    const r = await window.zypa.checkForUpdates();
    if (r && r.status === 'available' && typeof r.version === 'string') {
      showAvailable(r.version, r.notes, r.size);
    } else if (r && r.status === 'latest') {
      toast(`ZYPA atualizado ✓ (v${typeof r.version === 'string' ? r.version : '—'})`);
    } else if (r && r.status === 'disabled') {
      toast('Atualização não configurada.');
    } else {
      toast((r && r.message) || 'Não deu pra verificar agora.');
    }
  } catch {
    toast('Não deu pra verificar agora.');
  }
}
$('btnCheckUpdate').onclick = checkUpdateNow;
document.querySelectorAll('[data-check-update]').forEach((b) => {
  b.onclick = checkUpdateNow;
});

// ---------- INIT ----------
async function loadSettings() {
  try {
    const s = await window.zypa.getSettings();
    if (!s || typeof s !== 'object') return;
    if (typeof s.outputDir === 'string' && s.outputDir) $('folder').value = s.outputDir;
    state.mode = s.mode === 'mp3' ? 'mp3' : 'mp4';
    state.quality = ['best', '2160', '1440', '1080', '720', '480', '360'].includes(s.quality) ? s.quality : 'best';
    state.audioQuality = ['320K', '256K', '192K', '128K', '96K', '64K'].includes(s.audioQuality) ? s.audioQuality : '320K';
    // Menor qualidade restaurada sem confirmação registrada (settings
    // editada à mão, perfil antigo) não entra em silêncio.
    try {
      if (state.quality === '360' && !localStorage.getItem('zypa-low-quality-confirmed-mp4')) {
        state.quality = '720';
      }
      if (state.audioQuality === '64K' && !localStorage.getItem('zypa-low-quality-confirmed-mp3')) {
        state.audioQuality = '192K';
      }
    } catch {}
    syncPressed('#quals button', 'q', state.quality);
    syncPressed('#mp3quals button', 'mq', state.audioQuality);
    applyModeUi();
  } catch {}
}

(async () => {
  try {
    const info = await window.zypa.getAppInfo();
    state.appVersion = info && typeof info.version === 'string' ? info.version : '';
    state.logPath = info && typeof info.logPath === 'string' ? info.logPath : '';
    // Versão visível no topo E no rodapé: dá para conferir na hora se
    // a janela aberta é a versão nova ou uma antiga que ficou rodando.
    $('verLabel').textContent = 'v' + (state.appVersion || '—');
    $('verLabelTop').textContent = state.appVersion ? '· v' + state.appVersion : '';
    state.updateConfigured = !!info.updateConfigured;
    if (!state.updateConfigured) $('btnCheckUpdate').classList.add('hidden');
  } catch {}
  await loadSettings();
  restoreQueue();
  // Licença primeiro: sem ativação válida, nem prepara componentes —
  // a tela de ativação explica e o resto espera.
  let lic = null;
  try {
    setBoot('Conferindo a licença…', 5);
    lic = await window.zypa.getLicenseStatus(false);
  } catch {}
  state.license = lic;
  updateLicenseFooter(lic);
  if (privacyNeedsAcceptance()) openPrivacy();
  if (lic && lic.active) {
    await boot();
  } else {
    $('boot').classList.add('done');
    showLicenseGate(lic, lic ? {} : {
      message: 'Não consegui conferir a licença. Fecha e abre o ZYPA.'
    });
  }
})();
