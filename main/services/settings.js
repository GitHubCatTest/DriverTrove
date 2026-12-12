const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_SETTINGS = {
  safeMode: true,
  includeMicrosoftDrivers: false,
  scanOnLaunch: true,
  theme: 'dark',
  backupDirectory: '',
  lastBackupAt: null,
  lastBackupPath: '',
  lastRestorePointAt: null
};

function createSettingsStore(filePath) {
  function read() {
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      return { ...DEFAULT_SETTINGS, ...parsed };
    } catch {
      return { ...DEFAULT_SETTINGS };
    }
  }

  function write(settings) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, `${JSON.stringify(settings, null, 2)}\n`, 'utf8');
  }

  return {
    get() {
      return read();
    },
    update(patch, allowedKeys = Object.keys(DEFAULT_SETTINGS)) {
      const current = read();
      const next = { ...current };
      for (const key of allowedKeys) {
        if (Object.prototype.hasOwnProperty.call(patch || {}, key)) next[key] = patch[key];
      }
      next.safeMode = Boolean(next.safeMode);
      next.includeMicrosoftDrivers = Boolean(next.includeMicrosoftDrivers);
      next.scanOnLaunch = Boolean(next.scanOnLaunch);
      next.theme = next.theme === 'light' ? 'light' : 'dark';
      next.backupDirectory = String(next.backupDirectory || '');
      next.lastBackupPath = String(next.lastBackupPath || '');
      write(next);
      return next;
    },
    updateUserSettings(patch) {
      return this.update(patch, ['safeMode', 'includeMicrosoftDrivers', 'scanOnLaunch', 'theme']);
    }
  };
}

module.exports = { createSettingsStore, DEFAULT_SETTINGS };
