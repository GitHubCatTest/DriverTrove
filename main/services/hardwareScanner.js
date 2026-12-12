const crypto = require('node:crypto');
const { runPowerShellJson } = require('./powerShell');
const { isoDate } = require('./versions');
const { uniqueStrings } = require('./hardwareIds');

const SCAN_SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'
$os = Get-CimInstance Win32_OperatingSystem
$cs = Get-CimInstance Win32_ComputerSystem
$bb = Get-CimInstance Win32_BaseBoard
$cv = Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion'
$drivers = @(Get-CimInstance Win32_PnPSignedDriver | Select-Object DeviceName,DeviceID,DriverVersion,DriverDate,DriverProviderName,InfName,HardwareID,CompatID,DeviceClass,IsSigned,Signer,Manufacturer)
$entities = @(Get-CimInstance Win32_PnPEntity | Select-Object Name,PNPDeviceID,DeviceID,Status,ConfigManagerErrorCode,ErrorDescription,Manufacturer,PNPClass,HardwareID,CompatibleID,Present,Service)
[pscustomobject]@{
  System = [pscustomobject]@{
    Caption = $os.Caption
    Version = $os.Version
    Build = $os.BuildNumber
    DisplayVersion = $cv.DisplayVersion
    ReleaseId = $cv.ReleaseId
    Architecture = $os.OSArchitecture
    Manufacturer = $cs.Manufacturer
    Model = $cs.Model
    SystemSku = $cs.SystemSKUNumber
    BaseBoardProduct = $bb.Product
    BaseBoardManufacturer = $bb.Manufacturer
    MachineName = $env:COMPUTERNAME
  }
  Drivers = $drivers
  Entities = $entities
} | ConvertTo-Json -Depth 5 -Compress
`;

function asArray(value) {
  if (value == null) return [];
  return Array.isArray(value) ? value : [value];
}

function normalizeText(value, fallback = '') {
  if (value == null || value === '') return fallback;
  return String(value).trim() || fallback;
}

function stableDeviceKey(instanceId) {
  return crypto.createHash('sha256').update(String(instanceId || '')).digest('hex').slice(0, 16);
}

function problemLabel(code) {
  const labels = new Map([
    [0, 'Working'],
    [1, 'Not configured correctly'],
    [3, 'Driver corrupted or missing'],
    [9, 'Device could not identify itself'],
    [10, 'Device cannot start'],
    [12, 'Not enough free resources'],
    [14, 'Restart required'],
    [18, 'Reinstall required'],
    [21, 'Windows is removing the device'],
    [22, 'Device is disabled'],
    [24, 'Device is not present or invalid'],
    [28, 'Drivers are not installed'],
    [29, 'Device is disabled in firmware'],
    [31, 'Driver is not working properly'],
    [32, 'Driver service is disabled'],
    [43, 'Device reported failure'],
    [45, 'Device is not currently connected'],
    [52, 'Driver is not digitally signed']
  ]);
  if (code == null) return 'Unknown';
  return labels.get(Number(code)) || `Problem code ${code}`;
}

function titleCaseClass(value) {
  const text = normalizeText(value, 'Unknown');
  if (text === text.toUpperCase()) return text;
  return text.length <= 4 ? text.toUpperCase() : text.charAt(0).toUpperCase() + text.slice(1).toLowerCase();
}

function deriveOsDsaId(host) {
  const caption = normalizeText(host.caption).toLowerCase();
  const arch = normalizeText(host.architecture).toLowerCase().includes('64') ? '64' : '32';
  const displayVersion = normalizeText(host.displayVersion).toLowerCase().replace(/\s+/g, '');
  if (!caption.includes('windows')) return null;
  const major = caption.includes('windows 11') ? 'windows-11' : caption.includes('windows 10') ? 'windows-10' : null;
  if (!major) return null;
  return displayVersion ? `${major}-${displayVersion}-${arch}` : `${major}-${arch}`;
}

function normalizeScan(payload) {
  const rawDrivers = asArray(payload?.Drivers);
  const rawEntities = asArray(payload?.Entities);
  const hostRaw = payload?.System || {};
  const entitiesById = new Map();
  for (const entity of rawEntities) {
    const id = normalizeText(entity.PNPDeviceID || entity.DeviceID);
    if (id) entitiesById.set(id, entity);
  }

  const devices = [];
  const seen = new Set();

  for (const driver of rawDrivers) {
    const instanceId = normalizeText(driver.DeviceID);
    if (!instanceId || seen.has(instanceId)) continue;
    seen.add(instanceId);
    const entity = entitiesById.get(instanceId) || {};
    const problemCode = entity.ConfigManagerErrorCode == null ? null : Number(entity.ConfigManagerErrorCode);
    const hardwareIds = uniqueStrings([entity.HardwareID, driver.HardwareID]);
    const compatibleIds = uniqueStrings([entity.CompatibleID, driver.CompatID]);
    devices.push({
      key: stableDeviceKey(instanceId),
      instanceId,
      deviceName: normalizeText(driver.DeviceName || entity.Name, 'Unknown device'),
      deviceClass: titleCaseClass(driver.DeviceClass || entity.PNPClass),
      manufacturer: normalizeText(driver.Manufacturer || entity.Manufacturer, 'Unknown manufacturer'),
      provider: normalizeText(driver.DriverProviderName, ''),
      driverVersion: normalizeText(driver.DriverVersion, ''),
      driverDate: isoDate(driver.DriverDate),
      infName: normalizeText(driver.InfName, ''),
      signer: normalizeText(driver.Signer, ''),
      isSigned: driver.IsSigned == null ? null : Boolean(driver.IsSigned),
      status: normalizeText(entity.Status, 'Unknown'),
      problemCode,
      problemLabel: problemLabel(problemCode),
      hardwareIds,
      compatibleIds,
      service: normalizeText(entity.Service, ''),
      missingDriver: problemCode === 28
    });
  }

  for (const entity of rawEntities) {
    const instanceId = normalizeText(entity.PNPDeviceID || entity.DeviceID);
    if (!instanceId || seen.has(instanceId)) continue;
    seen.add(instanceId);
    const problemCode = entity.ConfigManagerErrorCode == null ? null : Number(entity.ConfigManagerErrorCode);
    devices.push({
      key: stableDeviceKey(instanceId),
      instanceId,
      deviceName: normalizeText(entity.Name, 'Unknown device'),
      deviceClass: titleCaseClass(entity.PNPClass),
      manufacturer: normalizeText(entity.Manufacturer, 'Unknown manufacturer'),
      provider: '',
      driverVersion: '',
      driverDate: null,
      infName: '',
      signer: '',
      isSigned: null,
      status: normalizeText(entity.Status, 'Unknown'),
      problemCode,
      problemLabel: problemLabel(problemCode),
      hardwareIds: uniqueStrings([entity.HardwareID]),
      compatibleIds: uniqueStrings([entity.CompatibleID]),
      service: normalizeText(entity.Service, ''),
      missingDriver: problemCode === 28
    });
  }

  devices.sort((a, b) => {
    const ap = a.problemCode && a.problemCode !== 0 ? 0 : 1;
    const bp = b.problemCode && b.problemCode !== 0 ? 0 : 1;
    if (ap !== bp) return ap - bp;
    return `${a.deviceClass} ${a.deviceName}`.localeCompare(`${b.deviceClass} ${b.deviceName}`);
  });

  const classes = {};
  let problem = 0;
  let unsigned = 0;
  let withDrivers = 0;
  for (const device of devices) {
    classes[device.deviceClass] = (classes[device.deviceClass] || 0) + 1;
    if (device.problemCode && device.problemCode !== 0) problem += 1;
    if (device.isSigned === false) unsigned += 1;
    if (device.driverVersion) withDrivers += 1;
  }

  const host = {
    manufacturer: normalizeText(hostRaw.Manufacturer, 'Unknown'),
    model: normalizeText(hostRaw.Model, 'Unknown'),
    systemSku: normalizeText(hostRaw.SystemSku, ''),
    baseBoardProduct: normalizeText(hostRaw.BaseBoardProduct, ''),
    baseBoardManufacturer: normalizeText(hostRaw.BaseBoardManufacturer, ''),
    caption: normalizeText(hostRaw.Caption, 'Windows'),
    version: normalizeText(hostRaw.Version, ''),
    build: normalizeText(hostRaw.Build, ''),
    displayVersion: normalizeText(hostRaw.DisplayVersion, ''),
    architecture: normalizeText(hostRaw.Architecture, ''),
    machineName: normalizeText(hostRaw.MachineName, '')
  };
  host.osDsaId = deriveOsDsaId(host);

  const missing = devices.filter(device => device.missingDriver).length;
  const healthScore = Math.max(5, Math.min(100, 100 - problem * 10 - unsigned * 2 - missing * 12));
  const warnings = [];
  if (problem) warnings.push(`${problem} device${problem === 1 ? ' reports' : 's report'} a Windows problem code.`);
  if (unsigned) warnings.push(`${unsigned} driver${unsigned === 1 ? '' : 's'} are not digitally signed.`);
  if (!devices.length) warnings.push('No Plug and Play devices were returned by Windows.');

  return {
    scannedAt: new Date().toISOString(),
    host,
    devices,
    summary: {
      total: devices.length,
      withDrivers,
      problem,
      unsigned,
      classes,
      healthScore
    },
    warnings
  };
}

async function scanSystem() {
  const result = await runPowerShellJson(SCAN_SCRIPT, { timeoutMs: 90000, maxBuffer: 48 * 1024 * 1024 });
  if (!result.json) {
    throw new Error(result.parseError || result.stderr || result.error || 'Unable to scan Windows devices');
  }
  return normalizeScan(result.json);
}

module.exports = { scanSystem, normalizeScan, stableDeviceKey, problemLabel, deriveOsDsaId, asArray };
