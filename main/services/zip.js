const zlib = require('node:zlib');

function findEndOfCentralDirectory(buffer) {
  const minimumSize = 22;
  const maximumComment = 65535;
  const start = Math.max(0, buffer.length - minimumSize - maximumComment);
  for (let offset = buffer.length - minimumSize; offset >= start; offset -= 1) {
    if (buffer.readUInt32LE(offset) === 0x06054b50) return offset;
  }
  throw new Error('Invalid ZIP archive: end of central directory not found');
}

function readCentralDirectory(buffer) {
  const eocdOffset = findEndOfCentralDirectory(buffer);
  const entryCount = buffer.readUInt16LE(eocdOffset + 10);
  let offset = buffer.readUInt32LE(eocdOffset + 16);
  const entries = [];

  for (let index = 0; index < entryCount; index += 1) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) {
      throw new Error('Invalid ZIP archive: central directory entry mismatch');
    }
    const compressionMethod = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const uncompressedSize = buffer.readUInt32LE(offset + 24);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localHeaderOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.subarray(offset + 46, offset + 46 + nameLength).toString('utf8');
    entries.push({ name, compressionMethod, compressedSize, uncompressedSize, localHeaderOffset });
    offset += 46 + nameLength + extraLength + commentLength;
  }

  return entries;
}

function extractZipEntry(buffer, entry) {
  const localOffset = entry.localHeaderOffset;
  if (buffer.readUInt32LE(localOffset) !== 0x04034b50) {
    throw new Error(`Invalid ZIP archive: local header missing for ${entry.name}`);
  }
  const nameLength = buffer.readUInt16LE(localOffset + 26);
  const extraLength = buffer.readUInt16LE(localOffset + 28);
  const dataStart = localOffset + 30 + nameLength + extraLength;
  const compressed = buffer.subarray(dataStart, dataStart + entry.compressedSize);

  if (entry.compressionMethod === 0) return Buffer.from(compressed);
  if (entry.compressionMethod === 8) return zlib.inflateRawSync(compressed);
  throw new Error(`Unsupported ZIP compression method ${entry.compressionMethod} for ${entry.name}`);
}

function listZipEntries(buffer) {
  return readCentralDirectory(buffer).map(({ name, compressedSize, uncompressedSize }) => ({
    name, compressedSize, uncompressedSize
  }));
}

function extractZipText(buffer, wantedName) {
  const normalized = wantedName.replace(/\\/g, '/').toLowerCase();
  const entry = readCentralDirectory(buffer).find(item => item.name.replace(/\\/g, '/').toLowerCase() === normalized);
  if (!entry) throw new Error(`ZIP entry not found: ${wantedName}`);
  return extractZipEntry(buffer, entry).toString('utf8');
}

module.exports = { listZipEntries, extractZipText, extractZipEntry, readCentralDirectory };
