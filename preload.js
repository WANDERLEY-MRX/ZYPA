'use strict';

const { contextBridge, ipcRenderer } = require('electron');

async function invoke(channel, ...args) {
  try {
    const res = await ipcRenderer.invoke(channel, ...args);
    if (res && res.ok === false) {
      const err = new Error(res.message || 'Ocorreu um erro.');
      err.code = res.code || 'UNKNOWN';
      if (typeof res.details === 'string' && res.details) err.details = res.details;
      throw err;
    }
    return res ? res.data : undefined;
  } catch (e) {
    if (e && e.code) throw e;
    const err = new Error('Não foi possível concluir a ação.');
    err.code = 'IPC';
    throw err;
  }
}

function on(channel, cb) {
  if (typeof cb !== 'function') return () => {};
  const listener = (_event, data) => cb(data);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('zypa', {
  getAppInfo: () => invoke('get-app-info'),
  getSettings: () => invoke('get-settings'),
  setSettings: (patch) => invoke('set-settings', patch),
  selectFolder: () => invoke('select-folder'),
  checkDependencies: () => invoke('check-dependencies'),
  installYtDlp: () => invoke('install-ytdlp'),
  installFfmpeg: () => invoke('install-ffmpeg'),
  updateYtdlp: () => invoke('update-ytdlp'),
  analyzeUrl: (url) => invoke('analyze-url', url),
  startDownload: (opts) => invoke('start-download', opts),
  cancelDownload: () => invoke('cancel-download'),
  setQueueState: (st) => invoke('queue-state', st && typeof st === 'object' ? { running: st.running === true, pending: Number(st.pending) || 0 } : { running: false, pending: 0 }),
  openFolder: () => invoke('open-folder'),
  createBatchFolder: (name) => invoke('create-batch-folder', typeof name === 'string' ? name : ''),
  showInFolder: (file) => invoke('show-in-folder', typeof file === 'string' ? file : ''),
  // Fronteira com contrato: renderer recebe {text:string, truncated,
  // source, formats, reason, lengths, errors, attempts} — nunca
  // Promise/objeto vazando para o campo (bug "[object Promise]").
  // Retorno fora do contrato NÃO vira texto vazio silencioso (isso
  // fazia o Colar dizer "área vazia" mentindo): vira erro com código,
  // que a tela mostra no diagnóstico.
  readClipboard: async () => {
    const r = await invoke('clipboard:read');
    if (!r || typeof r !== 'object' || typeof r.text !== 'string' ||
        (r.source != null && typeof r.source !== 'string') ||
        (r.formats != null && !Array.isArray(r.formats))) {
      const err = new Error('A leitura da área de transferência voltou fora do formato esperado.');
      err.code = 'CLIPBOARD_CONTRACT';
      throw err;
    }
    const num = (v) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Math.floor(Number(v)) : 0);
    const lengths = r.lengths && typeof r.lengths === 'object' ? r.lengths : {};
    return {
      text: r.text,
      truncated: !!r.truncated,
      totalLength: num(r.totalLength),
      preservedUrls: num(r.preservedUrls),
      source: typeof r.source === 'string' ? r.source : '',
      formats: Array.isArray(r.formats) ? r.formats.filter((f) => typeof f === 'string').slice(0, 32) : [],
      reason: typeof r.reason === 'string' ? r.reason : '',
      lengths: { text: num(lengths.text), html: num(lengths.html), rtf: num(lengths.rtf) },
      errors: Array.isArray(r.errors)
        ? r.errors.filter((e) => e && typeof e === 'object')
          .slice(0, 8)
          .map((e) => ({
            format: typeof e.format === 'string' ? e.format.slice(0, 30) : '',
            name: typeof e.name === 'string' ? e.name.slice(0, 40) : ''
          }))
        : [],
      attempts: num(r.attempts)
    };
  },
  writeClipboard: (text) => invoke('clipboard:write', typeof text === 'string' ? text : ''),
  getThemeSystem: () => invoke('get-theme-system'),
  // Licença: o renderer só recebe status (plano/prazos) — chave vai uma
  // vez para o main ativar e nunca volta; token nunca sai do main.
  getLicenseStatus: (force) => invoke('license-status', force === true),
  activateLicense: (key) => invoke('license-activate', typeof key === 'string' ? key.slice(0, 512) : ''),
  validateLicense: () => invoke('license-validate'),
  onLicenseChanged: (cb) => on('license-changed', cb),
  checkForUpdates: () => invoke('check-for-updates'),
  downloadUpdate: () => invoke('download-update'),
  onUpdate: (cb) => on('update-event', cb),
  onInstallProgress: (cb) => on('install-progress', cb),
  onDownloadProgress: (cb) => on('download-progress', cb),
  onUpdateProgress: (cb) => on('update-progress', cb),
  onSystemTheme: (cb) => on('system-theme-changed', cb)
});
