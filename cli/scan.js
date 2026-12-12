#!/usr/bin/env node
const { scanSystem } = require('../main/services/hardwareScanner');
const { scanUpdates } = require('../main/services/updateOrchestrator');
const { scanWindowsDriverUpdates } = require('../main/services/windowsUpdateProvider');

async function main() {
  const args = new Set(process.argv.slice(2));
  const scan = await scanSystem();
  const output = { scan };

  if (args.has('--updates')) {
    output.updates = await scanUpdates(scan, {
      includeWindowsUpdate: args.has('--windows'),
      includeMicrosoftDrivers: args.has('--include-microsoft')
    });
  } else if (args.has('--windows')) {
    output.windowsUpdate = await scanWindowsDriverUpdates();
  }

  if (args.has('--summary')) {
    console.log(JSON.stringify({
      scannedAt: scan.scannedAt,
      host: scan.host,
      summary: scan.summary,
      warnings: scan.warnings,
      updates: output.updates?.summary,
      providerErrors: output.updates?.errors || []
    }, null, 2));
  } else {
    console.log(JSON.stringify(output, null, 2));
  }
}

main().catch(error => {
  console.error(error?.stack || error?.message || String(error));
  process.exitCode = 1;
});
