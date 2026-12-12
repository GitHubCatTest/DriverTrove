const { runPowerShellJson } = require('./powerShell');
const { isoDate } = require('./versions');

const WINDOWS_UPDATE_DRIVER_SCAN = `
$ErrorActionPreference = 'Stop'
try {
  $session = New-Object -ComObject Microsoft.Update.Session
  $searcher = $session.CreateUpdateSearcher()
  $result = $searcher.Search("IsInstalled=0 and Type='Driver' and IsHidden=0")
  $updates = @()
  for ($i = 0; $i -lt $result.Updates.Count; $i++) {
    $update = $result.Updates.Item($i)
    $categories = @()
    foreach ($category in $update.Categories) { $categories += [pscustomobject]@{ Name = $category.Name; CategoryID = $category.CategoryID } }
    $updates += [pscustomobject]@{
      Title = $update.Title
      Description = $update.Description
      DriverClass = $update.DriverClass
      DriverManufacturer = $update.DriverManufacturer
      DriverModel = $update.DriverModel
      DriverProvider = $update.DriverProvider
      DriverVerDate = $update.DriverVerDate
      UpdateId = $update.Identity.UpdateID
      RevisionNumber = $update.Identity.RevisionNumber
      IsMandatory = $update.IsMandatory
      IsBeta = $update.IsBeta
      RebootRequired = $update.RebootRequired
      EulaAccepted = $update.EulaAccepted
      KbArticleIds = @($update.KBArticleIDs)
      Categories = $categories
      MaxDownloadSize = $update.MaxDownloadSize
    }
  }
  [pscustomobject]@{ Success = $true; Error = $null; Updates = $updates } | ConvertTo-Json -Depth 5 -Compress
} catch {
  [pscustomobject]@{ Success = $false; Error = $_.Exception.Message; Updates = @() } | ConvertTo-Json -Depth 3 -Compress
}
`;

function asArray(value) {
  if (value == null) return [];
  return Array.isArray(value) ? value : [value];
}

function normalizeWindowsUpdate(payload) {
  return {
    success: Boolean(payload?.Success),
    error: payload?.Error || null,
    scannedAt: new Date().toISOString(),
    updates: asArray(payload?.Updates).map(update => ({
      title: String(update.Title || 'Windows Update driver'),
      description: String(update.Description || ''),
      driverClass: update.DriverClass || null,
      manufacturer: update.DriverManufacturer || update.DriverProvider || null,
      model: update.DriverModel || null,
      provider: update.DriverProvider || null,
      driverDate: isoDate(update.DriverVerDate),
      updateId: update.UpdateId || null,
      revisionNumber: update.RevisionNumber || null,
      isMandatory: Boolean(update.IsMandatory),
      isBeta: Boolean(update.IsBeta),
      rebootRequired: Boolean(update.RebootRequired),
      eulaAccepted: Boolean(update.EulaAccepted),
      kbArticleIds: asArray(update.KbArticleIds).map(String),
      categories: asArray(update.Categories).map(category => ({ name: category.Name || '', categoryId: category.CategoryID || '' })),
      maxDownloadSize: Number(update.MaxDownloadSize || 0)
    }))
  };
}

async function scanWindowsDriverUpdates() {
  const result = await runPowerShellJson(WINDOWS_UPDATE_DRIVER_SCAN, { timeoutMs: 180000, maxBuffer: 16 * 1024 * 1024 });
  if (!result.json) {
    return {
      success: false,
      error: result.parseError || result.stderr || result.error || 'Windows Update scan did not return data',
      scannedAt: new Date().toISOString(),
      updates: []
    };
  }
  return normalizeWindowsUpdate(result.json);
}

function windowsUpdatesToOffers(scan, windowsUpdateResult) {
  const offers = [];
  const devices = scan.devices || [];
  for (const update of windowsUpdateResult.updates || []) {
    const haystack = `${update.title} ${update.model || ''}`.toLowerCase();
    const device = devices.find(item => {
      const name = String(item.deviceName || '').toLowerCase();
      return name && haystack.includes(name);
    }) || null;
    offers.push({
      id: `windows-update:${update.updateId || update.title}:${update.revisionNumber || 0}`,
      deviceKey: device?.key || null,
      deviceName: device?.deviceName || update.model || update.title,
      provider: 'Microsoft Windows Update',
      sourceKind: 'windows-update',
      title: update.title,
      version: '',
      displayVersion: '',
      releaseDate: update.driverDate,
      detailsUrl: null,
      downloadUrl: null,
      hash: null,
      size: update.maxDownloadSize ? `${Math.round(update.maxDownloadSize / 1024 / 1024)} MB` : null,
      channel: update.isBeta ? 'beta' : 'windows-update',
      confidence: device ? 78 : 55,
      applicabilityScore: device ? 78 : 50,
      whql: true,
      comparison: 'unknown',
      installedVersion: device?.driverVersion || null,
      reasons: [
        'Offered by the Windows Update Agent driver search',
        device ? `Matched to scanned device “${device.deviceName}”` : 'Could not be confidently matched to a scanned device',
        update.rebootRequired ? 'Windows reports that a reboot will be required' : 'Windows did not report a reboot requirement at scan time'
      ],
      warnings: [
        'DriverTrove reports Windows Update drivers but does not install them; use Windows Update for execution.',
        'Windows Update metadata often omits a directly comparable driver version.'
      ]
    });
  }
  return offers;
}

module.exports = { scanWindowsDriverUpdates, normalizeWindowsUpdate, windowsUpdatesToOffers };
