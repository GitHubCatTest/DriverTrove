'use strict';

// Dell provider - conservative detection-only implementation.
//
// Dell distributes its consumer/commercial PC driver catalog as a
// Microsoft-CAB-compressed XML document (CatalogPC.cab / the "Dell Catalog"
// family hosted on downloads.dell.com). Parsing that catalog requires a CAB
// (MSZIP/LZX) extractor plus a large multi-megabyte XML model that maps
// system IDs, and the per-system applicability rules are non-trivial.
// Rather than guessing, this provider detects Dell hosts, extracts the
// machine clues available in the scan, and returns a clear notice instead
// of fabricated offers. It never downloads or executes anything.

function isDellHost(host) {
  return /dell/i.test(String((host && host.manufacturer) || ''));
}

// On many Dell systems Win32_ComputerSystem.SystemSKUNumber carries the
// service tag, but this is not guaranteed across generations, so it is
// reported as an unverified clue only.
function extractMachineClues(host) {
  const clues = {
    manufacturer: null,
    model: null,
    systemSku: null,
    possibleServiceTag: null,
    machineTypeLike: null
  };
  if (!host) return clues;
  clues.manufacturer = host.manufacturer || null;
  clues.model = host.model || null;
  clues.systemSku = host.systemSku || null;
  const sku = String(host.systemSku || '').trim();
  if (/^[0-9A-Z]{7}$/i.test(sku)) {
    clues.possibleServiceTag = sku.toUpperCase();
  }
  const model = String(host.model || '').trim();
  const modelMatch = model.match(/^([A-Za-z]+\s[\dA-Za-z]+)/);
  if (modelMatch) clues.machineTypeLike = modelMatch[1];
  return clues;
}

function supports(scan) {
  return isDellHost(scan && scan.host);
}

async function findOffers(scan) {
  const offers = [];
  const notices = [];
  const errors = [];
  const host = (scan && scan.host) || {};

  if (!isDellHost(host)) {
    notices.push('dell: host manufacturer is not Dell; provider skipped');
    return { offers, notices, errors };
  }

  const clues = extractMachineClues(host);
  const parts = [
    'dell: Dell systems are detected, but no driver offers were produced.',
    'Dell distributes its PC driver catalog as CAB-compressed XML (CatalogPC.cab and related feeds) that requires cabinet extraction and per-system applicability evaluation; this is not implemented, so no results are fabricated.'
  ];
  if (clues.model) parts.push(`Model clue: "${clues.model}".`);
  if (clues.possibleServiceTag) {
    parts.push(`A possible service tag ("${clues.possibleServiceTag}") was found in the system SKU, but this is unverified and was not used for any lookup.`);
  }
  parts.push('Check https://www.dell.com/support manually for exact-service-tag driver listings.');
  notices.push(parts.join(' '));
  return { offers, notices, errors };
}

module.exports = {
  name: 'dell',
  displayName: 'Dell catalog (detection-only, unsupported feed format)',
  supports,
  findOffers,
  // Pure helpers exposed for offline unit tests.
  isDellHost,
  extractMachineClues
};
