const { compareDottedVersions } = require('../versions');
const { extractPciVendorDevice } = require('../hardwareIds');
const { fetchWithTimeout } = require('../http');

const REALTEK_NETWORK_URL = 'https://www.realtek.com/Download/List?cate_id=584';
const USER_AGENT = 'Mozilla/5.0 DriverTrove/0.1';

function decodeHtmlEntities(value) {
  return String(value || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x2B;/g, '+')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&nbsp;/g, ' ');
}

function isRealtekEthernetDevice(device) {
  const pci = extractPciVendorDevice(device.hardwareIds || []);
  const text = `${device.deviceName} ${device.manufacturer} ${device.provider}`.toLowerCase();
  return pci?.vendorId === '10EC' && String(device.deviceClass).toUpperCase() === 'NET' && /ethernet|gbe|pcie.*controller|family controller/i.test(text) && !/wireless|wi-fi|wlan/i.test(text);
}

function cells(rowHtml) {
  return [...rowHtml.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map(match => decodeHtmlEntities(match[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()));
}

function parseRealtekNetworkRows(html) {
  const rows = [];
  for (const match of html.matchAll(/<tr>([\s\S]*?)<\/tr>/gi)) {
    const row = match[0];
    const values = cells(row);
    if (values.length < 4 || !/Win10\/Win11/i.test(values[1])) continue;
    const href = decodeHtmlEntities(row.match(/href="([^"]*downloadid=\d+)/i)?.[1] || '');
    rows.push({
      description: values[1],
      version: values[2],
      releaseDateText: values[3],
      size: values[4] || null,
      downloadPageUrl: href ? new URL(href, REALTEK_NETWORK_URL).toString() : null,
      downloadId: href.match(/downloadid=(\d+)/i)?.[1] || null
    });
  }
  return rows;
}

function chooseNdisDriver(rows) {
  return rows.find(row => /^Win10\/Win11 Auto Installation Program \(NDIS\)$/i.test(row.description)) || null;
}

function parseRealtekDate(value) {
  const match = String(value || '').match(/(\d{4})\/(\d{2})\/(\d{2})/);
  return match ? new Date(`${match[1]}-${match[2]}-${match[3]}T00:00:00Z`).toISOString() : null;
}

function comparison(installed, offered) {
  const result = compareDottedVersions(installed, offered);
  if (result == null) return 'unknown';
  if (result === 0) return 'up-to-date';
  return result < 0 ? 'update-available' : 'older-than-installed';
}

async function findOffers(scan) {
  const notices = [];
  const errors = [];
  const devices = (scan.devices || []).filter(isRealtekEthernetDevice);
  if (!devices.length) return { offers: [], notices, errors };

  try {
    const response = await fetchWithTimeout(REALTEK_NETWORK_URL, { headers: { 'user-agent': USER_AGENT }, timeoutMs: 25000 });
    if (!response.ok) throw new Error(`Realtek network page failed with HTTP ${response.status}`);
    const rows = parseRealtekNetworkRows(await response.text());
    const driver = chooseNdisDriver(rows);
    if (!driver) return { offers: [], notices: ['Realtek did not expose a Win10/Win11 NDIS Ethernet package on its public network page.'], errors };

    const offers = devices.map(device => ({
      id: `realtek-net:${device.key}:${driver.version}`,
      deviceKey: device.key,
      deviceName: device.deviceName,
      provider: 'Realtek',
      sourceKind: 'component-vendor',
      title: driver.description,
      version: driver.version,
      displayVersion: driver.version,
      releaseDate: parseRealtekDate(driver.releaseDateText),
      detailsUrl: driver.downloadPageUrl || REALTEK_NETWORK_URL,
      downloadUrl: null,
      hash: null,
      size: driver.size,
      channel: 'stable',
      confidence: 62,
      applicabilityScore: 62,
      whql: null,
      comparison: comparison(device.driverVersion, driver.version),
      installedVersion: device.driverVersion || null,
      reasons: [
        'Realtek public PCIe Ethernet family page lists this Win10/Win11 NDIS package',
        'The public page does not map packages to exact PCI hardware IDs',
        driver.downloadPageUrl ? 'Manual download page is available from Realtek' : 'No direct manual download page was parsed'
      ],
      warnings: [
        'Realtek’s generic Ethernet package may omit motherboard/OEM customizations. Prefer the motherboard or PC manufacturer package when one exists.',
        'Realtek currently presents a manual download/captcha flow, so DriverTrove does not automate this download.',
        'This provider covers selected PCIe Ethernet controllers only; it does not cover Realtek audio, Wi-Fi, or Bluetooth.'
      ]
    }));
    return { offers, notices, errors };
  } catch (error) {
    return { offers: [], notices, errors: [{ provider: 'Realtek', deviceName: null, error: error.message }] };
  }
}

module.exports = {
  name: 'realtek',
  displayName: 'Realtek Ethernet support page',
  supports(scan) {
    return (scan.devices || []).some(isRealtekEthernetDevice);
  },
  findOffers,
  isRealtekEthernetDevice,
  parseRealtekNetworkRows,
  chooseNdisDriver,
  comparison,
  parseRealtekDate
};
