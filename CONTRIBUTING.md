# Contributing to DriverTrove

Thank you for helping build a transparent driver manager.

## Ground rules

1. **Safety beats convenience.** Never introduce forced INF installation, forced driver deletion, hidden package execution, or automatic reboots.
2. **Evidence beats version noise.** Every update claim needs reasons: hardware IDs, OS applicability, package channel, and comparison method.
3. **Do not redistribute vendor binaries.** Metadata providers may link to vendor-operated HTTPS downloads, but the repository must not contain driver executables or extracted driver packages.
4. **Do not bypass access controls.** No CAPTCHA bypass, anti-bot evasion, credentialed endpoint use, or license removal.
5. **Keep renderer privileges small.** The renderer must not receive raw shell access or unrestricted IPC.

## Development setup

```powershell
npm ci
npm test
npm run check
npm start
```

Before opening a pull request:

```powershell
npm test
npm run check
```

If you touch provider network code, add or update offline fixtures and tests. Live endpoints can change; tests must not depend on the network.

## Provider contribution checklist

A provider should:

- identify exactly which systems/devices it supports;
- use HTTPS vendor-operated metadata sources;
- cache or throttle requests where practical;
- validate catalog signatures/hashes when available;
- distinguish exact hardware-ID matches from heuristic matches;
- never invent version, WHQL, hash, or applicability data;
- return `comparison: "unknown"` when versions are not comparable;
- expose pure parsing/matching functions for offline tests;
- never execute downloaded packages.

## Mutating-operation review

Changes to backup, restore point, INF staging/install, rollback, deletion, or reboot behavior require extra scrutiny. Describe:

- exact commands/APIs used;
- why they cannot force a lower-ranked or incorrect driver;
- what confirmation is required;
- how a user reverses the operation;
- what was tested on a disposable machine and what remains untested.
