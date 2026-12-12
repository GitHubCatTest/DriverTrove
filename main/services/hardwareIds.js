function normalizeHardwareId(value) {
  return String(value || '')
    .trim()
    .replace(/\u0026/gi, '&')
    .replace(/\s+/g, '')
    .toUpperCase();
}

function compactHardwareId(value) {
  return normalizeHardwareId(value).replace(/^(PCI|USB|HID|ACPI|SWD|ROOT)\\/i, '');
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function wildcardMatches(pattern, value) {
  const source = escapeRegExp(pattern).replace(/\\\*/g, '.*');
  return new RegExp(source, 'i').test(value);
}

function hardwareIdMatches(candidate, deviceIds) {
  const needle = normalizeHardwareId(candidate);
  const compactNeedle = compactHardwareId(candidate);
  if (!needle) return false;
  return (deviceIds || []).some(id => {
    const haystack = normalizeHardwareId(id);
    const compactHaystack = compactHardwareId(id);
    if (needle.includes('*')) {
      return wildcardMatches(needle, haystack) || wildcardMatches(compactNeedle, haystack) || wildcardMatches(compactNeedle, compactHaystack);
    }
    return haystack.includes(needle) || haystack.includes(compactNeedle) || compactHaystack.includes(compactNeedle);
  });
}

function uniqueStrings(values) {
  const seen = new Set();
  const output = [];
  for (const value of values || []) {
    if (value == null) continue;
    const items = Array.isArray(value) ? value : [value];
    for (const item of items) {
      const text = String(item).trim();
      const key = normalizeHardwareId(text);
      if (text && !seen.has(key)) {
        seen.add(key);
        output.push(text);
      }
    }
  }
  return output;
}

function extractPciVendorDevice(ids) {
  for (const id of ids || []) {
    const normalized = normalizeHardwareId(id);
    const match = normalized.match(/VEN_([0-9A-F]{4})&DEV_([0-9A-F]{4})/);
    if (match) return { vendorId: match[1], deviceId: match[2], id };
  }
  return null;
}

module.exports = {
  normalizeHardwareId,
  compactHardwareId,
  hardwareIdMatches,
  uniqueStrings,
  extractPciVendorDevice
};
