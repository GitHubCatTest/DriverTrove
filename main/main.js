const path = require('node:path');
const fs = require('node:fs');
const { app, BrowserWindow, ipcMain, dialog, shell, Menu } = require('electron');

const { scanSystem } = require('./services/hardwareScanner');
const { scanUpdates } = require('./services/updateOrchestrator');
const { scanWindowsDriverUpdates } = require('./services/windowsUpdateProvider');
const { createDriverBackup, createDriverRestorePoint, installInf } = require('./services/backupInstall');
const { downloadOfferFile } = require('./services/downloadManager');
const { createSettingsStore } = require('./services/settings');
const { createActivityLog } = require('./services/activity');
const { serializeReport } = require('./services/report');
const { rollbackDeviceDriver } = require('./services/rollback');
const { isElevated } = require('./services/powerShell');

let settingsStore = null;
let activityLog = null;
let lastScan = null;
let lastUpdateResult = null;
let mainWindow = null;

const ROLLBACK_SCAN_MAX_AGE_MS = 30 * 60 * 1000;

function success(extra = {}) {
  return { ok: true, ...extra };
}

function failure(error, extra = {}) {
  return {
    ok: false,
    error: error?.message || String(error || 'Unknown error'),
    detail: error?.stack || null,
    ...extra
  };
}

function handle(channel, fn) {
  ipcMain.handle(channel, async (_event, ...args) => {
    try {
      return await fn(...args);
    } catch (error) {
      activityLog?.add('error', error.message || `${channel} failed`, { channel }, 'error');
      const extra = {};
      if (error?.backup) extra.backup = error.backup;
      if (error?.result) extra.result = error.result;
      return failure(error, extra);
    }
  });
}

function validateExternalUrl(value) {
  const url = new URL(String(value || ''));
  if (url.protocol !== 'https:') throw new Error('Only HTTPS links can be opened.');
  return url;
}

function registerIpc() {
  handle('system:scan', async () => {
    const scan = await scanSystem();
    lastScan = scan;
    activityLog.add('scan', `Scanned ${scan.summary.total} devices`, { problem: scan.summary.problem, unsigned: scan.summary.unsigned });
    return success({ scan });
  });

  handle('updates:scan', async (options = {}) => {
    if (!lastScan) lastScan = await scanSystem();
    const settings = settingsStore.get();
    const result = await scanUpdates(lastScan, {
      includeWindowsUpdate: Boolean(options?.includeWindowsUpdate),
      includeMicrosoftDrivers: settings.includeMicrosoftDrivers === true
    });
    lastUpdateResult = result;
    activityLog.add('updates', `Vendor update scan returned ${result.summary.total} offer${result.summary.total === 1 ? '' : 's'}`, result.summary);
    return success({ result });
  });

  handle('updates:scan-windows', async () => {
    const result = await scanWindowsDriverUpdates();
    activityLog.add('updates', `Windows Update driver scan returned ${result.updates.length} result${result.updates.length === 1 ? '' : 's'}`, { success: result.success }, result.success ? 'info' : 'warning');
    return success({ result });
  });

  handle('dialog:choose-backup-directory', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Choose DriverTrove backup folder',
      properties: ['openDirectory', 'createDirectory']
    });
    if (result.canceled || !result.filePaths[0]) return success({ canceled: true });
    const directory = result.filePaths[0];
    settingsStore.update({ backupDirectory: directory });
    return success({ canceled: false, path: directory });
  });

  handle('backup:create', async () => {
    const settings = settingsStore.get();
    const backup = await createDriverBackup(settings.backupDirectory, lastScan);
    settingsStore.update({ lastBackupAt: backup.finishedAt, lastBackupPath: backup.path });
    activityLog.add('backup', `Exported ${backup.exportedInfCount} third-party driver package${backup.exportedInfCount === 1 ? '' : 's'}`, { path: backup.path });
    return success({ backup });
  });

  handle('restorepoint:create', async () => {
    const restorePoint = await createDriverRestorePoint();
    if (restorePoint.verified) settingsStore.update({ lastRestorePointAt: restorePoint.createdAt });
    activityLog.add('restore-point', restorePoint.verified ? 'Created a verified Windows driver restore point' : 'Windows accepted a restore point request, but verification was inconclusive', restorePoint, restorePoint.verified ? 'info' : 'warning');
    return success({ restorePoint });
  });

  handle('dialog:choose-inf', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Choose a driver INF file',
      properties: ['openFile'],
      filters: [{ name: 'Driver INF files', extensions: ['inf'] }]
    });
    if (result.canceled || !result.filePaths[0]) return success({ canceled: true });
    return success({ canceled: false, path: result.filePaths[0] });
  });

  handle('driver:install-inf', async payload => {
    const result = await installInf({
      infPath: payload?.infPath,
      stageOnly: Boolean(payload?.stageOnly),
      confirmation: String(payload?.confirmation || ''),
      settings: settingsStore.get()
    });
    activityLog.add(result.stageOnly ? 'driver-stage' : 'driver-install', `${result.stageOnly ? 'Staged' : 'Install attempted for'} ${path.basename(result.infPath)}`, result, 'warning');
    return success({ result });
  });

  handle('driver:rollback', async payload => {
    const scanAge = Date.now() - Date.parse(lastScan?.scannedAt || '');
    if (!Number.isFinite(scanAge) || scanAge > ROLLBACK_SCAN_MAX_AGE_MS) {
      throw new Error('Run a fresh system scan within the last 30 minutes before rolling back a driver.');
    }
    const device = (lastScan?.devices || []).find(item => item.key === payload?.deviceKey);
    if (!device) throw new Error('Run a system scan and choose the device again before rolling back.');
    const result = await rollbackDeviceDriver({
      instanceId: device.instanceId,
      deviceName: device.deviceName,
      confirmation: String(payload?.confirmation || '')
    });
    activityLog.add('driver-rollback', `Rollback attempted for ${device.deviceName}`, result, 'warning');
    return success({ result });
  });

  handle('report:export', async format => {
    const report = serializeReport(lastScan, String(format || '').toLowerCase());
    const result = await dialog.showSaveDialog(mainWindow, {
      title: 'Export DriverTrove hardware report',
      defaultPath: path.join(app.getPath('documents'), `drivertrove-hardware-report.${report.extension}`),
      filters: [{ name: report.extension.toUpperCase(), extensions: [report.extension] }]
    });
    if (result.canceled || !result.filePath) return success({ canceled: true });
    fs.writeFileSync(result.filePath, report.content, 'utf8');
    activityLog.add('report', `Exported ${report.extension.toUpperCase()} hardware report`, { path: result.filePath });
    return success({ canceled: false, path: result.filePath });
  });

  handle('shell:open-external', async value => {
    const url = validateExternalUrl(value);
    await shell.openExternal(url.toString());
    return success();
  });

  handle('shell:open-catalog-search', async query => {
    const text = String(query || '').trim();
    if (!text || text.length > 180) throw new Error('Catalog search query is empty or too long.');
    const url = new URL('https://www.catalog.update.microsoft.com/Search.aspx');
    url.searchParams.set('q', text);
    await shell.openExternal(url.toString());
    return success();
  });

  handle('shell:reveal-path', async targetPath => {
    const target = path.resolve(String(targetPath || ''));
    const downloadRoot = path.resolve(app.getPath('downloads'), 'DriverTrove');
    const allowed = target === downloadRoot || target.startsWith(`${downloadRoot}${path.sep}`);
    if (!allowed) throw new Error('Only files inside DriverTrove\'s download folder can be revealed.');
    if (!fs.existsSync(target)) throw new Error('The downloaded file no longer exists.');
    shell.showItemInFolder(target);
    return success();
  });

  handle('offer:download', async offerId => {
    const offer = (lastUpdateResult?.offers || []).find(item => item.id === offerId);
    if (!offer) throw new Error('Run an update scan again before downloading this offer.');
    const destination = path.join(app.getPath('downloads'), 'DriverTrove');
    const result = await downloadOfferFile(offer, destination);
    activityLog.add('download', `Downloaded ${offer.title}`, result);
    return success({ result });
  });

  handle('settings:get', async () => settingsStore.get());
  handle('settings:set', async patch => success({ settings: settingsStore.updateUserSettings(patch || {}) }));
  handle('activity:get', async () => success({ entries: activityLog.list() }));
  handle('app:environment', async () => success({
    isPackaged: app.isPackaged,
    platform: process.platform,
    elevated: await isElevated(),
    versions: {
      app: app.getVersion(),
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node
    }
  }));
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 940,
    minWidth: 1040,
    minHeight: 680,
    show: false,
    title: 'DriverTrove',
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    backgroundColor: '#101619',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      navigateOnDragDrop: false,
      spellcheck: false
    }
  });

  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.on('closed', () => { mainWindow = null; });
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', event => event.preventDefault());
  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    app.setAppUserModelId('com.drivertrove.app');
    Menu.setApplicationMenu(null);
    settingsStore = createSettingsStore(path.join(app.getPath('userData'), 'settings.json'));
    activityLog = createActivityLog(path.join(app.getPath('userData'), 'activity.json'));
    registerIpc();
    createWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
