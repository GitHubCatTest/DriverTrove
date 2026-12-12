const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');

const MAX_DOWNLOAD_BYTES = 2 * 1024 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 10 * 60 * 1000;

const TRUSTED_DOWNLOAD_SUFFIXES = [
  'downloadmirror.intel.com',
  'download.nvidia.com',
  'nvidia.com',
  'drivers.amd.com',
  'downloads.dell.com',
  'dl.dell.com',
  'ftp.hp.com',
  'hpia.hpcloud.hp.com',
  'download.lenovo.com',
  'download.windowsupdate.com',
  'realtek.com'
];

function isTrustedDownloadUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:') return { trusted: false, reason: 'Only HTTPS download URLs are allowed.' };
    const host = url.hostname.toLowerCase();
    const trusted = TRUSTED_DOWNLOAD_SUFFIXES.some(suffix => host === suffix || host.endsWith(`.${suffix}`));
    return trusted ? { trusted: true, url } : { trusted: false, reason: `Download host ${host} is not on DriverTrove's vendor allowlist.` };
  } catch {
    return { trusted: false, reason: 'The download URL is invalid.' };
  }
}

function sanitizeFileNamePart(value) {
  return String(value || '')
    .replace(/\s+/g, '_')
    .replace(/[^a-z0-9._-]+/gi, '_')
    .replace(/_+/g, '_');
}

function safeFileName(value, fallback = 'driver-download.bin') {
  let raw = path.basename(String(value || '').split('?')[0]);
  try { raw = decodeURIComponent(raw); } catch {}
  const cleaned = sanitizeFileNamePart(raw);
  if (cleaned && cleaned !== '.' && cleaned !== '..') return cleaned;
  const cleanedFallback = sanitizeFileNamePart(fallback);
  return cleanedFallback && cleanedFallback !== '.' && cleanedFallback !== '..' ? cleanedFallback : 'driver-download.bin';
}

function normalizeHash(hash) {
  const text = String(hash || '').trim().toLowerCase();
  if (!text) return null;
  const prefixed = text.match(/^(sha1|sha256):([a-f0-9]+)$/i);
  if (prefixed) {
    const expectedLength = prefixed[1].toLowerCase() === 'sha1' ? 40 : 64;
    return prefixed[2].length === expectedLength ? { algorithm: prefixed[1].toLowerCase(), digest: prefixed[2] } : null;
  }
  if (/^[a-f0-9]{40}$/.test(text)) return { algorithm: 'sha1', digest: text };
  if (/^[a-f0-9]{64}$/.test(text)) return { algorithm: 'sha256', digest: text };
  return null;
}

function hashAlgorithm(hash) {
  return normalizeHash(hash)?.algorithm || null;
}

async function fetchTrustedDownload(startUrl, fetchImpl, options = {}) {
  let current = new URL(startUrl);
  for (let redirectCount = 0; redirectCount <= 5; redirectCount += 1) {
    const trust = isTrustedDownloadUrl(current);
    if (!trust.trusted) throw new Error(trust.reason);
    const response = await fetchImpl(trust.url, {
      headers: { 'user-agent': 'DriverTrove/0.1 (+https://github.com/DriverTrove)' },
      redirect: 'manual',
      signal: options.signal
    });
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    if (redirectCount === 5) throw new Error('Vendor download used too many redirects.');
    const location = response.headers?.get?.('location');
    if (!location) throw new Error('Vendor download redirected without a location header.');
    current = new URL(location, trust.url);
  }
  throw new Error('Vendor download redirect resolution failed.');
}

async function downloadOfferFile(offer, destinationDirectory, fetchImpl = globalThis.fetch) {
  if (!offer?.downloadUrl) throw new Error('This offer does not expose a direct vendor download URL.');
  const initialTrust = isTrustedDownloadUrl(offer.downloadUrl);
  if (!initialTrust.trusted) throw new Error(initialTrust.reason);

  fs.mkdirSync(destinationDirectory, { recursive: true });
  const fileName = safeFileName(new URL(offer.downloadUrl).pathname, `${offer.provider || 'driver'}-${offer.version || 'package'}.bin`);
  let destination = path.join(destinationDirectory, fileName);
  if (fs.existsSync(destination)) {
    const parsed = path.parse(fileName);
    destination = path.join(destinationDirectory, `${parsed.name}-${Date.now()}${parsed.ext}`);
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(new Error('Vendor download timed out and was deleted.')), DOWNLOAD_TIMEOUT_MS);

  try {
    const response = await fetchTrustedDownload(initialTrust.url, fetchImpl, { signal: controller.signal });
    if (!response.ok) throw new Error(`Vendor download failed with HTTP ${response.status}`);
    if (!response.body) throw new Error('Vendor download returned no body');

    const expectedHash = normalizeHash(offer.hash);
    const algorithm = expectedHash?.algorithm || null;
    const hash = expectedHash ? crypto.createHash(expectedHash.algorithm) : null;
    const output = fs.createWriteStream(destination, { flags: 'wx' });
    let bytesWritten = 0;

    const counting = async function* countChunks(source) {
      for await (const chunk of source) {
        bytesWritten += chunk.length;
        if (bytesWritten > MAX_DOWNLOAD_BYTES) throw new Error(`Vendor package exceeded the ${Math.round(MAX_DOWNLOAD_BYTES / 1024 / 1024)} MB download limit and was deleted.`);
        if (hash) hash.update(chunk);
        yield chunk;
      }
    };

    await pipeline(Readable.fromWeb(response.body), counting, output);
    const digest = hash ? hash.digest('hex') : null;
    const hashVerified = digest && expectedHash ? digest.toLowerCase() === expectedHash.digest : null;
    if (hashVerified === false) {
      throw new Error(`Downloaded file failed ${algorithm.toUpperCase()} verification and was deleted.`);
    }

    return {
      path: destination,
      bytesWritten,
      maxBytes: MAX_DOWNLOAD_BYTES,
      hashAlgorithm: algorithm,
      hash: digest,
      hashVerified,
      executed: false,
      message: hashVerified === true
        ? 'Vendor package downloaded and hash-verified. It was not executed.'
        : 'Vendor package downloaded. No usable catalog hash was available, and it was not executed.'
    };
  } catch (error) {
    try { fs.unlinkSync(destination); } catch {}
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

module.exports = { downloadOfferFile, fetchTrustedDownload, isTrustedDownloadUrl, safeFileName, hashAlgorithm, normalizeHash, MAX_DOWNLOAD_BYTES, DOWNLOAD_TIMEOUT_MS };
