const { runPowerShellJson, isElevated } = require('./powerShell');

function validateInstanceId(value) {
  const text = String(value || '').trim();
  if (!text || text.length > 320) return { valid: false, reason: 'The device instance ID is missing or too long.' };
  if (/[\u0000-\u001f\u007f]/.test(text)) return { valid: false, reason: 'The device instance ID contains control characters.' };
  return { valid: true, instanceId: text };
}

function rollbackPowerShellScript(instanceId) {
  const encoded = Buffer.from(instanceId, 'utf8').toString('base64');
  return `
$ErrorActionPreference = 'Stop'
$instanceId = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${encoded}'))
$source = @'
using System;
using System.Runtime.InteropServices;

public static class DriverRollbackNative {
  public const uint DIGCF_PRESENT = 0x00000002;
  public const uint DIGCF_ALLCLASSES = 0x00000004;
  public const uint DIGCF_DEVICEINTERFACE = 0x00000010;
  public const uint ROLLBACK_FLAG_NO_UI = 0x00000001;

  [StructLayout(LayoutKind.Sequential)]
  public struct SP_DEVINFO_DATA {
    public int cbSize;
    public Guid ClassGuid;
    public uint DevInst;
    public IntPtr Reserved;
  }

  [DllImport("setupapi.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  public static extern IntPtr SetupDiGetClassDevsW(IntPtr ClassGuid, string Enumerator, IntPtr hwndParent, uint Flags);

  [DllImport("setupapi.dll", SetLastError = true)]
  [return: MarshalAs(UnmanagedType.Bool)]
  public static extern bool SetupDiEnumDeviceInfo(IntPtr DeviceInfoSet, uint MemberIndex, ref SP_DEVINFO_DATA DeviceInfoData);

  [DllImport("setupapi.dll", SetLastError = true)]
  [return: MarshalAs(UnmanagedType.Bool)]
  public static extern bool SetupDiDestroyDeviceInfoList(IntPtr DeviceInfoSet);

  [DllImport("newdev.dll", SetLastError = true)]
  [return: MarshalAs(UnmanagedType.Bool)]
  public static extern bool DiRollbackDriver(IntPtr DeviceInfoSet, ref SP_DEVINFO_DATA DeviceInfoData, IntPtr hwndParent, uint Flags, out bool NeedReboot);
}
'@
try {
  Add-Type -TypeDefinition $source -ErrorAction Stop
  $set = [DriverRollbackNative]::SetupDiGetClassDevsW([IntPtr]::Zero, $instanceId, [IntPtr]::Zero, [DriverRollbackNative]::DIGCF_PRESENT -bor [DriverRollbackNative]::DIGCF_ALLCLASSES -bor [DriverRollbackNative]::DIGCF_DEVICEINTERFACE)
  if ($set -eq [IntPtr]::Zero -or $set.ToInt64() -eq -1) { throw "SetupDiGetClassDevs failed with Win32 error $([Runtime.InteropServices.Marshal]::GetLastWin32Error())" }
  try {
    $data = New-Object DriverRollbackNative+SP_DEVINFO_DATA
    $data.cbSize = [Runtime.InteropServices.Marshal]::SizeOf([type][DriverRollbackNative+SP_DEVINFO_DATA])
    if (-not [DriverRollbackNative]::SetupDiEnumDeviceInfo($set, 0, [ref]$data)) { throw "The device was not found in the rollback device set (Win32 error $([Runtime.InteropServices.Marshal]::GetLastWin32Error()))." }
    $needReboot = $false
    if ([DriverRollbackNative]::DiRollbackDriver($set, [ref]$data, [IntPtr]::Zero, [DriverRollbackNative]::ROLLBACK_FLAG_NO_UI, [ref]$needReboot)) {
      [pscustomobject]@{ Success = $true; NeedReboot = [bool]$needReboot; Error = $null; Win32Error = 0 } | ConvertTo-Json -Compress
    } else {
      $win32 = [Runtime.InteropServices.Marshal]::GetLastWin32Error()
      [pscustomobject]@{ Success = $false; NeedReboot = [bool]$needReboot; Error = "DiRollbackDriver failed with Win32 error $win32"; Win32Error = $win32 } | ConvertTo-Json -Compress
    }
  } finally {
    [void][DriverRollbackNative]::SetupDiDestroyDeviceInfoList($set)
  }
} catch {
  [pscustomobject]@{ Success = $false; NeedReboot = $false; Error = $_.Exception.Message; Win32Error = -1 } | ConvertTo-Json -Compress
}
`;
}

async function rollbackDeviceDriver({ instanceId, deviceName = '', confirmation = '' }) {
  if (confirmation !== 'ROLLBACK') throw new Error('Type ROLLBACK to confirm driver rollback.');
  const validation = validateInstanceId(instanceId);
  if (!validation.valid) throw new Error(validation.reason);
  const elevated = await isElevated();
  const result = await runPowerShellJson(rollbackPowerShellScript(validation.instanceId), { timeoutMs: 120000, maxBuffer: 4 * 1024 * 1024 });
  const payload = result.json;
  const rollback = {
    instanceId: validation.instanceId,
    deviceName,
    elevated,
    attemptedAt: new Date().toISOString(),
    succeeded: Boolean(payload?.Success),
    needReboot: Boolean(payload?.NeedReboot),
    win32Error: payload?.Win32Error ?? null,
    error: payload?.Success ? null : (payload?.Error || result.parseError || result.stderr || result.error || 'Rollback failed'),
    safety: 'Windows DiRollbackDriver installs at most one backup driver package and may remove the replaced package when it is no longer used.'
  };
  if (!rollback.succeeded) throw Object.assign(new Error(rollback.error), { result: rollback });
  return rollback;
}

module.exports = { rollbackDeviceDriver, rollbackPowerShellScript, validateInstanceId };
