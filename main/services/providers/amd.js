const { compareDottedVersions } = require('../versions');
const { fetchWithTimeout } = require('../http');

const USER_AGENT = 'Mozilla/5.0 DriverTrove/0.1';
const AM5_CHIPSETS = ['X870E', 'X870', 'B850', 'X670E', 'X670', 'B650E', 'B650', 'A620'];
const AM4_CHIPSETS = ['X570', 'B550', 'A520', 'X470', 'B450', 'X370', 'B350', 'A320'];

function decodeHtmlEntities(value) {
  return String(value || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&nbsp;/g, ' ');
}

function detectAmdChipset(scan) {
  const hostText = `${scan.host?.baseBoardProduct || ''} ${scan.host?.model || ''}`.toUpperCase();
  const chipset = [...AM5_CHIPSETS, ...AM4_CHIPSETS].find(item => hostText.includes(item));
  if (!chipset) return null;
  const socket = AM5_CHIPSETS.includes(chipset) ? 'am5' : 'am4';
  return {
    chipset,
    socket,
    pageUrl: `https://www.amd.com/en/support/downloads/drivers.html/chipsets/${socket}/${chipset.toLowerCase()}.html`
  };
}

function hasAmdPlatformEvidence(scan) {
  return (scan.devices || []).some(device => {
    const text = `${device.deviceName} ${device.manufacturer} ${device.provider}`.toLowerCase();
    const ids = (device.hardwareIds || []).join(' ').toUpperCase();
    return text.includes('amd') || text.includes('advanced micro devices') || ids.includes('VEN_1022') || ids.includes('VEN_1002');
  });
}

function parseAmdChipsetPage(html, pageUrl) {
  const start = html.indexOf('<h4>AMD Chipset Drivers</h4>');
  if (start < 0) return null;
  const section = html.slice(start, start + 18000);
  const version = section.match(/<strong>Revision Number<\/strong>\s*<p>([^<]+)<\/p>/i)?.[1]?.trim();
  const size = section.match(/<strong>File Size<\/strong>\s*<p>([^<]+)<\/p>/i)?.[1]?.trim();
  const releaseDate = section.match(/<strong>Release Date<\/strong>\s*<p>\s*([^<]+?)\s*<\/p>/i)?.[1]?.trim();
  const downloadUrl = decodeHtmlEntities(section.match(/<a href="(https:\/\/drivers\.amd\.com\/[^"]+)"/i)?.[1] || '');
  const releaseNotesUrl = decodeHtmlEntities(section.match(/<a href="(https:\/\/www\.amd\.com\/en\/resources\/support-articles\/release-notes\/[^"]+)"/i)?.[1] || '');
  if (!version || !downloadUrl) return null;
  return {
    title: 'AMD Chipset Drivers',
    version,
    size: size || null,
    releaseDate: releaseDate ? new Date(`${releaseDate}T00:00:00Z`).toISOString() : null,
    downloadUrl,
    detailsUrl: releaseNotesUrl || pageUrl
  };
}

function newestComparableAmdDriverVersion(scan) {
  const versions = (scan.devices || [])
    .filter(device => /amd|advanced micro devices/i.test(`${device.deviceName} ${device.manufacturer} ${device.provider}`))
    .map(device => device.driverVersion)
    .filter(Boolean)
    .sort((a, b) => compareDottedVersions(b, a) ?? 0);
  return versions[0] || null;
}

async function findOffers(scan) {
  const notices = [];
  const errors = [];
  const offers = [];
  const chipsetInfo = detectAmdChipset(scan);
  if (!chipsetInfo || !hasAmdPlatformEvidence(scan)) return { offers, notices, errors };

  try {
    const response = await fetchWithTimeout(chipsetInfo.pageUrl, { headers: { 'user-agent': USER_AGENT }, timeoutMs: 25000 });
    if (!response.ok) throw new Error(`AMD chipset page failed with HTTP ${response.status}`);
    const parsed = parseAmdChipsetPage(await response.text(), chipsetInfo.pageUrl);
    if (!parsed) {
      notices.push(`AMD’s public ${chipsetInfo.chipset} page did not expose a parseable chipset package.`);
      return { offers, notices, errors };
    }
    const installedVersion = newestComparableAmdDriverVersion(scan);
    offers.push({
      id: `amd-chipset:${chipsetInfo.chipset}:${parsed.version}`,
      deviceKey: null,
      deviceName: `${chipsetInfo.chipset} chipset platform`,
      provider: 'AMD',
      sourceKind: 'component-vendor',
      title: parsed.title,
      version: parsed.version,
      displayVersion: parsed.version,
      releaseDate: parsed.releaseDate,
      detailsUrl: parsed.detailsUrl,
      downloadUrl: parsed.downloadUrl,
      hash: null,
      size: parsed.size,
      channel: 'stable',
      confidence: 72,
      applicabilityScore: 72,
      whql: null,
      comparison: 'unknown',
      installedVersion,
      reasons: [
        `Motherboard model contains chipset identifier ${chipsetInfo.chipset}`,
        'AMD publishes one chipset package covering multiple supported processor and chipset families',
        'AMD does not provide a machine-readable hardware-ID applicability feed on this page'
      ],
      warnings: [
        'This is a platform-level heuristic match, not an exact hardware-ID match. Review AMD release notes before installing.',
        'OEM motherboard support utilities can ship platform-specific packages even when AMD publishes a newer generic package.',
        'DriverTrove does not execute AMD installers automatically.'
      ]
    });
    return { offers, notices, errors };
  } catch (error) {
    return { offers: [], notices, errors: [{ provider: 'AMD', deviceName: null, error: error.message }] };
  }
}

module.exports = {
  name: 'amd',
  displayName: 'AMD chipset support page',
  supports(scan) {
    return Boolean(detectAmdChipset(scan) && hasAmdPlatformEvidence(scan));
  },
  findOffers,
  detectAmdChipset,
  hasAmdPlatformEvidence,
  parseAmdChipsetPage,
  newestComparableAmdDriverVersion
};
