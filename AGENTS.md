# Agent notes

## Verification commands

- `npm test` — offline unit tests; must pass without network.
- `npm run check` — syntax-checks JavaScript and rejects unsafe forced driver flags.
- `npm run scan -- --summary` — read-only live scan smoke test on Windows.
- `npm run scan -- --updates --summary` — live provider smoke test; network-dependent.
- `npm start` — launches the Electron app.
- `npm run dist` — builds portable Windows executable with electron-builder.

## Safety constraints

Do not add forced driver installation/deletion flags, automatic package execution, hidden reboots, or CAPTCHA bypass. Mutating workflows must remain behind explicit confirmation and should be tested only on disposable machines unless the user explicitly authorizes otherwise.

## Architecture notes

Renderer uses only `window.driverTrove` from `main/preload.js`. Do not expose generic IPC or shell execution. Provider network adapters belong under `main/services/providers` and must be offline-testable.
