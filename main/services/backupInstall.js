const fs = require('node:fs');
const path = require('node:path');
const { execFileAsync, runPowerShell, isElevated, quotePowerShellSingle } = require('./powerShell');

function timestampForPath(date = new Date()) {
  return date.toISOString().replace(/[:.]/g, '-').replace('T', '_').replace('Z', '');
}

function countFilesRecursive(directory, extension) {
  let count = 0;
  const wanted = extension.toLowerCase();
  function visit(current) {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) visit(fullPath);
      else if (entry.isFile() && entry.name.toLowerCase().endsWith(wanted)) count += 1;
    }
  }
  if (fs.existsSync(directory)) visit(directory);
  return count;
}

async function createDriverBackup(baseDirectory, scan = null) {
  if (!baseDirectory || typeof baseDirectory !== 'string') throw new Error('Choose a backup folder first.');
  if (!fs.existsSync(baseDirectory)) throw new Error('The selected backup folder does not exist.');
  const destination = path.join(baseDirectory, `DriverTrove-backup-${timestampForPath()}`);
  fs.mkdirSync(destination, { recursive: false });

  const startedAt = new Date().toISOString();
  const elevated = await isElevated();
  const result = await execFileAsync('pnputil.exe', ['/export-driver', '*', destination], { timeoutMs: 180000, maxBuffer: 16 * 1024 * 1024 });
  const finishedAt = new Date().toISOString();
  const exportedInfCount = countFilesRecursive(destination, '.inf');
  const emptyExport = result.ok && exportedInfCount === 0;
  const backup = {
    id: path.basename(destination),
    path: destination,
    startedAt,
    finishedAt,
    elevated,
    commandSucceeded: result.ok,
    exitCode: result.code,
    exportedInfCount,
    usableForSafeMode: result.ok && exportedInfCount > 0,
    stdout: result.stdout,
    stderr: result.stderr,
    warning: 'Windows exports third-party driver packages only. In-box Windows drivers are not included.',
    scannedDevices: scan ? (scan.devices || []).map(device => ({
      key: device.key,
      instanceId: device.instanceId,
      deviceName: device.deviceName,
      infName: device.infName,
      driverVersion: device.driverVersion,
      driverDate: device.driverDate
    })) : [],
    error: !result.ok
      ? (result.stderr || result.error || result.stdout || 'pnputil export failed')
      : emptyExport
        ? 'No third-party driver packages were exported, so this backup cannot satisfy Safe Mode.'
        : null
  };
  fs.writeFileSync(path.join(destination, 'drivertrove-backup-manifest.json'), `${JSON.stringify(backup, null, 2)}\n`, 'utf8');
  if (!result.ok || emptyExport) throw Object.assign(new Error(backup.error), { backup });
  return backup;
}

function restorePointPowerShellScript(description) {
  return `
$ErrorActionPreference = 'Stop'
try {
  $description = ${quotePowerShellSingle(description)}
  $startedAt = Get-Date
  Checkpoint-Computer -Description $description -RestorePointType 'DEVICE_DRIVER_INSTALL'
  Start-Sleep -Milliseconds 750
  $created = @()
  foreach ($point in @(Get-ComputerRestorePoint -ErrorAction SilentlyContinue)) {
    if ($point.Description -ne $description) { continue }
    try {
      $pointCreatedAt = [System.Management.ManagementDateTimeConverter]::ToDateTime($point.CreationTime)
      if ($pointCreatedAt -ge $startedAt.AddMinutes(-2)) { $created += $point }
    } catch {}
  }
  $match = if ($created.Count -gt 0) { $created[0] } else { $null }
  [pscustomobject]@{
    Success = $true
    Error = $null
    Verified = [bool]$match
    SequenceNumber = if ($match) { $match.SequenceNumber } else { $null }
  } | ConvertTo-Json -Compress
} catch {
  [pscustomobject]@{ Success = $false; Error = $_.Exception.Message; Verified = $false; SequenceNumber = $null } | ConvertTo-Json -Compress
}
`;
}

async function createDriverRestorePoint() {
  if (process.platform !== 'win32') throw new Error('Restore points are only supported on Windows.');
  const description = `DriverTrove driver safety checkpoint ${new Date().toISOString()}`;
  const result = await runPowerShell(restorePointPowerShellScript(description), { timeoutMs: 120000, maxBuffer: 4 * 1024 * 1024 });
  let payload = null;
  try { payload = JSON.parse(result.stdout.trim()); } catch {}
  if (!result.ok || !payload || payload.Success === false) {
    throw new Error(payload?.Error || result.stderr || result.error || 'Windows did not create the restore point or did not return a parseable result. System Restore may be disabled or already used today.');
  }
  return {
    description,
    createdAt: new Date().toISOString(),
    verified: Boolean(payload?.Verified),
    sequenceNumber: payload?.SequenceNumber ?? null,
    note: payload?.Verified
      ? 'The restore point was found in Windows restore-point inventory after creation. Keep the driver export backup as the secondary rollback path.'
      : 'Windows accepted the restore-point command, but the restore point could not be independently verified. Windows limits restore-point frequency; keep the driver export backup as the secondary rollback path.'
  };
}

function validateInfPath(infPath) {
  const text = String(infPath || '').trim();
  if (!text) return { valid: false, reason: 'Choose an INF file first.' };
  if (!path.isAbsolute(text)) return { valid: false, reason: 'The INF path must be absolute.' };
  if (!text.toLowerCase().endsWith('.inf')) return { valid: false, reason: 'Only .inf driver packages can be staged or installed.' };
  if (!fs.existsSync(text)) return { valid: false, reason: 'The INF file does not exist.' };
  return { valid: true, path: text };
}

function recentBackupExists(settings) {
  if (!settings?.lastBackupAt) return false;
  const backupTime = Date.parse(settings.lastBackupAt);
  if (!Number.isFinite(backupTime)) return false;
  if (Date.now() - backupTime >= 24 * 60 * 60 * 1000) return false;
  if (!settings.lastBackupPath || typeof settings.lastBackupPath !== 'string') return false;
  try {
    return fs.existsSync(settings.lastBackupPath) && countFilesRecursive(settings.lastBackupPath, '.inf') > 0;
  } catch {
    return false;
  }
}

async function installInf({ infPath, stageOnly = false, confirmation = '', settings = {} }) {
  const validation = validateInfPath(infPath);
  if (!validation.valid) throw new Error(validation.reason);
  if (confirmation !== 'INSTALL') throw new Error('Type INSTALL to confirm this driver operation.');

  if (settings.safeMode && !recentBackupExists(settings)) {
    throw new Error('Safe Mode requires a successful non-empty driver export backup within the last 24 hours before installing an INF.');
  }

  const elevated = await isElevated();
  const args = ['/add-driver', validation.path];
  if (!stageOnly) args.push('/install');
  const result = await execFileAsync('pnputil.exe', args, { timeoutMs: 180000, maxBuffer: 16 * 1024 * 1024 });
  const output = `${result.stdout}\n${result.stderr}`;
  const installResult = {
    infPath: validation.path,
    stageOnly: Boolean(stageOnly),
    elevated,
    succeeded: result.ok,
    exitCode: result.code,
    stdout: result.stdout,
    stderr: result.stderr,
    rebootRequired: /restart|reboot/i.test(output),
    forced: false,
    safety: 'PnPUtil was invoked without force flags. Windows Plug and Play still decides whether the package is a better match.',
    error: result.ok ? null : (result.stderr || result.error || result.stdout || 'pnputil failed')
  };
  if (!result.ok) throw Object.assign(new Error(installResult.error), { result: installResult });
  return installResult;
}

module.exports = { createDriverBackup, createDriverRestorePoint, installInf, validateInfPath, recentBackupExists, countFilesRecursive, timestampForPath, restorePointPowerShellScript };
