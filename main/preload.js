const { contextBridge, ipcRenderer } = require('electron');

function invoke(channel, ...args) {
  return ipcRenderer.invoke(channel, ...args);
}

contextBridge.exposeInMainWorld('driverTrove', Object.freeze({
  scanSystem: () => invoke('system:scan'),
  scanUpdates: options => invoke('updates:scan', options || {}),
  scanWindowsUpdates: () => invoke('updates:scan-windows'),
  chooseBackupDirectory: () => invoke('dialog:choose-backup-directory'),
  createBackup: () => invoke('backup:create'),
  createRestorePoint: () => invoke('restorepoint:create'),
  chooseInf: () => invoke('dialog:choose-inf'),
  installInf: payload => invoke('driver:install-inf', payload || {}),
  rollbackDriver: payload => invoke('driver:rollback', payload || {}),
  exportReport: format => invoke('report:export', format),
  openExternal: url => invoke('shell:open-external', url),
  openCatalogSearch: query => invoke('shell:open-catalog-search', query),
  revealPath: targetPath => invoke('shell:reveal-path', targetPath),
  downloadOffer: offerId => invoke('offer:download', offerId),
  getSettings: () => invoke('settings:get'),
  setSettings: patch => invoke('settings:set', patch || {}),
  getActivity: () => invoke('activity:get'),
  getEnvironment: () => invoke('app:environment')
}));
