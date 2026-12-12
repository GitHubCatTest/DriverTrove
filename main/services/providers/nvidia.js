const { compareDottedVersions, nvidiaWindowsVersionToDisplay, parseDate } = require('../versions');
const { extractPciVendorDevice } = require('../hardwareIds');
const { fetchWithTimeout } = require('../http');

const LOOKUP_URL = 'https://www.nvidia.com/Download/API/lookupValueSearch.aspx';
const DRIVER_SERVICE_URL = 'https://gfwsl.geforce.com/services_toolkit/services/com/nvidia/services/AjaxDriverService.php';
const USER_AGENT = 'DriverTrove/0.1 (+https://github.com/DriverTrove)';

function decodeXmlEntities(value) {
  return String(value || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function parseLookupXml(xml) {
  const entries = [];
  const pattern = /<LookupValue([^>]*)>\s*<Name>([\s\S]*?)<\/Name>\s*<Value>([\s\S]*?)<\/Value>\s*<\/LookupValue>/g;
  let match;
  while ((match = pattern.exec(xml)) !== null) {
    const attrs = match[1] || '';
    const parentMatch = attrs.match(/ParentID="(\d+)"/i);
    entries.push({
      name: decodeXmlEntities(match[2].trim()),
      value: decodeXmlEntities(match[3].trim()),
      parentId: parentMatch ? parentMatch[1] : null
    });
  }
  return entries;
}

function decodePercentText(value) {
  try {
    return decodeURIComponent(String(value || ''));
  } catch {
    return String(value || '').replace(/%20/g, ' ');
  }
}

function normalizeProductName(value) {
  return String(value || '')
    .replace(/\(notebook(s)?\)/ig, ' laptop gpu ')
    .replace(/[^a-z0-9]+/gi, ' ')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

async function fetchLookup(typeId, fetchImpl = fetchWithTimeout) {
  const url = new URL(LOOKUP_URL);
  url.searchParams.set('TypeID', String(typeId));
  const response = await fetchImpl(url, { headers: { 'user-agent': USER_AGENT } });
  if (!response.ok) throw new Error(`NVIDIA lookup failed with HTTP ${response.status}`);
  return parseLookupXml(await response.text());
}

function isNvidiaGraphicsDevice(device) {
  const pci = extractPciVendorDevice(device.hardwareIds);
  const text = `${device.deviceName} ${device.manufacturer}`.toLowerCase();
  return (pci?.vendorId === '10DE' || text.includes('nvidia')) && String(device.deviceClass).toLowerCase() === 'display';
}

function matchProduct(device, products, series) {
  const deviceName = normalizeProductName(device.deviceName);
  const sortedProducts = [...products].sort((a, b) => b.name.length - a.name.length);
  let product = sortedProducts.find(item => {
    const productName = normalizeProductName(item.name);
    return productName.length > 5 && deviceName.includes(productName);
  });

  if (!product) {
    const shortName = normalizeProductName(device.deviceName.replace(/^nvidia\s+/i, ''));
    product = sortedProducts.find(item => normalizeProductName(item.name) === shortName);
  }
  if (!product) return null;

  const productSeries = series.find(item => item.value === product.parentId) || null;
  const notebook = /laptop|notebook|mobile/i.test(device.deviceName) || /notebook/i.test(productSeries?.name || product.name);
  return { product, series: productSeries, notebook };
}

function windowsOsMatch(host, operatingSystems) {
  const caption = String(host.caption || '').toLowerCase();
  const arch64 = String(host.architecture || '').toLowerCase().includes('64');
  if (caption.includes('windows 11')) {
    return operatingSystems.find(item => /^windows 11/i.test(item.name)) || null;
  }
  if (caption.includes('windows 10')) {
    return operatingSystems.find(item => /^windows 10/i.test(item.name) && (arch64 ? /64-bit/i.test(item.name) : /32-bit/i.test(item.name))) || null;
  }
  return null;
}

function parseNvidiaReleaseDate(value) {
  const direct = parseDate(value);
  if (direct) return direct.toISOString();
  const match = String(value || '').match(/(?:mon|tue|wed|thu|fri|sat|sun)\w*\s+(.+)/i);
  if (!match) return null;
  const parsed = parseDate(match[1]);
  return parsed ? parsed.toISOString() : null;
}

async function queryLatestDriver({ product, os }, fetchImpl = fetchWithTimeout) {
  const url = new URL(DRIVER_SERVICE_URL);
  const params = {
    func: 'DriverManualLookup',
    psid: product.seriesId,
    pfid: product.id,
    osID: os.id,
    languageCode: '1033',
    isWHQL: '1',
    dch: '1',
    beta: '0',
    numberOfResults: '1',
    upCRD: '0'
  };
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  const response = await fetchImpl(url, { headers: { 'user-agent': USER_AGENT } });
  if (!response.ok) throw new Error(`NVIDIA driver service failed with HTTP ${response.status}`);
  const payload = JSON.parse(await response.text());
  if (String(payload.Success) !== '1' || !payload.IDS?.length) return null;
  return payload.IDS[0].downloadInfo || null;
}

function comparisonForNvidia(installedWindowsVersion, offeredMarketingVersion) {
  const installedDisplay = nvidiaWindowsVersionToDisplay(installedWindowsVersion);
  if (!installedDisplay || !offeredMarketingVersion) {
    return { comparison: 'unknown', installedDisplay, basis: 'NVIDIA version mapping unavailable' };
  }
  const result = compareDottedVersions(installedDisplay, offeredMarketingVersion);
  return {
    comparison: result === 0 ? 'up-to-date' : result < 0 ? 'update-available' : 'older-than-installed',
    installedDisplay,
    basis: 'NVIDIA display-version comparison'
  };
}

async function findOffers(scan) {
  const notices = [];
  const errors = [];
  const offers = [];
  const devices = (scan.devices || []).filter(isNvidiaGraphicsDevice);
  if (!devices.length) return { offers, notices, errors };

  try {
    const [series, products, operatingSystems] = await Promise.all([
      fetchLookup(2),
      fetchLookup(3),
      fetchLookup(4)
    ]);
    const os = windowsOsMatch(scan.host, operatingSystems);
    if (!os) {
      return { offers, notices: [`NVIDIA provider does not recognize ${scan.host.caption || 'this Windows version'}; no lookup was attempted.`], errors };
    }

    for (const device of devices) {
      const matched = matchProduct(device, products, series);
      if (!matched) {
        notices.push(`NVIDIA product lookup could not identify “${device.deviceName}”.`);
        continue;
      }
      try {
        const info = await queryLatestDriver({
          product: { id: matched.product.value, seriesId: matched.product.parentId || matched.series?.value },
          os: { id: os.value }
        });
        if (!info) {
          notices.push(`NVIDIA did not return a stable WHQL DCH package for ${matched.product.name}.`);
          continue;
        }
        const versionInfo = comparisonForNvidia(device.driverVersion, info.Version);
        const warnings = [
          'This is NVIDIA’s generic vendor package. OEM-customized laptop drivers can differ; prefer the PC manufacturer package when one exists.',
          'DriverTrove does not execute vendor installers automatically. Review the vendor release notes before installing.'
        ];
        const reasons = [
          `Exact NVIDIA product lookup: ${matched.product.name}`,
          `Operating system lookup: ${os.name}`,
          info.IsWHQL === '1' ? 'WHQL stable channel' : 'Non-WHQL or unknown certification state',
          versionInfo.installedDisplay ? `Installed NVIDIA branch interpreted as ${versionInfo.installedDisplay}` : 'Installed NVIDIA branch could not be interpreted'
        ];
        offers.push({
          id: `nvidia:${device.key}:${info.Version}`,
          deviceKey: device.key,
          deviceName: device.deviceName,
          provider: 'NVIDIA',
          sourceKind: 'component-vendor',
          title: decodePercentText(info.Name || 'NVIDIA graphics driver'),
          version: info.Version || '',
          displayVersion: info.Version || '',
          releaseDate: parseNvidiaReleaseDate(info.ReleaseDateTime),
          detailsUrl: info.DetailsURL || null,
          downloadUrl: info.DownloadURL || null,
          hash: null,
          size: info.DownloadURLFileSize || null,
          channel: info.IsBeta === '1' ? 'beta' : 'stable',
          confidence: matched.notebook ? 82 : 92,
          applicabilityScore: matched.notebook ? 78 : 92,
          whql: info.IsWHQL === '1',
          comparison: versionInfo.comparison,
          installedVersion: versionInfo.installedDisplay || device.driverVersion || null,
          reasons,
          warnings
        });
      } catch (error) {
        errors.push({ provider: 'NVIDIA', deviceName: device.deviceName, error: error.message });
      }
    }
  } catch (error) {
    errors.push({ provider: 'NVIDIA', deviceName: null, error: error.message });
  }

  return { offers, notices, errors };
}

module.exports = {
  name: 'nvidia',
  displayName: 'NVIDIA driver lookup',
  supports(scan) {
    return (scan.devices || []).some(isNvidiaGraphicsDevice);
  },
  findOffers,
  parseLookupXml,
  normalizeProductName,
  matchProduct,
  windowsOsMatch,
  comparisonForNvidia,
  isNvidiaGraphicsDevice
};
