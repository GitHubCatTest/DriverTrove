const { scanWindowsDriverUpdates, windowsUpdatesToOffers } = require('./windowsUpdateProvider');

function tryRequire(modulePath) {
  try {
    return require(modulePath);
  } catch (error) {
    if (error && error.code === 'MODULE_NOT_FOUND') return null;
    throw error;
  }
}

function loadProviders() {
  return [
    tryRequire('./providers/lenovo'),
    tryRequire('./providers/dell'),
    tryRequire('./providers/hp'),
    tryRequire('./providers/nvidia'),
    tryRequire('./providers/amd'),
    tryRequire('./providers/realtek'),
    tryRequire('./providers/intel'),
    tryRequire('./providers/catalog')
  ].filter(Boolean);
}

function dedupeOffers(offers) {
  const seen = new Set();
  const output = [];
  for (const offer of offers) {
    const key = `${offer.sourceKind}:${offer.provider}:${offer.deviceKey || 'system'}:${offer.version || offer.title}`;
    if (seen.has(key)) continue;
    seen.add(key);
    output.push(offer);
  }
  return output;
}

function offerSortWeight(offer) {
  const comparisonWeight = offer.comparison === 'update-available' ? 0 : offer.comparison === 'unknown' ? 1 : offer.comparison === 'up-to-date' ? 2 : 3;
  return [comparisonWeight, -(offer.applicabilityScore || 0), String(offer.deviceName || '')];
}

function summarizeOffers(offers) {
  return {
    total: offers.length,
    updatesAvailable: offers.filter(offer => offer.comparison === 'update-available').length,
    upToDate: offers.filter(offer => offer.comparison === 'up-to-date').length,
    reviewRequired: offers.filter(offer => offer.comparison === 'unknown' || offer.comparison === 'older-than-installed' || (offer.applicabilityScore || 0) < 75).length,
    highConfidence: offers.filter(offer => (offer.applicabilityScore || 0) >= 85).length
  };
}

function isMicrosoftProvidedDevice(device) {
  return /microsoft/i.test(String(device?.provider || ''));
}

function filterScanForVendorMatching(scan, { includeMicrosoftDrivers = true } = {}) {
  if (includeMicrosoftDrivers) return scan;
  return {
    ...scan,
    devices: (scan?.devices || []).filter(device => !isMicrosoftProvidedDevice(device))
  };
}

async function scanUpdates(scan, options = {}) {
  const generatedAt = new Date().toISOString();
  const notices = [];
  const errors = [];
  const offers = [];
  const providers = loadProviders();
  const vendorScan = filterScanForVendorMatching(scan, options);

  const providerRuns = providers.map(async provider => {
    try {
      if (!provider.supports(vendorScan)) return { offers: [], notices: [], errors: [] };
      return await provider.findOffers(vendorScan, {});
    } catch (error) {
      return { offers: [], notices: [], errors: [{ provider: provider.displayName || provider.name || 'unknown', deviceName: null, error: error.message }] };
    }
  });

  const results = await Promise.all(providerRuns);
  for (const result of results) {
    offers.push(...(result.offers || []));
    notices.push(...(result.notices || []));
    errors.push(...(result.errors || []));
  }

  if (options.includeWindowsUpdate) {
    const windowsResult = await scanWindowsDriverUpdates();
    if (!windowsResult.success) errors.push({ provider: 'Microsoft Windows Update', deviceName: null, error: windowsResult.error || 'Scan failed' });
    offers.push(...windowsUpdatesToOffers(scan, windowsResult));
  }

  const deduped = dedupeOffers(offers).sort((a, b) => {
    const aa = offerSortWeight(a);
    const bb = offerSortWeight(b);
    if (aa[0] !== bb[0]) return aa[0] - bb[0];
    if (aa[1] !== bb[1]) return aa[1] - bb[1];
    return aa[2].localeCompare(bb[2]);
  });

  return {
    generatedAt,
    offers: deduped,
    notices,
    errors,
    summary: summarizeOffers(deduped)
  };
}

module.exports = { scanUpdates, summarizeOffers, dedupeOffers, loadProviders, filterScanForVendorMatching, isMicrosoftProvidedDevice };
