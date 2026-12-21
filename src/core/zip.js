/**
 * Pure zero-dependency PKZIP writer & reader for Minecraft Bedrock `.mcaddon` / `.mcpack` packages.
 * Uses Node.js `node:zlib` deflate-raw with standard CRC-32 checksums.
 */

import { deflateRawSync, inflateRawSync } from 'node:zlib';

const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  CRC_TABLE[i] = c >>> 0;
}

export function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function normalizeZipPath(p) {
  return String(p || '')
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .replace(/\/{2,}/g, '/');
}

/**
 * Create a valid PKZIP archive Buffer from `{ [relativePath]: string | Buffer | Uint8Array }`.
 * Deterministic key ordering ensures reproducible builds.
 */
export function buildZipBuffer(entriesMap) {
  const names = Object.keys(entriesMap).sort();
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  // Fixed DOS timestamp (2026-01-01 00:00:00) for deterministic output
  const dosTime = 0x0000;
  const dosDate = ((2026 - 1980) << 9) | (1 << 5) | 1;

  for (const rawName of names) {
    const name = normalizeZipPath(rawName);
    if (!name || name.endsWith('/')) continue;
    if (name.split('/').some((seg) => seg === '..')) {
      throw new Error(`Unsafe zip entry path: '${rawName}'`);
    }
    const raw = entriesMap[rawName];
    const data = Buffer.isBuffer(raw)
      ? raw
      : (raw instanceof Uint8Array ? Buffer.from(raw) : Buffer.from(String(raw), 'utf8'));
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = crc32(data);
    const compressed = deflateRawSync(data, { level: 6 });
    const useStore = compressed.length >= data.length;
    const payload = useStore ? data : compressed;
    const method = useStore ? 0 : 8;

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 flag
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    nameBuf.copy(local, 30);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(dosTime, 12);
    central.writeUInt16LE(dosDate, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(payload.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);

    localParts.push(local, payload);
    centralParts.push(central);
    offset += local.length + payload.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(centralParts.length, 8);
  eocd.writeUInt16LE(centralParts.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

/**
 * Parse a PKZIP Buffer back into `{ [path]: Buffer }`, verifying CRC-32 checksums.
 */
export function readZipBuffer(zipBuf) {
  const buf = Buffer.isBuffer(zipBuf) ? zipBuf : Buffer.from(zipBuf);
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) throw new Error('Invalid ZIP buffer: EOCD record not found');
  const total = buf.readUInt16LE(eocdOffset + 10);
  let ptr = buf.readUInt32LE(eocdOffset + 16);
  const out = {};
  for (let i = 0; i < total; i++) {
    if (buf.readUInt32LE(ptr) !== 0x02014b50) throw new Error('Corrupt ZIP central directory header');
    const method = buf.readUInt16LE(ptr + 10);
    const expectedCrc = buf.readUInt32LE(ptr + 16);
    const compSize = buf.readUInt32LE(ptr + 20);
    const nameLen = buf.readUInt16LE(ptr + 28);
    const extraLen = buf.readUInt16LE(ptr + 30);
    const commentLen = buf.readUInt16LE(ptr + 32);
    const localOff = buf.readUInt32LE(ptr + 42);
    const name = buf.subarray(ptr + 46, ptr + 46 + nameLen).toString('utf8');
    ptr += 46 + nameLen + extraLen + commentLen;

    const lNameLen = buf.readUInt16LE(localOff + 26);
    const lExtraLen = buf.readUInt16LE(localOff + 28);
    const dataStart = localOff + 30 + lNameLen + lExtraLen;
    const compData = buf.subarray(dataStart, dataStart + compSize);
    const raw = method === 0 ? Buffer.from(compData) : method === 8 ? inflateRawSync(compData) : null;
    if (!raw) throw new Error(`Unsupported ZIP compression method ${method} for '${name}'`);
    if (crc32(raw) !== expectedCrc) throw new Error(`CRC-32 mismatch for '${name}'`);
    out[name] = raw;
  }
  return out;
}

/**
 * Filter a pack artifact map down to runtime-only Minecraft Bedrock files (excludes dev exports/previews/bbmodel).
 */
export function filterRuntimePackArtifacts(artifacts) {
  const out = {};
  for (const [k, v] of Object.entries(artifacts || {})) {
    const norm = normalizeZipPath(k);
    if (
      norm.startsWith('source/')
      || norm.startsWith('exports/')
      || norm.startsWith('previews/')
      || norm.toLowerCase().endsWith('.bbmodel')
    ) {
      continue;
    }
    out[norm] = v;
  }
  return out;
}

/**
 * Package Resource Pack + Behavior Pack maps into a clean `.mcaddon` ZIP Buffer.
 * Uses `<name>_rp/` and `<name>_bp/` top-level folders (standard Bedrock `.mcaddon` layout).
 */
export function buildMcaddonBuffer({ name = 'mob', rpFiles = {}, bpFiles = null, includeNestedMcpack = false } = {}) {
  const safe = String(name).replace(/[^a-zA-Z0-9._-]/g, '_').toLowerCase();
  const cleanRp = filterRuntimePackArtifacts(rpFiles);
  const cleanBp = bpFiles ? filterRuntimePackArtifacts(bpFiles) : null;
  const archiveMap = {};
  if (includeNestedMcpack) {
    archiveMap[`${safe}_rp.mcpack`] = buildZipBuffer(cleanRp);
    if (cleanBp && Object.keys(cleanBp).length > 0) {
      archiveMap[`${safe}_bp.mcpack`] = buildZipBuffer(cleanBp);
    }
  } else {
    for (const [rel, content] of Object.entries(cleanRp)) {
      archiveMap[`${safe}_rp/${rel}`] = content;
    }
    if (cleanBp && Object.keys(cleanBp).length > 0) {
      for (const [rel, content] of Object.entries(cleanBp)) {
        archiveMap[`${safe}_bp/${rel}`] = content;
      }
    }
  }
  return buildZipBuffer(archiveMap);
}
