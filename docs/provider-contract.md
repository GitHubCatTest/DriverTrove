# Provider module contract

Provider modules live in `main/services/providers/` and are CommonJS modules. They must not mutate the system. They only retrieve metadata and normalize it.

A provider exports:

```js
module.exports = {
  name: 'lenovo',
  displayName: 'Lenovo System Update catalog',
  supports(scan) { return boolean; },
  async findOffers(scan, context) { return { offers: [], notices: [], errors: [] }; }
}
```

`context` contains `{ fetchJson, fetchText, fetchBuffer, cacheDir, userAgent }` when available, but providers may use Node's global `fetch` directly. Keep network access HTTPS-only, bounded, cached when reasonable, and never execute/download driver binaries.

Every offer follows `DriverOffer` in `docs/api-contract.md`. Unknown values should be null, not invented. Applicability must be conservative: prefer exact OEM/system match, exact hardware ID including subsystem, exact OS/architecture, WHQL/stable release. Do not mark something `update-available` unless versions are comparable; otherwise use `unknown` and explain.

Utility helpers available from sibling/parent modules:

```js
const { compareDottedVersions, normalizeVersionText } = require('../versions');
const { normalizeHardwareId, hardwareIdMatches } = require('../hardwareIds');
```

Providers must be safe to unit-test offline: expose pure parsing/matching helpers in addition to the network function where practical.
