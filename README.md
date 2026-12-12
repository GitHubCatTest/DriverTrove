# DriverTrove

**Transparent, verified Windows driver management — without a paywall, download throttling, or an opaque driver database.**

DriverTrove is an open-source Windows desktop app inspired by the useful parts of DriverEasy, but designed around a stricter safety model: it shows the evidence behind every recommendation, never pretends a generic vendor package is automatically correct, never rehosts vendor drivers, and never uses forced driver-install or forced driver-delete operations.

> Status: early open-source MVP. Read-only scanning and update intelligence have been tested on a real Windows 11 machine. Mutating operations (restore points, driver export, INF staging/install, native rollback) are implemented with explicit confirmation and safety gates but should be validated on a disposable test machine before broad release.

## What it does now

### Inventory and diagnosis

- Enumerates Plug and Play devices and signed drivers using Windows CIM/WMI.
- Merges `Win32_PnPSignedDriver` with `Win32_PnPEntity` so problem devices are visible even when they do not have a normal driver record.
- Shows device class, manufacturer, provider, driver version/date, INF name, signer, signature state, Windows problem code, hardware IDs, compatible IDs, and instance ID.
- Highlights problem devices such as Windows problem code 28/31 rather than treating every technically-newer driver as an “update”.
- Exports offline hardware reports as JSON, CSV, or HTML for another machine or a technician.

### Vendor update intelligence

DriverTrove uses layered, source-specific providers. It does **not** redistribute driver binaries.

| Provider | Current support | Confidence model |
|---|---|---|
| Lenovo | Machine-type XML catalogs, descriptor checksum validation, exact hardware-ID scoring, package hashes/sizes | Highest for supported Lenovo systems |
| NVIDIA | NVIDIA product lookup and driver service; exact product/OS matching; WHQL/stable metadata | High for supported GeForce/RTX desktop products |
| Intel | Intel Driver & Support Assistant ZIP/JSON feed; hardware-ID and OS-release matching | High where Intel DSA covers the hardware |
| AMD | Public chipset support page parser for common AM4/AM5 motherboard chipsets | Medium; platform heuristic, not exact hardware-ID matching |
| Realtek | Public PCIe Ethernet package page parser | Medium-low; no exact hardware-ID mapping or automated download because Realtek uses a manual flow |
| Windows Update | Windows Update Agent driver search (`IsInstalled=0 and Type='Driver'`) | Useful Microsoft/WHQL fallback, often without comparable versions |
| Microsoft Update Catalog | First-page exact PCI/USB hardware-ID token searches for high-priority devices | Medium; broader than exact subsystem matching and manual-download only |
| Dell / HP | Host detection and explicit notices | Not yet implemented; no fake results |

Every offer carries:

- source, title, version, release date, details URL, download URL when safely available;
- applicability score and confidence;
- exact reasons for the match;
- warnings about OEM customization or heuristic matching;
- comparison state: `update-available`, `up-to-date`, `older-than-installed`, or `unknown`.

### Safety and recovery

- Create a Windows restore point of type `DEVICE_DRIVER_INSTALL` (explicit user action).
- Export third-party driver packages with `pnputil /export-driver` (explicit user action).
- Stage or install a user-selected INF with PnPUtil **without force flags**.
- Type-to-confirm mutating operations.
- Safe Mode requires a recent successful, non-empty third-party driver export before INF install attempts, and re-checks that the exported INF files still exist. This is a local safety guardrail, not a security boundary against a malicious same-user process.
- Native Windows driver rollback is implemented through the documented `DiRollbackDriver` API, requires typing `ROLLBACK`, and requires a scan from the last 30 minutes.
- Downloads are HTTPS-only, vendor-domain allowlisted at every redirect hop, capped at 2 GiB with a 10-minute timeout, never executed automatically, and hash-verified when catalog metadata provides a usable bare or algorithm-prefixed hash. Offers without catalog hashes are still downloadable only by explicit choice and require manual signature/hash verification before use.

## What DriverTrove deliberately does not do

- It does not use `DIIRFLAG_FORCE_INF`, `INSTALLFLAG_FORCE`, or forced driver deletion.
- It does not claim every newer version is better. Windows Plug and Play ranks drivers by more than version number.
- It does not bypass Realtek’s manual download/captcha flow.
- It does not silently execute vendor installers.
- It does not mirror or bundle NVIDIA, Intel, AMD, Realtek, Dell, HP, Lenovo, or Microsoft driver binaries.
- It does not treat Dell/HP support as implemented when it is not.

This means DriverTrove is intentionally less “one-click” than DriverEasy in places where one-click behavior would be unsafe or legally dubious. The goal is to be more transparent and safer first, then expand coverage without weakening those guarantees.

## Run from source

Requirements:

- Windows 10/11 x64
- Node.js 22+ (developed with Node 25)
- npm

```powershell
git clone <repository-url>
cd drivertrove
npm ci
npm test
npm run check
npm start
```

Useful CLI scan:

```powershell
npm run scan -- --summary
npm run scan -- --updates --summary
npm run scan -- --updates --windows --summary
npm run scan -- --updates --include-microsoft --summary
```

Build a portable Windows executable:

```powershell
npm run dist
```

The unsigned portable executable is written under `dist/`. Unsigned binaries will trigger SmartScreen; a release process should use a properly acquired code-signing certificate rather than asking users to bypass warnings. Read-only inventory/update scanning works as a standard user. Creating restore points, exporting drivers, staging/installing INFs, and rolling back drivers generally require running DriverTrove elevated as an administrator; the Settings page reports the current elevation state.

DriverTrove currently has no runtime npm dependencies in the packaged app (`npm audit --omit=dev` reports zero vulnerabilities). Development-time `npm audit` output can include transitive electron-builder tool-chain advisories; do not “fix” them by forcing incompatible major versions without validating the whole packaging pipeline.

## Architecture

```text
main/
  main.js                  Electron main process and IPC boundary
  preload.js               narrow contextBridge API
  services/
    hardwareScanner.js     Windows CIM/WMI scan and normalization
    updateOrchestrator.js  provider fan-out, dedupe, ranking, summaries
    backupInstall.js       restore points, export, guarded INF operations
    rollback.js            native Windows rollback API bridge
    downloadManager.js     allowlisted/hash-verified metadata downloads
    windowsUpdateProvider.js
    providers/             replaceable vendor adapters
renderer/                  dependency-free desktop UI
cli/scan.js                read-only command-line scan path
tests/                     offline unit tests and fixtures
```

Electron follows the documented main/renderer/preload process model. The renderer has no Node integration; privileged operations cross a narrow IPC surface.

## Data sources and official references

DriverTrove uses or is designed around these documented/vendor-operated sources:

- PnPUtil command syntax: <https://learn.microsoft.com/en-us/windows-hardware/drivers/devtest/pnputil-command-syntax>
- DISM driver servicing: <https://learn.microsoft.com/en-us/windows-hardware/manufacture/desktop/dism-driver-servicing-command-line-options-s14>
- `Win32_PnPSignedDriver`: <https://learn.microsoft.com/en-us/previous-versions/windows/desktop/legacy/aa394354(v=vs.85)>
- `Checkpoint-Computer`: <https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.management/checkpoint-computer>
- `Export-WindowsDriver`: <https://learn.microsoft.com/en-us/powershell/module/dism/export-windowsdriver>
- `DiRollbackDriver`: <https://learn.microsoft.com/en-us/windows/win32/api/newdev/nf-newdev-dirollbackdriver>
- Windows Update Agent `IUpdateSearcher::Search`: <https://learn.microsoft.com/en-us/windows/win32/api/wuapi/nf-wuapi-iupdatesearcher-search>
- Lenovo Update Retriever/catalog ecosystem: <https://www.lenovo.com/us/en/software/update-retriever/>
- Intel Driver & Support Assistant: <https://www.intel.com/content/www/us/en/download/172267/intel-driver-support-assistant.html>
- NVIDIA driver downloads: <https://www.nvidia.com/Download/index.aspx>
- AMD driver support: <https://www.amd.com/en/support/download/drivers.html>
- Realtek downloads: <https://www.realtek.com/Download/Index?lang=en>
- Microsoft Update Catalog: <https://www.catalog.update.microsoft.com/>
- Electron process model: <https://www.electronjs.org/docs/latest/tutorial/process-model>
- Electron IPC/context isolation: <https://www.electronjs.org/docs/latest/tutorial/ipc>

Some vendor endpoints are machine-readable but not formally documented as stable public APIs. Providers therefore treat them as replaceable adapters, cache conservatively, surface errors honestly, and never hide uncertainty.

## Roadmap to broader DriverEasy parity

1. Validate mutating workflows on disposable Windows test machines and images.
2. Implement Dell signed CAB catalog extraction and HP platform/HPIA metadata.
3. Add AMD GPU product matching beyond chipset heuristics.
4. Deepen Microsoft Update Catalog paging/details correlation by exact subsystem ID and product applicability.
5. Add scheduled scans through Task Scheduler with clear opt-in.
6. Add per-device backup/restore mapping and post-operation verification scans.
7. Add signed release artifacts, winget packaging, localization, and accessibility audit automation.
8. Grow a community-reviewable provider/fixture corpus rather than a proprietary opaque database.

## Name and domain status

`OpenDrive` was rejected because it conflicts with an established cloud-storage product, an ASAM registered standard/trademark family, and existing open-source automotive projects.

`DriverTrove` was selected after preliminary public-conflict checks. At the time of the check, direct registry RDAP lookups returned no registration record for:

- `drivertrove.com`
- `drivertrove.dev`
- `drivertrove.app`

That is not legal advice or a trademark clearance opinion. Before buying domains or publishing branded releases, perform formal trademark clearance in the relevant jurisdictions and confirm registrar availability/premium status.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). The most valuable contributions are provider adapters backed by verifiable vendor metadata, offline fixtures, safety review, accessibility testing, and disposable-machine validation reports.

## License

MIT. See [LICENSE](LICENSE).

Vendor drivers remain subject to their own licenses. DriverTrove downloads metadata and user-approved packages from vendor-operated sources; it does not grant any additional rights in those packages.
