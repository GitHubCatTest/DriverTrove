const { compareVersionsPreferVersion } = require('../versions');
const { fetchWithTimeout } = require('../http');

const CATALOG_SEARCH_URL = 'https://www.catalog.update.microsoft.com/Search.aspx';
const CATALOG_DETAILS_URL = 'https://www.catalog.update.microsoft.com/ScopedViewInline.aspx';
const USER_AGENT = 'DriverTrove/0.1 (+https://github.com/DriverTrove)';
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const DEVICE_QUERY_LIMIT = 6;
const SEARCH_DELAY_MS = 175;
const memoryCache = new Map();

function decodeHtmlEntities(value) {
  return String(value || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&nbsp;/g, ' ');
}

function stripHtml(value) {
  return decodeHtmlEntities(String(value || '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function parseCatalogRows(html) {
  const rows = [];
  for (const match of String(html || '').matchAll(/<tr\s+id="([0-9a-f-]{36})_R\d+"[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells = [...match[2].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map(cell => stripHtml(cell[1]));
    if (cells.length < 7) continue;
    const sizeBytesMatch = match[2].match(/originalSize">(\d+)</i);
    const sizeTextMatch = match[2].match(/_size">([^<]+)</i);
    rows.push({
      updateId: match[1],
      title: cells[1] || '',
      products: cells[2] || '',
      classification: cells[3] || '',
      lastUpdatedText: cells[4] || '',
      version: cells[5] || '',
      size: sizeTextMatch ? stripHtml(sizeTextMatch[1]) : null,
      sizeBytes: sizeBytesMatch ? Number(sizeBytesMatch[1]) : null
    });
  }
  return rows.filter(row => row.updateId && row.title && /drivers/i.test(row.classification));
}

function parseCatalogDate(value) {
  const match = String(value || '').match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (!match) return null;
  const month = Number(match[1]);
  const day = Number(match[2]);
  const year = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return new Date(Date.UTC(year, month - 1, day)).toISOString();
}

function catalogQueryForDevice(device) {
  const ids = [...(device.hardwareIds || []), ...(device.compatibleIds || [])].map(String);
  for (const id of ids) {
    const pci = id.match(/VEN_[0-9A-F]{4}&DEV_[0-9A-F]{4}/i);
    if (pci) return { query: pci[0].toUpperCase(), kind: 'pci-device', specificity: 'vendor-device' };
  }
  for (const id of ids) {
    const usb = id.match(/VID_[0-9A-F]{4}&PID_[0-9A-F]{4}/i);
    if (usb) return { query: usb[0].toUpperCase(), kind: 'usb-device', specificity: 'vendor-device' };
  }
  for (const id of ids) {
    const acpi = id.match(/ACPI\\([A-Z0-9_]{4,32})/i);
    if (acpi) return { query: acpi[1].toUpperCase(), kind: 'acpi-device', specificity: 'acpi-device' };
  }
  return null;
}

function deviceCatalogPriority(device) {
  const className = String(device.deviceClass || '').toLowerCase();
  const importantClass = ['display', 'net', 'media', 'bluetooth', 'hdc', 'camera', 'system', 'usb'].includes(className) ? 25 : 0;
  const problem = device.problemCode && device.problemCode !== 0 ? 55 : 0;
  const missing = device.missingDriver ? 45 : 0;
  const thirdParty = device.provider && !/microsoft/i.test(device.provider) ? 20 : 0;
  const signedIn = device.driverVersion ? 8 : 0;
  return problem + missing + importantClass + thirdParty + signedIn;
}

function selectCatalogDevices(scan, limit = DEVICE_QUERY_LIMIT) {
  const selected = [];
  const seenQueries = new Set();
  const candidates = (scan.devices || [])
    .map(device => ({ device, queryInfo: catalogQueryForDevice(device), priority: deviceCatalogPriority(device) }))
    .filter(candidate => candidate.queryInfo && candidate.priority > 0)
    .sort((a, b) => b.priority - a.priority || String(a.device.deviceName).localeCompare(String(b.device.deviceName)));

  for (const candidate of candidates) {
    if (seenQueries.has(candidate.queryInfo.query)) continue;
    seenQueries.add(candidate.queryInfo.query);
    selected.push(candidate);
    if (selected.length >= limit) break;
  }
  return selected;
}

function catalogHostScore(host, row) {
  const products = String(row.products || '').toLowerCase();
  const caption = String(host?.caption || '').toLowerCase();
  let score = 0;
  if (caption.includes('windows 11')) {
    if (products.includes('windows 11')) score += 28;
    else if (products.includes('windows 10')) score += 8;
  } else if (caption.includes('windows 10')) {
    if (products.includes('windows 10')) score += 28;
    else if (products.includes('windows 11')) score -= 10;
  }
  if (products.includes('servicing drivers')) score += 5;
  if (products.includes('upgrade') && products.includes('servicing')) score += 3;
  return score;
}

function chooseBestCatalogRow(rows, host) {
  return rows
    .map(row => ({ row, hostScore: catalogHostScore(host, row), date: parseCatalogDate(row.lastUpdatedText) }))
    .filter(candidate => candidate.hostScore >= 0)
    .sort((a, b) => {
      const versionCompare = compareVersionsPreferVersion(b.row.version, a.row.version, b.date, a.date).result || 0;
      if (versionCompare !== 0) return versionCompare;
      return b.hostScore - a.hostScore;
    })[0] || null;
}

function buildCatalogSearchUrl(query) {
  const url = new URL(CATALOG_SEARCH_URL);
  url.searchParams.set('q', query);
  return url.toString();
}

function buildCatalogDetailsUrl(updateId) {
  const url = new URL(CATALOG_DETAILS_URL);
  url.searchParams.set('updateid', updateId);
  return url.toString();
}

async function fetchCatalogRows(query, fetchImpl = fetchWithTimeout) {
  const cached = memoryCache.get(query);
  if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) return cached.rows;
  const response = await fetchImpl(buildCatalogSearchUrl(query), {
    headers: {
      'user-agent': USER_AGENT,
      'accept-language': 'en-US;q=0.8,en;q=0.6'
    },
    timeoutMs: 30000
  });
  if (!response.ok) throw new Error(`Microsoft Update Catalog search failed with HTTP ${response.status}`);
  const rows = parseCatalogRows(await response.text());
  memoryCache.set(query, { fetchedAt: Date.now(), rows });
  return rows;
}

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function offerFromCatalogRow(device, queryInfo, row, host, hostScore) {
  const releaseDate = parseCatalogDate(row.lastUpdatedText);
  const versionState = compareVersionsPreferVersion(device.driverVersion, row.version, device.driverDate, releaseDate);
  const comparison = versionState.result == null ? 'unknown' : versionState.result === 0 ? 'up-to-date' : versionState.result < 0 ? 'update-available' : 'older-than-installed';
  const applicabilityScore = Math.max(48, Math.min(78, 58 + hostScore + (device.missingDriver ? 4 : 0)));
  return {
    id: `microsoft-catalog:${device.key}:${row.updateId}`,
    deviceKey: device.key,
    deviceName: device.deviceName,
    provider: 'Microsoft Update Catalog',
    sourceKind: 'microsoft-catalog',
    title: row.title,
    version: row.version || '',
    displayVersion: row.version || '',
    releaseDate,
    detailsUrl: buildCatalogDetailsUrl(row.updateId),
    downloadUrl: null,
    hash: null,
    size: row.sizeBytes ? `${Math.round(row.sizeBytes / 1024 / 1024)} MB` : row.size,
    channel: 'microsoft-catalog',
    confidence: applicabilityScore,
    applicabilityScore,
    whql: true,
    comparison,
    installedVersion: device.driverVersion || null,
    reasons: [
      `Catalog search used hardware-ID token ${queryInfo.query}`,
      `Classification: ${row.classification}`,
      `Products: ${row.products}`,
      versionState.basis === 'version' ? 'Driver versions were directly comparable' : versionState.basis === 'date' ? 'Driver dates were used because versions were not comparable' : 'No reliable version comparison was available'
    ],
    warnings: [
      'The Microsoft Update Catalog often uses vendor/device-level hardware IDs rather than exact subsystem IDs. Verify the details page before installing.',
      'DriverTrove does not automate the catalog basket/download flow; use the details link or Windows Update for execution.',
      'A catalog package can be older or broader than the component vendor package even when it is correctly matched to the hardware ID.'
    ]
  };
}

function shouldIncludeCatalogOffer(device, offer) {
  if (offer.comparison !== 'older-than-installed') return true;
  return Boolean(device.missingDriver || (device.problemCode && device.problemCode !== 0));
}

async function findOffers(scan, options = {}) {
  const notices = [];
  const errors = [];
  const offers = [];
  const candidates = selectCatalogDevices(scan, options.deviceLimit || DEVICE_QUERY_LIMIT);
  if (!candidates.length) {
    return { offers, notices: ['No high-priority devices exposed PCI/USB hardware IDs suitable for Microsoft Update Catalog lookup.'], errors };
  }

  let searched = 0;
  for (const candidate of candidates) {
    if (searched > 0) await delay(SEARCH_DELAY_MS);
    searched += 1;
    try {
      const rows = await fetchCatalogRows(candidate.queryInfo.query, options.fetchImpl);
      const best = chooseBestCatalogRow(rows, scan.host);
      if (!best) continue;
      const offer = offerFromCatalogRow(candidate.device, candidate.queryInfo, best.row, scan.host, best.hostScore);
      if (shouldIncludeCatalogOffer(candidate.device, offer)) offers.push(offer);
    } catch (error) {
      errors.push({ provider: 'Microsoft Update Catalog', deviceName: candidate.device.deviceName, error: error.message });
    }
  }

  notices.push(`Microsoft Update Catalog lookup queried ${searched} high-priority hardware IDs and is limited to first-page driver metadata.`);
  if (!offers.length) notices.push('Microsoft Update Catalog did not expose a compatible first-page driver result for the queried hardware IDs.');
  return { offers, notices, errors };
}

module.exports = {
  name: 'microsoft-catalog',
  displayName: 'Microsoft Update Catalog metadata',
  supports(scan) {
    return selectCatalogDevices(scan, 1).length > 0;
  },
  findOffers,
  parseCatalogRows,
  parseCatalogDate,
  catalogQueryForDevice,
  selectCatalogDevices,
  chooseBestCatalogRow,
  catalogHostScore,
  shouldIncludeCatalogOffer,
  buildCatalogSearchUrl,
  buildCatalogDetailsUrl,
  _resetCache() { memoryCache.clear(); }
};
