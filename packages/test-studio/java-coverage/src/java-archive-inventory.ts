export type JavaArchiveFormat = 'jar' | 'war' | 'zip';
export type JavaArchiveCompression = 'stored' | 'deflate' | 'unsupported';
export type JavaArchiveEntryKind =
  | 'directory'
  | 'manifest'
  | 'deployment_descriptor'
  | 'application_class'
  | 'class'
  | 'dependency_jar'
  | 'nested_jar'
  | 'web_inf'
  | 'meta_inf'
  | 'file';

export interface JavaArchiveEntry {
  path: string;
  normalizedPath: string;
  kind: JavaArchiveEntryKind;
  compression: JavaArchiveCompression;
  compressionMethod: number;
  compressedSize: number;
  uncompressedSize: number;
  flags: number;
  encrypted: boolean;
  symlink: boolean;
  safePath: boolean;
  duplicatePath: boolean;
  localHeaderOffset: number;
}

export interface JavaArchiveInventory {
  format: JavaArchiveFormat;
  entryCount: number;
  totalCompressedSize: number;
  totalUncompressedSize: number;
  entries: JavaArchiveEntry[];
  diagnostics: string[];
}

export interface JavaArchiveInventoryOptions {
  /** Maximum complete archive size. Defaults to 128 MiB. */
  maxBytes?: number;
  /** Maximum number of central-directory entries. Defaults to 20,000. */
  maxEntries?: number;
  /** Maximum declared uncompressed size of one entry. Defaults to 64 MiB. */
  maxEntryUncompressedBytes?: number;
  /** Maximum sum of declared uncompressed sizes. Defaults to 512 MiB. */
  maxTotalUncompressedBytes?: number;
  /** Maximum declared uncompressed/compressed ratio. Defaults to 200. */
  maxCompressionRatio?: number;
  /** Optional original filename used only to label JAR/WAR/ZIP format. */
  fileName?: string;
}

const DEFAULTS = {
  maxBytes: 128 * 1024 * 1024,
  maxEntries: 20_000,
  maxEntryUncompressedBytes: 64 * 1024 * 1024,
  maxTotalUncompressedBytes: 512 * 1024 * 1024,
  maxCompressionRatio: 200,
} as const;

class ZipReader {
  offset = 0;
  constructor(readonly bytes: Uint8Array, readonly end = bytes.length) {}

  ensure(length: number): void {
    if (!Number.isSafeInteger(length) || length < 0 || this.offset + length > this.end) {
      throw new Error('Truncated or invalid ZIP archive structure');
    }
  }

  u2(): number {
    this.ensure(2);
    const value = this.bytes[this.offset]! | (this.bytes[this.offset + 1]! << 8);
    this.offset += 2;
    return value;
  }

  u4(): number {
    this.ensure(4);
    const value = this.bytes[this.offset]!
      + this.bytes[this.offset + 1]! * 0x100
      + this.bytes[this.offset + 2]! * 0x10000
      + this.bytes[this.offset + 3]! * 0x1000000;
    this.offset += 4;
    return value;
  }

  take(length: number): Uint8Array {
    this.ensure(length);
    const value = this.bytes.subarray(this.offset, this.offset + length);
    this.offset += length;
    return value;
  }

  seek(offset: number): void {
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > this.end) {
      throw new Error('Invalid ZIP archive offset');
    }
    this.offset = offset;
  }
}

function readU2(bytes: Uint8Array, offset: number): number {
  if (offset < 0 || offset + 2 > bytes.length) throw new Error('Truncated ZIP archive');
  return bytes[offset]! | (bytes[offset + 1]! << 8);
}

function readU4(bytes: Uint8Array, offset: number): number {
  if (offset < 0 || offset + 4 > bytes.length) throw new Error('Truncated ZIP archive');
  return bytes[offset]! + bytes[offset + 1]! * 0x100
    + bytes[offset + 2]! * 0x10000 + bytes[offset + 3]! * 0x1000000;
}

function findEndRecord(bytes: Uint8Array): number {
  const minimum = Math.max(0, bytes.length - 22 - 0xffff);
  for (let offset = bytes.length - 22; offset >= minimum; offset--) {
    if (readU4(bytes, offset) !== 0x06054b50) continue;
    const commentLength = readU2(bytes, offset + 20);
    if (offset + 22 + commentLength === bytes.length) return offset;
  }
  throw new Error('ZIP end-of-central-directory record was not found');
}

function decodeEntryName(bytes: Uint8Array, utf8: boolean): string {
  if (!utf8 && bytes.some(byte => byte > 0x7f)) {
    throw new Error('ZIP entry uses a legacy filename encoding; only ASCII or UTF-8 names are supported');
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new Error('ZIP entry filename is not valid UTF-8');
  }
}

function normalizeEntryPath(path: string): { normalizedPath: string; safe: boolean } {
  const normalizedPath = path.replace(/\\/g, '/');
  const segments = normalizedPath.split('/');
  const safe = !normalizedPath.includes('\0')
    && !normalizedPath.startsWith('/')
    && !/^[a-zA-Z]:/.test(normalizedPath)
    && !segments.some(segment => segment === '..' || segment === '.');
  return { normalizedPath, safe };
}

function classifyEntry(path: string, directory: boolean): JavaArchiveEntryKind {
  const normalized = path.replace(/\\/g, '/');
  const upper = normalized.toUpperCase();
  if (directory || normalized.endsWith('/')) return 'directory';
  if (upper === 'META-INF/MANIFEST.MF') return 'manifest';
  if (upper === 'WEB-INF/WEB.XML') return 'deployment_descriptor';
  if (upper.startsWith('WEB-INF/CLASSES/') && upper.endsWith('.CLASS')) return 'application_class';
  if (upper.startsWith('WEB-INF/LIB/') && upper.endsWith('.JAR')) return 'dependency_jar';
  if (upper === 'WEB-INF' || upper.startsWith('WEB-INF/')) return 'web_inf';
  if (upper === 'META-INF' || upper.startsWith('META-INF/')) return 'meta_inf';
  if (upper.endsWith('.CLASS')) return 'class';
  if (upper.endsWith('.JAR')) return 'nested_jar';
  return 'file';
}

function positiveInteger(value: number | undefined, fallback: number, name: string): number {
  const selected = value ?? fallback;
  if (!Number.isSafeInteger(selected) || selected <= 0) {
    throw new Error(`Invalid Java archive option: ${name}`);
  }
  return selected;
}

/**
 * Inspects ZIP central-directory metadata for JAR/WAR files.
 * It never extracts, inflates, writes, loads, or executes archive contents.
 * ZIP64, multi-disk archives, encrypted entries, and unsafe paths are not trusted.
 */
export function inspectJavaArchive(
  bytes: Uint8Array,
  options: JavaArchiveInventoryOptions = {},
): JavaArchiveInventory {
  const maxBytes = positiveInteger(options.maxBytes, DEFAULTS.maxBytes, 'maxBytes');
  const maxEntries = positiveInteger(options.maxEntries, DEFAULTS.maxEntries, 'maxEntries');
  const maxEntryUncompressedBytes = positiveInteger(
    options.maxEntryUncompressedBytes, DEFAULTS.maxEntryUncompressedBytes, 'maxEntryUncompressedBytes',
  );
  const maxTotalUncompressedBytes = positiveInteger(
    options.maxTotalUncompressedBytes, DEFAULTS.maxTotalUncompressedBytes, 'maxTotalUncompressedBytes',
  );
  const maxCompressionRatio = options.maxCompressionRatio ?? DEFAULTS.maxCompressionRatio;
  if (!Number.isFinite(maxCompressionRatio) || maxCompressionRatio < 1) {
    throw new Error('Invalid Java archive option: maxCompressionRatio');
  }
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 22 || bytes.byteLength > maxBytes) {
    throw new Error('Java archive is empty, truncated, or exceeds the configured archive size limit');
  }

  const endOffset = findEndRecord(bytes);
  const end = new ZipReader(bytes);
  end.seek(endOffset + 4);
  const diskNumber = end.u2();
  const centralDisk = end.u2();
  const entriesOnDisk = end.u2();
  const entryCount = end.u2();
  const centralSize = end.u4();
  const centralOffset = end.u4();
  end.u2(); // archive comment length was validated by findEndRecord

  if (diskNumber !== 0 || centralDisk !== 0 || entriesOnDisk !== entryCount) {
    throw new Error('Multi-disk ZIP archives are not supported');
  }
  if (entryCount === 0xffff || centralSize === 0xffffffff || centralOffset === 0xffffffff) {
    throw new Error('ZIP64 archives are not supported');
  }
  if (entryCount > maxEntries) throw new Error('ZIP archive exceeds the configured entry-count limit');
  if (centralOffset + centralSize > endOffset) throw new Error('ZIP central directory overlaps the end record');

  const central = new ZipReader(bytes, centralOffset + centralSize);
  central.seek(centralOffset);
  const entries: JavaArchiveEntry[] = [];
  const diagnostics: string[] = [];
  const seen = new Set<string>();
  const dataRanges: Array<{ start: number; end: number }> = [];
  let totalCompressedSize = 0;
  let totalUncompressedSize = 0;

  for (let index = 0; index < entryCount; index++) {
    if (central.u4() !== 0x02014b50) throw new Error('Invalid ZIP central-directory entry signature');
    const versionMadeBy = central.u2();
    central.u2(); // version needed
    const flags = central.u2();
    const compressionMethod = central.u2();
    central.u2(); central.u2(); // modification time/date
    const centralCrc = central.u4(); // CRC-32
    const compressedSize = central.u4();
    const uncompressedSize = central.u4();
    const nameLength = central.u2();
    const extraLength = central.u2();
    const commentLength = central.u2();
    const diskStart = central.u2();
    central.u2(); // internal attributes
    const externalAttributes = central.u4();
    const localHeaderOffset = central.u4();

    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localHeaderOffset === 0xffffffff) {
      throw new Error('ZIP64 entry metadata is not supported');
    }
    if (diskStart !== 0) throw new Error('Multi-disk ZIP entries are not supported');
    if (nameLength === 0) throw new Error('ZIP entry has an empty filename');
    const rawName = central.take(nameLength);
    central.take(extraLength);
    central.take(commentLength);
    const path = decodeEntryName(rawName, (flags & 0x0800) !== 0);
    const normalized = normalizeEntryPath(path);
    const unixMode = versionMadeBy >>> 8 === 3 ? externalAttributes >>> 16 : 0;
    const symlink = (unixMode & 0xf000) === 0xa000;
    const directory = path.endsWith('/') || (externalAttributes & 0x10) !== 0;
    const encrypted = (flags & 0x0041) !== 0;
    const duplicatePath = seen.has(normalized.normalizedPath);
    seen.add(normalized.normalizedPath);

    if (uncompressedSize > maxEntryUncompressedBytes) {
      throw new Error(`ZIP entry exceeds the configured uncompressed-size limit: ${path}`);
    }
    totalCompressedSize += compressedSize;
    totalUncompressedSize += uncompressedSize;
    if (!Number.isSafeInteger(totalCompressedSize) || !Number.isSafeInteger(totalUncompressedSize)
      || totalUncompressedSize > maxTotalUncompressedBytes) {
      throw new Error('ZIP archive exceeds the configured total uncompressed-size limit');
    }
    const ratio = compressedSize === 0
      ? (uncompressedSize === 0 ? 1 : Number.POSITIVE_INFINITY)
      : uncompressedSize / compressedSize;
    if (ratio > maxCompressionRatio) throw new Error(`ZIP entry exceeds the configured compression-ratio limit: ${path}`);

    if (localHeaderOffset >= centralOffset) throw new Error(`ZIP local header offset is outside the file-data region: ${path}`);
    const local = new ZipReader(bytes, centralOffset);
    local.seek(localHeaderOffset);
    if (local.u4() !== 0x04034b50) throw new Error(`Invalid ZIP local-header signature: ${path}`);
    local.u2(); // version needed
    const localFlags = local.u2();
    const localMethod = local.u2();
    local.u2(); local.u2(); // modification time/date
    const localCrc = local.u4();
    const localCompressed = local.u4();
    const localUncompressed = local.u4();
    const localNameLength = local.u2();
    const localExtraLength = local.u2();
    const localName = local.take(localNameLength);
    local.take(localExtraLength);
    if (localFlags !== flags || localMethod !== compressionMethod
      || localName.length !== rawName.length || localName.some((byte, i) => byte !== rawName[i])) {
      throw new Error(`ZIP local and central headers disagree: ${path}`);
    }
    if ((flags & 0x0008) === 0
      && (localCrc !== centralCrc || localCompressed !== compressedSize || localUncompressed !== uncompressedSize)) {
      throw new Error(`ZIP local and central metadata disagree: ${path}`);
    }
    const dataStart = local.offset;
    let dataEnd = dataStart + compressedSize;
    if (dataEnd > centralOffset) throw new Error(`ZIP entry data overlaps the central directory: ${path}`);
    if ((flags & 0x0008) !== 0) {
      let descriptorOffset = dataEnd;
      if (descriptorOffset + 4 <= centralOffset && readU4(bytes, descriptorOffset) === 0x08074b50) descriptorOffset += 4;
      if (descriptorOffset + 12 > centralOffset
        || readU4(bytes, descriptorOffset) !== centralCrc
        || readU4(bytes, descriptorOffset + 4) !== compressedSize
        || readU4(bytes, descriptorOffset + 8) !== uncompressedSize) {
        throw new Error(`Invalid ZIP data descriptor: ${path}`);
      }
      dataEnd = descriptorOffset + 12;
    }
    dataRanges.push({ start: localHeaderOffset, end: dataEnd });

    if (!normalized.safe) diagnostics.push(`Unsafe archive path: ${path}`);
    if (duplicatePath) diagnostics.push(`Duplicate archive path: ${path}`);
    if (encrypted) diagnostics.push(`Encrypted archive entry is not readable: ${path}`);
    if (symlink) diagnostics.push(`Symbolic-link archive entry is not followed: ${path}`);

    entries.push({
      path,
      normalizedPath: normalized.normalizedPath,
      kind: classifyEntry(normalized.normalizedPath, directory),
      compression: compressionMethod === 0 ? 'stored' : compressionMethod === 8 ? 'deflate' : 'unsupported',
      compressionMethod,
      compressedSize,
      uncompressedSize,
      flags,
      encrypted,
      symlink,
      safePath: normalized.safe,
      duplicatePath,
      localHeaderOffset,
    });
  }

  if (central.offset !== centralOffset + centralSize) {
    throw new Error('ZIP central-directory size does not match its entries');
  }
  dataRanges.sort((a, b) => a.start - b.start);
  for (let i = 1; i < dataRanges.length; i++) {
    if (dataRanges[i]!.start < dataRanges[i - 1]!.end) {
      throw new Error('ZIP local entry data ranges overlap');
    }
  }

  const fileName = options.fileName?.toLowerCase() ?? '';
  const format: JavaArchiveFormat = fileName.endsWith('.war') ? 'war' : fileName.endsWith('.jar') ? 'jar' : 'zip';
  return { format, entryCount, totalCompressedSize, totalUncompressedSize, entries, diagnostics };
}
