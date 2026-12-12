# DriverTrove renderer/main IPC contract

The preload bridge exposes `window.driverTrove` with these async methods. Every method returns a plain JSON object. Errors use `{ ok:false, error:string, detail?:string }` rather than throwing whenever possible.

- `scanSystem()` -> `{ ok:true, scan:SystemScan }`
- `scanUpdates({ includeWindowsUpdate:boolean })` -> `{ ok:true, result:UpdateScanResult }`
- `scanWindowsUpdates()` -> `{ ok:true, result:WindowsUpdateScanResult }`
- `chooseBackupDirectory()` -> `{ ok:true, canceled:boolean, path?:string }`
- `createBackup()` -> `{ ok:true, backup?:BackupResult }`
- `createRestorePoint()` -> `{ ok:true, restorePoint?:RestorePointResult }`
- `installInf({ infPath:string, stageOnly:boolean, confirmation:string })` -> `{ ok:true, result?:InstallResult }`; Safe Mode requires a non-empty exported backup newer than 24 hours whose INF files still exist at the service-recorded backup path
- `rollbackDriver({ deviceKey:string, confirmation:string })` -> `{ ok:true, result?:RollbackResult }` where confirmation must be `ROLLBACK`
- `chooseInf()` -> `{ ok:true, canceled:boolean, path?:string }`
- `exportReport(format)` where format is `json|csv|html` -> `{ ok:true, canceled?:boolean, path?:string }`
- `openExternal(url)` -> `{ ok:true }` (main validates HTTPS)
- `openCatalogSearch(query)` -> `{ ok:true }`
- `revealPath(path)` -> `{ ok:true }`; main only reveals files under the app-managed `Downloads/DriverTrove` directory and never executes them
- `downloadOffer(offerId)` -> `{ ok:true, result?:DownloadResult }`; every redirect hop is revalidated against the vendor HTTPS allowlist, downloads are capped at 2 GiB and time out after 10 minutes, partial files are deleted on failure, and hash metadata may be bare hex or prefixed as `sha1:`/`sha256:`
- `getSettings()` / `setSettings(patch)` -> settings object / `{ ok:true, settings }`; renderer-writable keys are limited to `safeMode`, `includeMicrosoftDrivers`, `scanOnLaunch`, and `theme` (`dark` or `light`). Backup/restore timestamps and the selected backup directory are service-owned or dialog-owned state.
- `getActivity()` -> `{ ok:true, entries:ActivityEntry[] }`
- `getEnvironment()` -> `{ ok:true, isPackaged:boolean, platform:string, elevated:boolean, versions:object }`

## Core shapes

```ts
type SystemScan = {
  scannedAt: string;
  host: {
    manufacturer:string; model:string; systemSku:string; caption:string;
    version:string; build:string; displayVersion:string; architecture:string;
    osDsaId:string; machineName:string;
  };
  devices: Device[];
  summary: {
    total:number; withDrivers:number; problem:number; unsigned:number;
    classes:Record<string,number>; healthScore:number;
  };
  warnings:string[];
}

type Device = {
  key:string; instanceId:string; deviceName:string; deviceClass:string;
  manufacturer:string; provider:string; driverVersion:string; driverDate:string|null;
  infName:string; signer:string; isSigned:boolean|null; status:string;
  problemCode:number|null; problemLabel:string; hardwareIds:string[]; compatibleIds:string[];
  missingDriver:boolean;
}

type UpdateScanResult = {
  generatedAt:string; offers:DriverOffer[]; notices:string[]; errors:ProviderError[];
  summary:{ total:number; updatesAvailable:number; upToDate:number; reviewRequired:number; highConfidence:number }
}

type DriverOffer = {
  id:string; deviceKey:string|null; deviceName:string; provider:string; sourceKind:string;
  title:string; version:string; displayVersion:string; releaseDate:string|null;
  detailsUrl:string|null; downloadUrl:string|null; hash:string|null; size:string|null;
  channel:string; confidence:number; applicabilityScore:number; whql:boolean|null;
  comparison:'update-available'|'up-to-date'|'older-than-installed'|'unknown';
  installedVersion:string|null; reasons:string[]; warnings:string[];
}

type WindowsUpdateScanResult = { success:boolean; updates:WindowsDriverUpdate[]; error:string|null; scannedAt:string }
```
