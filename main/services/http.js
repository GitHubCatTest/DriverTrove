const http = require('node:http');
const https = require('node:https');
const zlib = require('node:zlib');

const DEFAULT_TIMEOUT_MS = 20000;

function decodeBody(buffer, encoding) {
  const normalized = String(encoding || '').toLowerCase();
  if (normalized.includes('br')) return zlib.brotliDecompressSync(buffer);
  if (normalized.includes('gzip')) return zlib.gunzipSync(buffer);
  if (normalized.includes('deflate')) return zlib.inflateSync(buffer);
  return buffer;
}

function responseWrapper(buffer, response, finalUrl) {
  return {
    ok: response.statusCode >= 200 && response.statusCode < 300,
    status: response.statusCode,
    url: finalUrl,
    headers: {
      get(name) {
        const value = response.headers[String(name).toLowerCase()];
        return Array.isArray(value) ? value.join(', ') : value || null;
      }
    },
    async text() {
      return buffer.toString('utf8');
    },
    async arrayBuffer() {
      return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
    },
    async json() {
      return JSON.parse(buffer.toString('utf8'));
    },
    body: null
  };
}

function requestOnce(url, options, redirectCount, resolve, reject) {
  const parsed = url instanceof URL ? url : new URL(String(url));
  const client = parsed.protocol === 'http:' ? http : https;
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    reject(new Error(`Unsupported URL protocol ${parsed.protocol}`));
    return;
  }

  const request = client.request(parsed, {
    method: options.method || 'GET',
    headers: {
      'accept': '*/*',
      ...(options.headers || {})
    },
    timeout: options.timeoutMs || DEFAULT_TIMEOUT_MS
  }, response => {
    const chunks = [];
    response.on('data', chunk => chunks.push(chunk));
    response.on('end', () => {
      try {
        const status = response.statusCode || 0;
        if ([301, 302, 303, 307, 308].includes(status) && response.headers.location && redirectCount < 5) {
          const nextUrl = new URL(response.headers.location, parsed);
          requestOnce(nextUrl, options, redirectCount + 1, resolve, reject);
          return;
        }
        const body = decodeBody(Buffer.concat(chunks), response.headers['content-encoding']);
        resolve(responseWrapper(body, response, parsed.toString()));
      } catch (error) {
        reject(error);
      }
    });
    response.on('error', reject);
  });

  request.on('timeout', () => {
    request.destroy(Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }));
  });
  request.on('error', reject);
  if (options.body) request.write(options.body);
  request.end();
}

function fetchWithTimeout(url, options = {}) {
  const timeoutMs = options.timeoutMs || DEFAULT_TIMEOUT_MS;
  const { timeoutMs: _timeoutMs, signal: _signal, ...fetchOptions } = options;
  return new Promise((resolve, reject) => {
    requestOnce(url, { ...fetchOptions, timeoutMs }, 0, resolve, reject);
  });
}

module.exports = { fetchWithTimeout, DEFAULT_TIMEOUT_MS };
