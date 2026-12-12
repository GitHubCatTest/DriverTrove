function normalizeVersionText(value) {
  if (value == null) return '';
  return String(value).trim().replace(/^v/i, '');
}

function parseDottedVersion(value) {
  const text = normalizeVersionText(value);
  if (!text) return null;
  const parts = text.split(/[.\-_+]/).map(part => {
    const match = part.match(/\d+/);
    return match ? Number.parseInt(match[0], 10) : Number.NaN;
  });
  if (parts.some(Number.isNaN)) return null;
  return parts;
}

function compareDottedVersions(left, right) {
  const a = parseDottedVersion(left);
  const b = parseDottedVersion(right);
  if (!a || !b) return null;
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    const av = a[index] || 0;
    const bv = b[index] || 0;
    if (av > bv) return 1;
    if (av < bv) return -1;
  }
  return 0;
}

function parseDate(value) {
  if (!value) return null;
  if (typeof value === 'string') {
    const wmiMatch = value.match(/\/Date\((-?\d+)(?:[+-]\d+)?\)\//);
    if (wmiMatch) return new Date(Number.parseInt(wmiMatch[1], 10));
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function isoDate(value) {
  const parsed = parseDate(value);
  return parsed ? parsed.toISOString() : null;
}

function compareDates(left, right) {
  const a = parseDate(left);
  const b = parseDate(right);
  if (!a || !b) return null;
  if (a.getTime() > b.getTime()) return 1;
  if (a.getTime() < b.getTime()) return -1;
  return 0;
}

function compareVersionsPreferVersion(installedVersion, offeredVersion, installedDate, offeredDate) {
  const versionResult = compareDottedVersions(installedVersion, offeredVersion);
  if (versionResult !== null) return { result: versionResult, basis: 'version' };
  const dateResult = compareDates(installedDate, offeredDate);
  if (dateResult !== null) return { result: dateResult, basis: 'date' };
  return { result: null, basis: 'unknown' };
}

function nvidiaWindowsVersionToDisplay(value) {
  const match = normalizeVersionText(value).match(/^32\.0\.(\d+)\.(\d{3,5})$/);
  if (!match) return null;
  const seriesMarker = Number.parseInt(match[1], 10);
  const packed = Number.parseInt(match[2], 10);
  if (!Number.isFinite(seriesMarker) || !Number.isFinite(packed)) return null;
  // NVIDIA packages Windows-facing versions as 32.0.15.xxxx for 5xx branches
  // and 32.0.16.xxxx for 6xx branches. The low two digits are the hotfix.
  const branchBase = (seriesMarker * 100) - 1000;
  if (branchBase < 100) return null;
  const branch = branchBase + Math.floor(packed / 100);
  const hotfix = String(packed % 100).padStart(2, '0');
  return `${branch}.${hotfix}`;
}

module.exports = {
  normalizeVersionText,
  parseDottedVersion,
  compareDottedVersions,
  parseDate,
  isoDate,
  compareDates,
  compareVersionsPreferVersion,
  nvidiaWindowsVersionToDisplay
};
