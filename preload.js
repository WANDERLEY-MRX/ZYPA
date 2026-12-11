'use strict';

const { contextBridge, ipcRenderer } = require('electron');

async function invoke(channel, ...args) {
  try {
    const res = await ipcRenderer.invoke(channel, ...args);
    if (res && res.ok === false) {
      const err = new Error(res.message || 'Ocorreu um erro.');
      err.code = res.code || 'UNKNOWN';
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
  // Fronteira normalizada: renderer sempre recebe {text:string, truncated}
  // — nunca Promise/objeto vazando para o campo (bug "[object Promise]").
  readClipboard: async () => {
    const r = await invoke('clipboard:read');
    const text = r && typeof r.text === 'string' ? r.text
      : (typeof r === 'string' ? r : '');
    return {
      text,
      truncated: !!(r && r.truncated),
      source: r && typeof r.source === 'string' ? r.source : '',
      formats: r && Array.isArray(r.formats) ? r.formats.filter((f) => typeof f === 'string') : []
    };
  },
  writeClipboard: (text) => invoke('clipboard:write', typeof text === 'string' ? text : ''),
  getThemeSystem: () => invoke('get-theme-system'),
  checkForUpdates: () => invoke('check-for-updates'),
  downloadUpdate: () => invoke('download-update'),
  onUpdate: (cb) => on('update-event', cb),
  onInstallProgress: (cb) => on('install-progress', cb),
  onDownloadProgress: (cb) => on('download-progress', cb),
  onUpdateProgress: (cb) => on('update-progress', cb),
  onSystemTheme: (cb) => on('system-theme-changed', cb)
});
