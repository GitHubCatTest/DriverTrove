'use strict';

// Lenovo System Update machine-type catalog provider (read-only, metadata only).
//
// Lenovo publishes per-machine-type catalogs at
//   https://download.lenovo.com/catalog/{MTM}_{os}.xml
// where MTM is the 4-character machine type (e.g. "20KH") and os is
// "win10" or "win11". The catalog lists package descriptor XML locations
// plus a SHA-256 checksum for each descriptor. Each descriptor XML carries
// the driver version, release date, applicability rules (OS tokens, CPU
// address width, PnP hardware IDs) and installer file metadata including a
// SHA-256 hash and byte size. This provider only ever downloads those two
// levels of small XML documents - never driver binaries.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const {
  compareVersionsPreferVersion,
  normalizeVersionText,
  isoDate
} = require('../versions');
const { normalizeHardwareId } = require('../hardwareIds');

const CATALOG_BASE = 'https://download.lenovo.com/catalog';
const MAX_XML_BYTES = 4 * 1024 * 1024;
const MAX_PACKAGES = 150;
const FETCH_TIMEOUT_MS = 12000;
const CONCURRENCY = 6;
const CACHE_TTL_MS = 12 * 60 * 60 * 1000;

// ---------------------------------------------------------------------------
// Minimal dependency-free XML parsing helpers (tolerant, not spec-complete).
// Produces nodes of shape { name, attributes, children, text } where text is
// the concatenation of direct text/CDATA content.
// ---------------------------------------------------------------------------

function decodeEntities(value) {
  return String(value)
    .replace(/&#x([0-9a-fA-F]+);/g, (m, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (m, dec) => String.fromCodePoint(Number.parseInt(dec, 10)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function parseAttributes(source) {
  const attributes = {};
  const pattern = /([A-Za-z_][\w.:-]*)\s*=\s*("([^"]*)"|'([^']*)')/g;
  let match;
  while ((match = pattern.exec(source)) !== null) {
    attributes[match[1]] = decodeEntities(match[3] != null ? match[3] : match[4]);
  }
  return attributes;
}

function parseXml(input) {
  let text = String(input == null ? '' : input);
  if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
  const document = { name: '#document', attributes: {}, children: [], text: '' };
  const stack = [document];
  const top = () => stack[stack.length - 1];
  let index = 0;

  while (index < text.length) {
    const lt = text.indexOf('<', index);
    if (lt === -1) {
      top().text += decodeEntities(text.slice(index));
      break;
    }
    if (lt > index) {
      top().text += decodeEntities(text.slice(index, lt));
      index = lt;
    }
    if (text.startsWith('<!--', lt)) {
      const end = text.indexOf('-->', lt + 4);
      index = end === -1 ? text.length : end + 3;
    } else if (text.startsWith('<![CDATA[', lt)) {
      const end = text.indexOf(']]>', lt + 9);
      const cdata = end === -1 ? text.slice(lt + 9) : text.slice(lt + 9, end);
      top().text += cdata; // CDATA is literal text, no entity decoding
      index = end === -1 ? text.length : end + 3;
    } else if (text.startsWith('<?', lt)) {
      const end = text.indexOf('?>', lt + 2);
      index = end === -1 ? text.length : end + 2;
    } else if (text.startsWith('<!', lt)) {
      const end = text.indexOf('>', lt + 2);
      index = end === -1 ? text.length : end + 1;
    } else if (text.startsWith('</', lt)) {
      const end = text.indexOf('>', lt + 2);
      const closingName = text.slice(lt + 2, end === -1 ? text.length : end).trim();
      if (stack.length > 1) {
        const node = stack.pop();
        if (closingName && node.name !== closingName) {
          // Tolerant of mismatched tags; keep parsing rather than throwing.
          node.text += '';
        }
      }
      index = end === -1 ? text.length : end + 1;
    } else {
      const end = text.indexOf('>', lt + 1);
      if (end === -1) break;
      let inner = text.slice(lt + 1, end);
      let selfClosing = false;
      if (inner.endsWith('/')) {
        selfClosing = true;
        inner = inner.slice(0, -1);
      }
      const nameMatch = inner.match(/^\s*([^\s/>]+)/);
      if (!nameMatch) {
        index = end + 1;
        continue;
      }
      const node = {
        name: nameMatch[1],
        attributes: parseAttributes(inner.slice(nameMatch[0].length)),
        children: [],
        text: ''
      };
      top().children.push(node);
      if (!selfClosing) stack.push(node);
      index = end + 1;
    }
  }
  return document;
}

function firstElement(node, name) {
  if (!node) return null;
  return (node.children || []).find(child => child.name === name) || null;
}

function childElements(node, name) {
  if (!node) return [];
  return (node.children || []).filter(child => child.name === name);
}

function elementText(node) {
  return node ? node.text.trim() : '';
}

function childText(node, name) {
  return elementText(firstElement(node, name));
}

function firstElementDeep(node, name) {
  if (!node) return null;
  for (const child of node.children || []) {
    if (child.name === name) return child;
    const nested = firstElementDeep(child, name);
    if (nested) return nested;
  }
  return null;
}

function collectTextDeep(node, name, output = []) {
  if (!node) return output;
  for (const child of node.children || []) {
    if (child.name === name) {
      const text = elementText(child);
      if (text) output.push(text);
    }
    collectTextDeep(child, name, output);
  }
  return output;
}

function firstDocumentElement(document) {
  return (document.children || []).find(child => child.name !== '#document') || null;
}

// ---------------------------------------------------------------------------
// Host clue extraction
// ---------------------------------------------------------------------------

// Lenovo SMBIOS SystemSKU commonly looks like
// "LENOVO_MT_20KH_BU_Think_FM_ThinkPad X1 Carbon 6th" while the model field
// is often the machine-type-model string itself ("20KGS0DV01"). The catalog
// only needs the leading 4-character machine type.
function extractMachineType(host) {
  const clues = [];
  if (!host) return { machineType: null, clues, source: null };
  const sku = String(host.systemSku || '').trim();
  const model = String(host.model || '').trim();
  const caption = String(host.caption || '').trim();
  if (sku) clues.push(`systemSku=${sku}`);
  if (model) clues.push(`model=${model}`);
  if (caption) clues.push(`caption=${caption}`);

  const skuMatch = sku.match(/LENOVO_MT_([0-9A-Z]{4})/i);
  if (skuMatch) {
    return { machineType: skuMatch[1].toUpperCase(), clues, source: 'systemSku' };
  }
  // Model/SKU that starts with a machine-type-model string: the first four
  // characters are the machine type (first two are digits, e.g. 20KH, 21CB).
  for (const [value, source] of [[model, 'model'], [sku, 'systemSku'], [caption, 'caption']]) {
    const mtmMatch = value.match(/\b(\d{2}[0-9A-Z]{2})[0-9A-Z]{3,6}\b/i);
    if (mtmMatch) {
      return { machineType: mtmMatch[1].toUpperCase(), clues, source };
    }
  }
  return { machineType: null, clues, source: null };
}

// Lenovo publishes catalogs per OS family ("win10", "win11"). Derive the
// family from the NT build number; anything older is out of conservative
// scope and returns null so the caller can emit a notice instead of guessing.
function deriveOsFamily(host) {
  if (!host) return null;
  const build = Number.parseInt(host.build, 10);
  if (Number.isFinite(build)) {
    if (build >= 22000) return 'win11';
    if (build >= 10240) return 'win10';
    return null;
  }
  const display = String(host.displayVersion || host.version || '');
  if (/11/i.test(display) && Number.isFinite(build) === false) return null;
  return null;
}

function catalogUrlFor(machineType, osFamily) {
  return `${CATALOG_BASE}/${machineType}_${osFamily}.xml`;
}

function isLenovoHost(host) {
  return /lenovo/i.test(String((host && host.manufacturer) || ''));
}

// ---------------------------------------------------------------------------
// Catalog + package descriptor parsing (pure, offline-testable)
// ---------------------------------------------------------------------------

function parseCatalogXml(xml) {
  const document = parseXml(xml);
  const root = firstDocumentElement(document);
  if (!root || root.name !== 'packages') {
    throw new Error('unexpected Lenovo catalog XML shape: missing <packages> root');
  }
  const entries = [];
  for (const pkg of childElements(root, 'package')) {
    const location = childText(pkg, 'location');
    if (!location) continue;
    const checksumEl = firstElement(pkg, 'checksum');
    entries.push({
      location,
      category: childText(pkg, 'category') || null,
      checksumType: checksumEl ? (checksumEl.attributes.type || '').toLowerCase() || null : null,
      checksum: checksumEl ? elementText(checksumEl).toLowerCase() : null
    });
  }
  return {
    count: Number.parseInt(root.attributes.count, 10) || entries.length,
    entries
  };
}

function uniquePush(list, value) {
  const normalized = normalizeHardwareId(value);
  if (!normalized) return;
  if (!list.some(item => normalizeHardwareId(item) === normalized)) list.push(value);
}

function parsePackageDescriptor(xml) {
  const document = parseXml(xml);
  const root = firstDocumentElement(document);
  if (!root || root.name !== 'Package') {
    throw new Error('unexpected Lenovo package descriptor: missing <Package> root');
  }

  // Title: <Title default="EN"><Desc id="EN">...</Desc></Title>
  let title = null;
  const titleEl = firstElement(root, 'Title');
  if (titleEl) {
    const descs = childElements(titleEl, 'Desc');
    const preferred = descs.find(d => /^en/i.test(d.attributes.id || '')) || descs[0];
    title = preferred ? elementText(preferred) : elementText(titleEl) || null;
  }

  // Applicability hardware IDs come from <Dependencies> (_PnPID entries,
  // possibly nested inside And/Or) and <DetectVersion>/<DetectInstall>.
  const dependenciesEl = firstElement(root, 'Dependencies');
  const dependencyPnpIds = collectTextDeep(dependenciesEl, '_PnPID');
  const osTokens = collectTextDeep(dependenciesEl, 'OS');
  const addressWidths = collectTextDeep(dependenciesEl, 'AddressWidth')
    .map(value => Number.parseInt(value, 10))
    .filter(Number.isFinite);

  const pnpIds = [];
  for (const id of dependencyPnpIds) uniquePush(pnpIds, id);
  const detectVersionEl = firstElement(root, 'DetectVersion');
  for (const id of collectTextDeep(detectVersionEl, '_PnPID')) uniquePush(pnpIds, id);

  // <DetectInstall><_Driver><HardwareID>..</HardwareID><Version>..^</Version>
  const detectInstallEl = firstElementDeep(root, 'DetectInstall');
  const detectHardwareIds = collectTextDeep(detectInstallEl, 'HardwareID');
  for (const id of detectHardwareIds) uniquePush(pnpIds, id);
  const driverEl = firstElementDeep(detectInstallEl, '_Driver');
  const detectVersion = driverEl ? normalizeVersionText(childText(driverEl, 'Version').replace(/\^+$/, '')) : null;
  const detectDate = driverEl ? childText(driverEl, 'Date') || null : null;

  // Files: installer + readme metadata. CRC is a SHA-256 hex digest despite
  // the element name.
  const filesEl = firstElement(root, 'Files');
  let installer = null;
  let readme = null;
  if (filesEl) {
    const installerFile = firstElementDeep(firstElement(filesEl, 'Installer'), 'File');
    if (installerFile) {
      installer = {
        name: childText(installerFile, 'Name') || null,
        sha256: (childText(installerFile, 'CRC') || '').toLowerCase() || null,
        size: Number.parseInt(childText(installerFile, 'Size'), 10) || null
      };
    }
    const readmeFile = firstElementDeep(firstElement(filesEl, 'Readme'), 'File');
    if (readmeFile) readme = { name: childText(readmeFile, 'Name') || null };
  }

  return {
    id: root.attributes.id || null,
    name: root.attributes.name || null,
    version: normalizeVersionText(root.attributes.version || detectVersion) || null,
    hidden: /true/i.test(root.attributes.hide || ''),
    title,
    vendor: childText(root, 'Vendor') || null,
    releaseDate: childText(root, 'ReleaseDate') || null,
    rebootType: (firstElement(root, 'Reboot') || {}).attributes
      ? (firstElement(root, 'Reboot').attributes.type || null) : null,
    severityType: (firstElement(root, 'Severity') || {}).attributes
      ? (firstElement(root, 'Severity').attributes.type || null) : null,
    osTokens,
    addressWidths,
    pnpIds,
    detectInstall: { version: detectVersion, date: detectDate, hardwareIds: detectHardwareIds },
    installer,
    readme
  };
}

// ---------------------------------------------------------------------------
// Hardware ID matching + conservative applicability scoring
// ---------------------------------------------------------------------------

function extractVenDevSubsys(id) {
  const normalized = normalizeHardwareId(id);
  const ven = normalized.match(/VEN_([0-9A-F]{4})/);
  const dev = normalized.match(/DEV_([0-9A-F]{4})/);
  const subsys = normalized.match(/SUBSYS_([0-9A-F]{8})/);
  if (!ven || !dev) return null;
  return {
    vendor: ven[1],
    device: dev[1],
    subsystem: subsys ? subsys[1] : null
  };
}

// Classify how well a catalog PnP ID matches one device hardware/compatible
// ID. Returns null when there is positive evidence of a mismatch (different
// device or different subsystem).
function classifyIdMatch(pnpId, deviceId) {
  const needle = normalizeHardwareId(pnpId);
  const haystack = normalizeHardwareId(deviceId);
  if (!needle || !haystack) return null;
  if (needle === haystack) return { tier: 'exact', score: 0.98 };

  const a = extractVenDevSubsys(needle);
  const b = extractVenDevSubsys(haystack);
  if (a && b) {
    if (a.vendor !== b.vendor || a.device !== b.device) return null;
    if (a.subsystem && b.subsystem) {
      if (a.subsystem !== b.subsystem) return null;
      return { tier: 'subsystem-exact', score: 0.95 };
    }
    // Same PCI vendor/device but subsystem unknown on one side: plausible
    // match, deliberately scored lower.
    return { tier: 'vendor-device', score: 0.7 };
  }
  if (a && !b) return null;

  // Non-PCI style IDs (ACPI, USB-less, etc.): fall back to containment.
  const stripPrefix = value => value.replace(/^(PCI|USB|HID|ACPI|HDAUDIO|INTELAUDIO|SWD|ROOT)\\/, '');
  const compactNeedle = stripPrefix(needle);
  const compactHaystack = stripPrefix(haystack);
  if (compactNeedle === compactHaystack) return { tier: 'exact', score: 0.95 };
  if (compactHaystack.includes(compactNeedle) || compactNeedle.includes(compactHaystack)) {
    return { tier: 'partial', score: 0.5 };
  }
  return null;
}

// Best match of a package against a single device. Exact hardware IDs count
// full score; compatible-ID-only matches are discounted.
function matchPackageToDevice(pnpIds, device) {
  if (!device || !Array.isArray(pnpIds) || pnpIds.length === 0) return null;
  const hardwareIds = Array.isArray(device.hardwareIds) ? device.hardwareIds : [];
  const compatibleIds = Array.isArray(device.compatibleIds) ? device.compatibleIds : [];
  let best = null;
  const consider = (pnpId, deviceId, isCompatible) => {
    const classified = classifyIdMatch(pnpId, deviceId);
    if (!classified) return;
    const score = isCompatible ? classified.score * 0.8 : classified.score;
    if (!best || score > best.score) {
      best = {
        score: Math.round(score * 1000) / 1000,
        tier: classified.tier,
        pnpId,
        deviceId,
        viaCompatibleId: isCompatible
      };
    }
  };
  for (const pnpId of pnpIds) {
    for (const deviceId of hardwareIds) consider(pnpId, deviceId, false);
    for (const deviceId of compatibleIds) consider(pnpId, deviceId, true);
  }
  return best;
}

function osMatches(osTokens, osFamily) {
  if (!osTokens || osTokens.length === 0) return { matched: null, reason: 'package declares no OS applicability tokens' };
  if (!osFamily) return { matched: null, reason: 'host OS family could not be determined' };
  const family = osFamily.replace(/^win/i, 'WIN');
  const matches = osTokens.some(token => {
    const normalized = String(token).trim().toUpperCase();
    // Tokens look like WIN10, WIN10.*, WIN10-PRO, WIN11-ENT.* - the family
    // prefix before any dash or dot is what we compare conservatively.
    const base = normalized.split(/[.-]/)[0];
    return base === family;
  });
  return {
    matched: matches,
    reason: matches ? `OS family ${family} listed in package applicability` : `package OS tokens (${osTokens.slice(0, 4).join(', ')}) do not include ${family}`
  };
}

function archMatches(addressWidths, architecture) {
  if (!addressWidths || addressWidths.length === 0) return { matched: null, reason: 'package declares no CPU address width' };
  const hostWidth = /64/.test(String(architecture || '')) ? 64 : (/86|32/.test(String(architecture || '')) ? 32 : null);
  if (!hostWidth) return { matched: null, reason: 'host architecture could not be determined' };
  const matches = addressWidths.includes(hostWidth);
  return {
    matched: matches,
    reason: matches ? `${hostWidth}-bit architecture matches package applicability` : `package requires ${addressWidths.join('/')} bit, host is ${hostWidth} bit`
  };
}

function compareOfferVersions(device, pkg) {
  const installedVersion = device.driverVersion || null;
  const offeredVersion = pkg.version || (pkg.detectInstall && pkg.detectInstall.version) || null;
  if (!offeredVersion) {
    return { comparison: 'unknown', basis: 'none', installedVersion, offeredVersion: null, reason: 'package does not declare a version' };
  }
  const offeredDate = pkg.releaseDate || null;
  const { result, basis } = compareVersionsPreferVersion(
    installedVersion,
    offeredVersion,
    device.driverDate || null,
    offeredDate
  );
  if (result === null) {
    return {
      comparison: 'unknown',
      basis,
      installedVersion,
      offeredVersion,
      reason: 'installed and offered versions/dates are not comparable'
    };
  }
  const comparison = result < 0 ? 'update-available' : result > 0 ? 'older-than-installed' : 'up-to-date';
  return {
    comparison,
    basis,
    installedVersion,
    offeredVersion,
    reason: basis === 'version'
      ? `compared dotted versions (installed ${installedVersion} vs offered ${offeredVersion})`
      : `compared driver dates (basis: ${basis})`
  };
}

function resolvePackageFileUrl(descriptorLocation, fileName) {
  if (!descriptorLocation || !fileName) return null;
  if (!/^https:\/\//i.test(descriptorLocation)) return null;
  try {
    const url = new URL(descriptorLocation);
    url.pathname = url.pathname.replace(/[^/]*$/, fileName);
    return url.toString();
  } catch {
    return null;
  }
}

function buildOffer(pkg, device, match, context) {
  const reasons = [];
  const warnings = [];
  const descriptorUrl = context.descriptorLocation || null;

  reasons.push(`exact OEM catalog match for machine type ${context.machineType} (${context.osFamily})`);
  reasons.push(match.viaCompatibleId
    ? `hardware ID match via compatible ID (${match.tier}): ${match.pnpId}`
    : `hardware ID match (${match.tier}): ${match.pnpId}`);
  if (context.osCheck.matched === true) reasons.push(context.osCheck.reason);
  if (context.archCheck.matched === true) reasons.push(context.archCheck.reason);
  if (match.tier === 'vendor-device') {
    warnings.push('subsystem ID not verifiable for this match; applicability score reduced');
  }
  if (match.viaCompatibleId) {
    warnings.push('matched through a compatible (generic) ID rather than an exact hardware ID');
  }

  const comparisonInfo = compareOfferVersions(device, pkg);
  reasons.push(comparisonInfo.reason);

  // Confidence blends applicability evidence with comparison certainty.
  let confidence = match.score * 100;
  if (context.osCheck.matched !== true) confidence -= 15;
  if (context.archCheck.matched !== true) confidence -= 5;
  if (comparisonInfo.comparison === 'unknown') confidence -= 10;
  confidence = Math.max(0, Math.min(100, Math.round(confidence)));

  const applicabilityScore = Math.round(match.score * 100) / 100;

  return {
    id: `lenovo:${pkg.id || pkg.name || 'unknown'}:${device.key || device.instanceId || 'unknown'}`,
    deviceKey: device.key || null,
    deviceName: device.deviceName || 'Unknown device',
    provider: 'lenovo',
    sourceKind: 'oem-catalog',
    title: pkg.title || pkg.name || 'Lenovo driver package',
    version: comparisonInfo.offeredVersion || '',
    displayVersion: comparisonInfo.offeredVersion || '',
    releaseDate: isoDate(pkg.releaseDate) || null,
    detailsUrl: resolvePackageFileUrl(descriptorUrl, pkg.readme && pkg.readme.name) || descriptorUrl,
    downloadUrl: resolvePackageFileUrl(descriptorUrl, pkg.installer && pkg.installer.name),
    hash: pkg.installer && pkg.installer.sha256 ? `sha256:${pkg.installer.sha256}` : null,
    size: pkg.installer && pkg.installer.size != null ? String(pkg.installer.size) : null,
    channel: 'oem-stable',
    confidence,
    applicabilityScore,
    whql: null, // Lenovo catalogs do not declare WHQL status; never invent it.
    comparison: comparisonInfo.comparison,
    installedVersion: comparisonInfo.installedVersion,
    reasons,
    warnings
  };
}

// ---------------------------------------------------------------------------
// Network layer (HTTPS-only, bounded, cached, XML only - never binaries)
// ---------------------------------------------------------------------------

function assertHttps(url) {
  if (!/^https:\/\//i.test(String(url || ''))) {
    throw new Error(`refusing non-HTTPS URL: ${url}`);
  }
}

async function defaultFetchBuffer(url) {
  assertHttps(url);
  const response = await fetch(url, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    headers: { 'user-agent': 'DriverTrove/0.1 (metadata-only; no-binary-downloads)', accept: 'application/xml,text/xml,text/plain,*/*' },
    redirect: 'follow'
  });
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > MAX_XML_BYTES) throw new Error(`XML response exceeds size bound (${url})`);
  return bytes;
}

function cachePathFor(cacheDir, url) {
  const key = crypto.createHash('sha256').update(url).digest('hex').slice(0, 32);
  return path.join(cacheDir, `lenovo-${key}.xml`);
}

// Fetch a small XML document as raw bytes plus decoded text. Raw bytes matter
// because Lenovo's descriptor checksums cover the file as served (including
// its BOM), which a decoded-and-re-encoded string would not reproduce.
async function fetchXmlBounded(url, context) {
  assertHttps(url);
  const cacheDir = context && context.cacheDir;
  if (cacheDir) {
    try {
      const cachePath = cachePathFor(cacheDir, url);
      const stat = fs.statSync(cachePath);
      if (Date.now() - stat.mtimeMs < CACHE_TTL_MS) {
        const cached = fs.readFileSync(cachePath);
        if (cached.length <= MAX_XML_BYTES) {
          return { bytes: cached, text: cached.toString('utf8') };
        }
      }
    } catch {
      // cache miss or unreadable cache: fall through to network
    }
  }

  let bytes = null;
  if (context && typeof context.fetchBuffer === 'function') {
    const provided = await context.fetchBuffer(url);
    bytes = Buffer.isBuffer(provided) ? provided : Buffer.from(provided);
  } else if (context && typeof context.fetchText === 'function') {
    const text = await context.fetchText(url);
    if (typeof text !== 'string') throw new Error(`non-text response for ${url}`);
    bytes = Buffer.from(text, 'utf8');
  } else {
    bytes = await defaultFetchBuffer(url);
  }
  if (!bytes || bytes.length === 0) throw new Error(`empty response for ${url}`);
  if (bytes.length > MAX_XML_BYTES) throw new Error(`XML response exceeds size bound (${url})`);

  if (cacheDir) {
    try {
      fs.mkdirSync(cacheDir, { recursive: true });
      fs.writeFileSync(cachePathFor(cacheDir, url), bytes);
    } catch {
      // cache write failure must never fail the scan
    }
  }
  return { bytes, text: bytes.toString('utf8') };
}

function sha256Hex(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

async function mapWithConcurrency(items, limit, worker) {
  const results = new Array(items.length);
  let index = 0;
  async function run() {
    while (index < items.length) {
      const current = index;
      index += 1;
      results[current] = await worker(items[current], current);
    }
  }
  const lanes = [];
  for (let i = 0; i < Math.min(limit, items.length); i += 1) lanes.push(run());
  await Promise.all(lanes);
  return results;
}

function supports(scan) {
  const host = scan && scan.host;
  if (!isLenovoHost(host)) return false;
  return extractMachineType(host).machineType != null;
}

async function findOffers(scan, context = {}) {
  const offers = [];
  const notices = [];
  const errors = [];
  const host = (scan && scan.host) || {};
  const devices = Array.isArray(scan && scan.devices) ? scan.devices : [];

  if (!isLenovoHost(host)) {
    notices.push('lenovo: host manufacturer is not Lenovo; provider skipped');
    return { offers, notices, errors };
  }

  const { machineType, clues, source } = extractMachineType(host);
  if (!machineType) {
    notices.push(`lenovo: could not determine the 4-character machine type from host clues (${clues.join('; ') || 'none available'}); no catalog lookup performed`);
    return { offers, notices, errors };
  }

  const osFamily = deriveOsFamily(host);
  if (!osFamily) {
    notices.push(`lenovo: unsupported or undetermined OS family (build=${host.build || 'unknown'}); only win10/win11 catalogs are handled conservatively`);
    return { offers, notices, errors };
  }

  notices.push(`lenovo: using machine type ${machineType} (from ${source || 'host clues'}) with ${osFamily} catalog`);

  const catalogUrl = catalogUrlFor(machineType, osFamily);
  let catalog;
  try {
    const catalogXml = await fetchXmlBounded(catalogUrl, context);
    catalog = parseCatalogXml(catalogXml.text);
  } catch (error) {
    errors.push({ provider: 'lenovo', message: `failed to fetch or parse catalog ${catalogUrl}`, detail: error.message });
    return { offers, notices, errors };
  }

  if (catalog.entries.length === 0) {
    notices.push('lenovo: catalog contained no package entries');
    return { offers, notices, errors };
  }

  const entries = catalog.entries.slice(0, MAX_PACKAGES);
  if (catalog.entries.length > MAX_PACKAGES) {
    notices.push(`lenovo: catalog has ${catalog.entries.length} entries; capped at ${MAX_PACKAGES} package descriptors`);
  }

  let checksumFailures = 0;
  let parseFailures = 0;
  let fetchFailures = 0;

  const parsed = await mapWithConcurrency(entries, CONCURRENCY, async entry => {
    let xml;
    try {
      xml = await fetchXmlBounded(entry.location, context);
    } catch (error) {
      fetchFailures += 1;
      return { entry, error: error.message };
    }
    if (entry.checksum && entry.checksumType === 'sha256') {
      const actual = sha256Hex(xml.bytes);
      if (actual !== entry.checksum) {
        checksumFailures += 1;
        return { entry, error: `descriptor checksum mismatch (expected ${entry.checksum.slice(0, 12)}..., got ${actual.slice(0, 12)}...)` };
      }
    }
    try {
      return { entry, pkg: parsePackageDescriptor(xml.text) };
    } catch (error) {
      parseFailures += 1;
      return { entry, error: error.message };
    }
  });

  if (checksumFailures > 0) notices.push(`lenovo: ${checksumFailures} package descriptor(s) skipped because their SHA-256 did not match the catalog checksum`);
  if (parseFailures > 0) notices.push(`lenovo: ${parseFailures} package descriptor(s) skipped because they could not be parsed`);
  if (fetchFailures > 0) notices.push(`lenovo: ${fetchFailures} package descriptor(s) could not be retrieved`);

  const skippedOsArch = { count: 0 };
  for (const result of parsed) {
    if (!result || !result.pkg) continue;
    const pkg = result.pkg;
    if (pkg.hidden) continue;
    const osCheck = osMatches(pkg.osTokens, osFamily);
    const archCheck = archMatches(pkg.addressWidths, host.architecture);
    // Conservative gate: positive OS or architecture evidence of mismatch
    // means the package cannot apply to this host, so it is never offered.
    if (osCheck.matched === false || archCheck.matched === false) {
      skippedOsArch.count += 1;
      continue;
    }
    if (pkg.pnpIds.length === 0) continue; // no device targeting information

    let bestOffer = null;
    let bestScore = 0;
    for (const device of devices) {
      const match = matchPackageToDevice(pkg.pnpIds, device);
      if (!match) continue;
      if (match.score >= bestScore) {
        bestScore = match.score;
        bestOffer = buildOffer(pkg, device, match, {
          descriptorLocation: result.entry.location,
          machineType,
          osFamily,
          osCheck,
          archCheck
        });
        if (osCheck.matched === null) {
          bestOffer.warnings.push(osCheck.reason);
        }
      }
    }
    if (bestOffer) offers.push(bestOffer);
  }

  if (skippedOsArch.count > 0) {
    notices.push(`lenovo: ${skippedOsArch.count} package(s) excluded by OS/architecture applicability rules`);
  }

  offers.sort((a, b) => b.applicabilityScore - a.applicabilityScore || b.confidence - a.confidence);
  if (offers.length === 0) {
    notices.push('lenovo: no catalog packages matched hardware IDs of scanned devices');
  }
  return { offers, notices, errors };
}

module.exports = {
  name: 'lenovo',
  displayName: 'Lenovo System Update machine-type catalog',
  supports,
  findOffers,
  // Pure helpers exposed for offline unit tests and reuse.
  parseXml,
  parseCatalogXml,
  parsePackageDescriptor,
  extractMachineType,
  deriveOsFamily,
  catalogUrlFor,
  classifyIdMatch,
  matchPackageToDevice,
  osMatches,
  archMatches,
  compareOfferVersions,
  resolvePackageFileUrl,
  buildOffer
};
