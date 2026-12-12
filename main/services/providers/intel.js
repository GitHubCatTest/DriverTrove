const { extractZipText } = require('../zip');
const { compareDottedVersions, compareDates } = require('../versions');
const { hardwareIdMatches, extractPciVendorDevice } = require('../hardwareIds');
const { fetchWithTimeout } = require('../http');

const INTEL_DSA_URL = 'https://dsadata.intel.com/data/en';
const USER_AGENT = 'DriverTrove/0.1 (+https://github.com/DriverTrove)';
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
let memoryCache = null;

function cleanIntelText(value) {
  return String(value || '')
    .replace(/Intel�/g, 'Intel®')
    .replace(/Bluetooth�/g, 'Bluetooth®')
    .replace(/Wi-Fi�/g, 'Wi-Fi®')
    .replace(/Arc�/g, 'Arc™')
    .replace(/Killer�/g, 'Killer™')
    .replace(/Windows�/g, 'Windows®')
    .replace(/\s+/g, ' ')
    .trim();
}

function isIntelDevice(device) {
  const pci = extractPciVendorDevice(device.hardwareIds || []);
  const text = `${device.deviceName} ${device.manufacturer} ${device.provider}`.toLowerCase();
  const ids = (device.hardwareIds || []).join(' ').toUpperCase();
  return pci?.vendorId === '8086' || ids.includes('VID_8087') || text.includes('intel');
}

async function fetchIntelDsa(fetchImpl = fetchWithTimeout) {
  if (memoryCache && Date.now() - memoryCache.fetchedAt < CACHE_TTL_MS) return memoryCache.payload;
  const response = await fetchImpl(INTEL_DSA_URL, { headers: { 'user-agent': USER_AGENT } });
  if (!response.ok) throw new Error(`Intel DSA feed failed with HTTP ${response.status}`);
  const buffer = Buffer.from(await response.arrayBuffer());
  const configurations = JSON.parse(extractZipText(buffer, 'software-configurations.json'));
  const meta = JSON.parse(extractZipText(buffer, 'meta.json'));
  memoryCache = { fetchedAt: Date.now(), payload: { configurations, meta } };
  return memoryCache.payload;
}

function osMatches(requiredOperatingSystems, osDsaId) {
  if (!requiredOperatingSystems || !requiredOperatingSystems.length) return { matched: true, exact: false };
  if (!osDsaId) return { matched: false, exact: false };
  const normalized = requiredOperatingSystems.map(item => String(item).toLowerCase());
  return { matched: normalized.includes(String(osDsaId).toLowerCase()), exact: normalized.includes(String(osDsaId).toLowerCase()) };
}

function compatibleFile(files, osDsaId) {
  if (!Array.isArray(files) || !files.length) return null;
  return files.find(file => osMatches(file.OperatingSystems, osDsaId).matched) || null;
}

function componentMatchesDevice(component, device) {
  if (!component || component.DetectionType !== 'Default') return { matched: false, exactness: 0, matchedValue: null };
  const ids = [...(device.hardwareIds || []), ...(device.compatibleIds || [])];
  let best = { matched: false, exactness: 0, matchedValue: null };
  for (const detectionValue of component.DetectionValues || []) {
    if (hardwareIdMatches(detectionValue, ids)) {
      const specificity = String(detectionValue).includes('SUBSYS_') ? 3 : String(detectionValue).includes('DEV_') || String(detectionValue).includes('PID_') ? 2 : 1;
      if (specificity > best.exactness) best = { matched: true, exactness: specificity, matchedValue: detectionValue };
    }
  }
  return best;
}

function comparison(installedVersion, offeredVersion, installedDate, releaseDate) {
  const versionResult = compareDottedVersions(installedVersion, offeredVersion);
  if (versionResult === 0) return 'up-to-date';
  if (versionResult < 0) return 'update-available';
  if (versionResult > 0) return 'older-than-installed';
  const dateResult = compareDates(installedDate, releaseDate);
  if (dateResult === 0) return 'up-to-date';
  if (dateResult < 0) return 'update-available';
  if (dateResult > 0) return 'older-than-installed';
  return 'unknown';
}

function rankPackage(item, component) {
  const version = component?.Version || item.Version || '';
  return {
    version,
    releaseDate: item.DisplayReleaseDate || null,
    sortVersion: compareDottedVersions(version, version) === null ? '' : version
  };
}

function packageNewer(left, right) {
  const versionCompare = compareDottedVersions(left.version, right.version);
  if (versionCompare != null && versionCompare !== 0) return versionCompare > 0;
  const dateCompare = compareDates(left.releaseDate, right.releaseDate);
  return dateCompare != null ? dateCompare > 0 : false;
}

function buildOffer(device, item, component, file, match, osDsaId) {
  const componentVersion = component.Version || item.Version || '';
  const releaseDate = item.DisplayReleaseDate || null;
  const state = comparison(device.driverVersion, componentVersion, device.driverDate, releaseDate);
  const osExact = osMatches(component.OperatingSystemOverrides || file?.OperatingSystems, osDsaId).exact;
  const specificityScore = match.exactness === 3 ? 92 : match.exactness === 2 ? 84 : 72;
  const applicabilityScore = Math.min(96, specificityScore + (osExact ? 6 : 0));
  const title = cleanIntelText(item.Name);
  return {
    id: `intel:${device.key}:${item.Id}:${component.Category || 'driver'}`,
    deviceKey: device.key,
    deviceName: device.deviceName,
    provider: 'Intel',
    sourceKind: 'component-vendor',
    title,
    version: item.Version || componentVersion,
    displayVersion: componentVersion || item.Version || '',
    releaseDate,
    detailsUrl: item.Url || null,
    downloadUrl: file?.Url || null,
    hash: file?.Hash || null,
    size: file?.Size ? `${Math.round(file.Size / 1024 / 1024)} MB` : null,
    channel: item.IsBeta ? 'beta' : 'stable',
    confidence: applicabilityScore,
    applicabilityScore,
    whql: null,
    comparison: state,
    installedVersion: device.driverVersion || null,
    reasons: [
      `Intel DSA hardware detection matched ${match.matchedValue}`,
      osExact ? `Package lists this Windows release (${osDsaId})` : 'Operating-system applicability is broad or not exact',
      component.Category ? `Component category: ${component.Category}` : 'Component category not specified',
      `Intel feed package ID ${item.Id}`
    ],
    warnings: [
      'Intel warns that PC manufacturers can customize drivers. Prefer an OEM package when one exists for this exact computer.',
      'DriverTrove downloads but does not execute Intel installers automatically.'
    ]
  };
}

function selectBestMatches(scan, configurations) {
  const candidates = new Map();
  const osDsaId = scan.host?.osDsaId;
  for (const device of (scan.devices || []).filter(isIntelDevice)) {
    for (const item of configurations || []) {
      const file = compatibleFile(item.Files, osDsaId);
      if (!file) continue;
      for (const component of item.Components || []) {
        const match = componentMatchesDevice(component, device);
        if (!match.matched) continue;
        const componentOs = osMatches(component.OperatingSystemOverrides || file.OperatingSystems, osDsaId);
        if (!componentOs.matched) continue;
        const rank = rankPackage(item, component);
        const key = `${device.key}:${component.Category || item.GroupId || item.Id}`;
        const existing = candidates.get(key);
        if (!existing || packageNewer(rank, existing.rank) || (packageNewer(existing.rank, rank) === false && match.exactness > existing.match.exactness)) {
          candidates.set(key, { device, item, component, file, match, rank });
        }
      }
    }
  }
  return [...candidates.values()].map(candidate => buildOffer(candidate.device, candidate.item, candidate.component, candidate.file, candidate.match, osDsaId));
}

async function findOffers(scan) {
  const notices = [];
  const errors = [];
  if (!(scan.devices || []).some(isIntelDevice)) return { offers: [], notices, errors };
  if (!scan.host?.osDsaId) {
    return { offers: [], notices: ['Intel provider could not derive a Windows release ID for this machine.'], errors };
  }
  try {
    const { configurations, meta } = await fetchIntelDsa();
    const offers = selectBestMatches(scan, configurations);
    if (!offers.length) notices.push('Intel DSA did not report a currently supported package for the detected Intel hardware IDs.');
    if (meta?.Created) notices.push(`Intel metadata generated ${meta.Created}.`);
    return { offers, notices, errors };
  } catch (error) {
    return { offers: [], notices, errors: [{ provider: 'Intel', deviceName: null, error: error.message }] };
  }
}

module.exports = {
  name: 'intel',
  displayName: 'Intel Driver & Support Assistant feed',
  supports(scan) {
    return (scan.devices || []).some(isIntelDevice);
  },
  findOffers,
  fetchIntelDsa,
  isIntelDevice,
  componentMatchesDevice,
  selectBestMatches,
  comparison,
  cleanIntelText,
  _resetCache() { memoryCache = null; }
};
