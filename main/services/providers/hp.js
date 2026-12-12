'use strict';

// HP provider - conservative detection-only implementation.
//
// HP business PCs are serviced through HP Image Assistant (HPIA) reference
// XMLs that are keyed by the platform's SMBIOS platform/board identifier
// (a hexadecimal platform code) combined with the exact Windows release
// (e.g. 22H2/23H2). The system scan does not expose that platform code
// reliably - host.model/systemSku carry marketing names, not the platform
// ID - and guessing the wrong reference file would attribute softpaqs to
// the wrong machine. Rather than fabricating matches, this provider
// detects HP hosts, reports the available clues, and returns a clear
// notice. It never downloads or executes anything.

function isHpHost(host) {
  const manufacturer = String((host && host.manufacturer) || '');
  return /hewlett[\s-]?packard/i.test(manufacturer) || /\bhp\b/i.test(manufacturer) || /^hp inc/i.test(manufacturer);
}

function extractMachineClues(host) {
  const clues = {
    manufacturer: null,
    model: null,
    systemSku: null,
    productLine: null
  };
  if (!host) return clues;
  clues.manufacturer = host.manufacturer || null;
  clues.model = host.model || null;
  clues.systemSku = host.systemSku || null;
  const model = String(host.model || '').trim();
  // HP model strings usually lead with the product line, e.g.
  // "HP EliteBook 840 G8 Notebook PC" or "HP ProDesk 600 G6".
  const lineMatch = model.match(/\b(EliteBook|ProBook|EliteDesk|ProDesk|ZBook|Z\s?series|Elite\s?Dragonfly|Pro x2|Elite x2|OMEN|Pavilion|Envy|Spectre)\b/i);
  if (lineMatch) clues.productLine = lineMatch[1];
  return clues;
}

function supports(scan) {
  return isHpHost(scan && scan.host);
}

async function findOffers(scan) {
  const offers = [];
  const notices = [];
  const errors = [];
  const host = (scan && scan.host) || {};

  if (!isHpHost(host)) {
    notices.push('hp: host manufacturer is not HP; provider skipped');
    return { offers, notices, errors };
  }

  const clues = extractMachineClues(host);
  const parts = [
    'hp: an HP system was detected, but no driver offers were produced.',
    'HP driver applicability depends on HP Image Assistant reference XMLs keyed by the SMBIOS platform identifier plus the exact Windows release; the platform identifier is not available from this scan, and guessing it would risk attributing drivers to the wrong machine.'
  ];
  if (clues.model) parts.push(`Model clue: "${clues.model}".`);
  if (clues.productLine) parts.push(`Detected product line: ${clues.productLine}.`);
  parts.push('Use HP Image Assistant or https://support.hp.com with the exact product number for authoritative results.');
  notices.push(parts.join(' '));
  return { offers, notices, errors };
}

module.exports = {
  name: 'hp',
  displayName: 'HP Image Assistant references (detection-only, platform id unavailable)',
  supports,
  findOffers,
  // Pure helpers exposed for offline unit tests.
  isHpHost,
  extractMachineClues
};
