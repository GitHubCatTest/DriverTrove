const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  compareDottedVersions,
  compareVersionsPreferVersion,
  nvidiaWindowsVersionToDisplay,
  isoDate
} = require('../main/services/versions');
const { normalizeHardwareId, hardwareIdMatches, extractPciVendorDevice } = require('../main/services/hardwareIds');
const { normalizeScan, stableDeviceKey, deriveOsDsaId } = require('../main/services/hardwareScanner');
const { scanToCsv, htmlEscape, serializeReport } = require('../main/services/report');
const { isTrustedDownloadUrl, safeFileName, hashAlgorithm, normalizeHash, fetchTrustedDownload, downloadOfferFile, MAX_DOWNLOAD_BYTES, DOWNLOAD_TIMEOUT_MS } = require('../main/services/downloadManager');
const { validateInfPath, recentBackupExists, restorePointPowerShellScript } = require('../main/services/backupInstall');
const { filterScanForVendorMatching, isMicrosoftProvidedDevice } = require('../main/services/updateOrchestrator');
const { rollbackPowerShellScript, validateInstanceId } = require('../main/services/rollback');
const { extractJsonPayload } = require('../main/services/powerShell');
const { createSettingsStore } = require('../main/services/settings');

test('dotted versions compare numerically and ignore missing trailing zeros', () => {
  assert.equal(compareDottedVersions('10.0.2', '10.0.10'), -1);
  assert.equal(compareDottedVersions('10.0.2', '10.0.2.0'), 0);
  assert.equal(compareDottedVersions('v24.20.2.1', '24.20.1.9'), 1);
  assert.equal(compareDottedVersions('not a version', '1.0'), null);
});

test('version comparison falls back to dates only when versions are not comparable', () => {
  assert.deepEqual(compareVersionsPreferVersion('1.2', '1.3', '2020-01-01', '2021-01-01'), { result: -1, basis: 'version' });
  assert.deepEqual(compareVersionsPreferVersion('', '', '2020-01-01', '2021-01-01'), { result: -1, basis: 'date' });
});

test('NVIDIA Windows driver version maps to display branch', () => {
  assert.equal(nvidiaWindowsVersionToDisplay('32.0.15.6099'), '560.99');
  assert.equal(nvidiaWindowsVersionToDisplay('32.0.16.2147'), '621.47');
  assert.equal(nvidiaWindowsVersionToDisplay('1.2.3.4'), null);
});

test('WMI dates are converted to ISO dates', () => {
  assert.equal(isoDate('/Date(1150848000000)/'), '2006-06-21T00:00:00.000Z');
});

test('hardware IDs normalize and wildcards match conservative vendor patterns', () => {
  const id = 'PCI\\VEN_8086&DEV_2723&SUBSYS_00848086&REV_1A';
  assert.equal(normalizeHardwareId(id), 'PCI\\VEN_8086&DEV_2723&SUBSYS_00848086&REV_1A');
  assert.equal(hardwareIdMatches('VEN_8086&DEV_2723', [id]), true);
  assert.equal(hardwareIdMatches('VEN_8086&DEV_2723&SUBSYS_*8086', [id]), true);
  assert.equal(hardwareIdMatches('VEN_8086&DEV_9999', [id]), false);
  assert.deepEqual(extractPciVendorDevice([id]), { vendorId: '8086', deviceId: '2723', id });
});

test('scan normalizer merges signed drivers and PnP entities', () => {
  const scan = normalizeScan({
    System: {
      Caption: 'Microsoft Windows 11 Pro', Version: '10.0.26300', Build: '26300', DisplayVersion: '26H2', Architecture: '64-bit', Manufacturer: 'TestOEM', Model: 'Box', SystemSKUNumber: '123'
    },
    Drivers: [{
      DeviceName: 'NVIDIA GeForce RTX 3060', DeviceID: 'PCI\\VEN_10DE&DEV_2504\\1', DriverVersion: '32.0.16.2147', DriverDate: '/Date(1795824000000)/', DriverProviderName: 'NVIDIA', InfName: 'oem23.inf', HardwareID: 'PCI\\VEN_10DE&DEV_2504', DeviceClass: 'DISPLAY', IsSigned: true, Signer: 'Microsoft Windows Hardware Compatibility Publisher', Manufacturer: 'NVIDIA'
    }],
    Entities: [{
      Name: 'NVIDIA GeForce RTX 3060', PNPDeviceID: 'PCI\\VEN_10DE&DEV_2504\\1', Status: 'OK', ConfigManagerErrorCode: 0, Manufacturer: 'NVIDIA', PNPClass: 'Display', HardwareID: ['PCI\\VEN_10DE&DEV_2504&SUBSYS_36563842'], CompatibleID: []
    }]
  });
  assert.equal(scan.summary.total, 1);
  assert.equal(scan.summary.withDrivers, 1);
  assert.equal(scan.devices[0].deviceClass, 'DISPLAY');
  assert.equal(scan.devices[0].hardwareIds.length, 2);
  assert.equal(scan.host.osDsaId, 'windows-11-26h2-64');
  assert.equal(scan.devices[0].key, stableDeviceKey('PCI\\VEN_10DE&DEV_2504\\1'));
});

test('deriveOsDsaId handles Windows 10 and Windows 11 release IDs', () => {
  assert.equal(deriveOsDsaId({ caption: 'Microsoft Windows 11 Pro', displayVersion: '24H2', architecture: '64-bit' }), 'windows-11-24h2-64');
  assert.equal(deriveOsDsaId({ caption: 'Microsoft Windows 10 Pro', displayVersion: '22H2', architecture: '64-bit' }), 'windows-10-22h2-64');
});

test('CSV and HTML report output escapes user-controlled strings', () => {
  assert.equal(scanToCsv({ devices: [{ deviceName: 'Bad,"Device"', hardwareIds: [] }] }).split('\r\n')[1].startsWith('"Bad,""Device"""'), true);
  assert.equal(htmlEscape('<script>"x"</script>'), '&lt;script&gt;&quot;x&quot;&lt;/script&gt;');
  assert.equal(serializeReport({ devices: [], scannedAt: 'x', summary: {}, host: {} }, 'json').extension, 'json');
});

test('download trust validation accepts only vendor HTTPS domains', () => {
  assert.equal(isTrustedDownloadUrl('https://us.download.nvidia.com/Windows/x.exe').trusted, true);
  assert.equal(isTrustedDownloadUrl('https://downloadmirror.intel.com/1/x.exe').trusted, true);
  assert.equal(isTrustedDownloadUrl('http://us.download.nvidia.com/Windows/x.exe').trusted, false);
  assert.equal(isTrustedDownloadUrl('https://evil.example/x.exe').trusted, false);
  assert.equal(safeFileName('/Windows/621.47/driver%20file.exe'), 'driver_file.exe');
  assert.equal(safeFileName('/', 'NVIDIA-..\\..\\evil.bin'), 'NVIDIA-.._.._evil.bin');
  assert.equal(path.isAbsolute(safeFileName('/', '..\\..\\evil.bin')), false);
  assert.equal(safeFileName('/', '..\\..\\evil.bin').includes('\\'), false);
  assert.equal(hashAlgorithm('e642b103562006c15d5ffac2157ff8728f7ac403'), 'sha1');
  assert.equal(hashAlgorithm('sha256:4d7910b6ca0cb2d96d18df9df7c5bd8dcfe14d534cb3a3ac1e38fd40ad2df489'), 'sha256');
  assert.deepEqual(normalizeHash('sha256:4d7910b6ca0cb2d96d18df9df7c5bd8dcfe14d534cb3a3ac1e38fd40ad2df489'), {
    algorithm: 'sha256',
    digest: '4d7910b6ca0cb2d96d18df9df7c5bd8dcfe14d534cb3a3ac1e38fd40ad2df489'
  });
  assert.equal(normalizeHash('sha256:abcd'), null);
  assert.equal(MAX_DOWNLOAD_BYTES > 1024 * 1024 * 1024, true);
  assert.equal(DOWNLOAD_TIMEOUT_MS > 0, true);
});

test('renderer-writable settings cannot forge service-owned safety timestamps', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'drivertrove-settings-test-'));
  try {
    const store = createSettingsStore(path.join(directory, 'settings.json'));
    const before = store.get();
    const updated = store.updateUserSettings({
      safeMode: true,
      includeMicrosoftDrivers: true,
      scanOnLaunch: false,
      lastBackupAt: new Date().toISOString(),
      lastRestorePointAt: new Date().toISOString(),
      lastBackupPath: 'C:\\attacker-controlled-backup',
      backupDirectory: 'C:\\attacker-controlled'
    });
    assert.equal(updated.safeMode, true);
    assert.equal(updated.includeMicrosoftDrivers, true);
    assert.equal(updated.scanOnLaunch, false);
    assert.equal(updated.lastBackupAt, before.lastBackupAt);
    assert.equal(updated.lastRestorePointAt, before.lastRestorePointAt);
    assert.equal(updated.lastBackupPath, before.lastBackupPath);
    assert.equal(updated.backupDirectory, before.backupDirectory);
    assert.equal(store.updateUserSettings({ theme: 'light' }).theme, 'light');
    assert.equal(store.updateUserSettings({ theme: 'not-a-theme' }).theme, 'dark');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('trusted download redirect resolution rejects redirects off the vendor allowlist', async () => {
  const redirectingFetch = async () => ({
    ok: false,
    status: 302,
    headers: { get: name => name.toLowerCase() === 'location' ? 'https://evil.example/payload.exe' : null }
  });
  await assert.rejects(fetchTrustedDownload('https://us.download.nvidia.com/Windows/driver.exe', redirectingFetch), /not on DriverTrove's vendor allowlist/);

  const trustedRedirectFetch = async url => {
    if (String(url).startsWith('https://us.download.nvidia.com/')) {
      return {
        ok: false,
        status: 302,
        headers: { get: name => name.toLowerCase() === 'location' ? 'https://download.nvidia.com/cdn/driver.exe' : null }
      };
    }
    return { ok: true, status: 200, headers: { get: () => null } };
  };
  const response = await fetchTrustedDownload('https://us.download.nvidia.com/Windows/driver.exe', trustedRedirectFetch);
  assert.equal(response.status, 200);
});

test('downloadOfferFile verifies algorithm-prefixed hashes and deletes mismatches', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'drivertrove-download-test-'));
  const streamFor = text => new ReadableStream({
    start(controller) {
      controller.enqueue(Buffer.from(text));
      controller.close();
    }
  });
  const responseFor = text => ({ ok: true, status: 200, body: streamFor(text), headers: { get: () => null } });
  try {
    const goodHash = 'sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
    const good = await downloadOfferFile({
      provider: 'NVIDIA',
      title: 'test package',
      version: '1',
      downloadUrl: 'https://us.download.nvidia.com/Windows/good.exe',
      hash: goodHash
    }, directory, async () => responseFor('abc'));
    assert.equal(good.hashVerified, true);
    assert.equal(good.hashAlgorithm, 'sha256');
    assert.equal(fs.readFileSync(good.path, 'utf8'), 'abc');

    await assert.rejects(downloadOfferFile({
      provider: 'NVIDIA',
      title: 'bad package',
      version: '1',
      downloadUrl: 'https://us.download.nvidia.com/Windows/bad.exe',
      hash: goodHash
    }, directory, async () => responseFor('wrong')), /failed SHA256 verification/);
    assert.equal(fs.existsSync(path.join(directory, 'bad.exe')), false);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('INF validation and safe-mode backup recency are conservative', () => {
  assert.equal(validateInfPath('driver.inf').valid, false);
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'drivertrove-backup-test-'));
  try {
    fs.writeFileSync(path.join(directory, 'oem0.inf'), '; test fixture\n', 'utf8');
    const recent = new Date().toISOString();
    assert.equal(recentBackupExists({ lastBackupAt: recent, lastBackupPath: directory }), true);
    assert.equal(recentBackupExists({ lastBackupAt: recent }), false);
    assert.equal(recentBackupExists({ lastBackupAt: '2000-01-01T00:00:00Z', lastBackupPath: directory }), false);
    fs.unlinkSync(path.join(directory, 'oem0.inf'));
    assert.equal(recentBackupExists({ lastBackupAt: recent, lastBackupPath: directory }), false);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('restore point script quotes descriptions and verifies creation when inventory permits', () => {
  const script = restorePointPowerShellScript("DriverTrove test ' quote");
  assert.match(script, /DriverTrove test '' quote/);
  assert.match(script, /Checkpoint-Computer/);
  assert.match(script, /Get-ComputerRestorePoint/);
  assert.match(script, /DEVICE_DRIVER_INSTALL/);
});

test('vendor matching can conservatively exclude Microsoft-provided drivers', () => {
  const scan = {
    devices: [
      { deviceName: 'Vendor device', provider: 'NVIDIA' },
      { deviceName: 'Inbox device', provider: 'Microsoft' },
      { deviceName: 'Missing driver', provider: '' }
    ]
  };
  assert.equal(isMicrosoftProvidedDevice(scan.devices[1]), true);
  assert.equal(isMicrosoftProvidedDevice(scan.devices[0]), false);
  assert.equal(filterScanForVendorMatching(scan, { includeMicrosoftDrivers: true }), scan);
  assert.deepEqual(
    filterScanForVendorMatching(scan, { includeMicrosoftDrivers: false }).devices.map(device => device.deviceName),
    ['Vendor device', 'Missing driver']
  );
});

test('PowerShell JSON extraction respects nested delimiters inside strings', () => {
  assert.deepEqual(extractJsonPayload('noise {"outer":[{"text":"a } ] \\"}n"}],"n":1} trailing'), { outer: [{ text: 'a } ] "}n' }], n: 1 });
  assert.deepEqual(extractJsonPayload('[{"a":"[x]"},2]'), [{ a: '[x]' }, 2]);
  assert.deepEqual(extractJsonPayload('warning use {0} here\n{"ok":true}'), { ok: true });
  assert.throws(() => extractJsonPayload('{"unclosed":'), /incomplete|malformed/);
});

test('rollback script uses documented instance-ID enumeration flags without executing in tests', () => {
  const instanceId = 'PCI\\VEN_10DE&DEV_2504\\4&1D81E16&0&0019';
  assert.equal(validateInstanceId(instanceId).valid, true);
  assert.equal(validateInstanceId(`PCI\\BAD\nCONTROL`).valid, false);
  const script = rollbackPowerShellScript(instanceId);
  assert.match(script, /DIGCF_DEVICEINTERFACE/);
  assert.match(script, /DIGCF_ALLCLASSES/);
  assert.match(script, /DIGCF_PRESENT/);
  assert.match(script, /DiRollbackDriver/);
  const encoded = script.match(/FromBase64String\('([^']+)'\)/)[1];
  assert.equal(Buffer.from(encoded, 'base64').toString('utf8'), instanceId);
  assert.doesNotMatch(script, /force/i);
});
