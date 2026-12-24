import { createReadStream } from "node:fs";
import { type FileHandle, open } from "node:fs/promises";
import { Readable, Transform } from "node:stream";
import { Inflate } from "fflate";

/** Why a package was refused; `message` is meant for the user. */
export class KeyboardImportError extends Error {
  override readonly name = "KeyboardImportError";
}

export interface ZipLimits {
  /** Entries in the archive. */
  maxEntries: number;
  /** Declared uncompressed bytes of one entry. */
  maxEntryBytes: number;
  /** Declared uncompressed bytes of all entries. */
  maxTotalBytes: number;
  /** Bytes of the archive itself. */
  maxArchiveBytes: number;
}

/** What a keyboard package needs. */
export const KEYBOARD_ZIP_LIMITS: ZipLimits = {
  maxEntries: 1000,
  maxEntryBytes: 8 * 1024 * 1024,
  maxTotalBytes: 512 * 1024 * 1024,
  maxArchiveBytes: 64 * 1024 * 1024,
};

export interface ZipEntry {
  name: string;
  /** A symbolic link (Unix mode in the directory entry); a caller that writes files should refuse it. */
  symlink: boolean;
  read(): Buffer;
}

export interface StreamingZipEntry {
  name: string;
  /** A symbolic link (Unix mode in the directory entry); a caller that writes files should refuse it. */
  symlink: boolean;
  isDirectory: boolean;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  localOffset: number;
}

export interface StreamingZip {
  readonly entries: readonly StreamingZipEntry[];
  openReadStream(entry: StreamingZipEntry): Promise<NodeJS.ReadableStream>;
  close(): Promise<void>;
}

const MAX_EOCD_SEARCH = 22 + 0xffff;
const EOCD_SIG = 0x06054b50;
const CD_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;

function findEocd(
  tail: Buffer,
  tailStart: number,
  archiveSize: number,
): { count: number; cdSize: number; cdOffset: number } {
  let eocd = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tail.readUInt32LE(i) === EOCD_SIG) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new KeyboardImportError("not a ZIP file (no end-of-archive record)");
  const count = tail.readUInt16LE(eocd + 10);
  const cdSize = tail.readUInt32LE(eocd + 12);
  const cdOffset = tail.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff)
    throw new KeyboardImportError("ZIP64 packages are not supported");
  const absEocd = tailStart + eocd;
  if (cdOffset + cdSize > absEocd || cdOffset + cdSize > archiveSize)
    throw new KeyboardImportError("the ZIP directory is out of range");
  return { count, cdSize, cdOffset };
}

function validateEntryName(name: string): void {
  if (
    name.includes("\0") ||
    name.includes("\\") ||
    name.startsWith("/") ||
    /^[A-Za-z]:/.test(name) ||
    name.split("/").includes("..")
  ) {
    throw new KeyboardImportError(`unsafe entry name ${JSON.stringify(name)}`);
  }
}

/**
 * Parses and validates every Central Directory record before any entry is inflated.
 * Refuses encryption, ZIP64, escaping paths, duplicate/case-colliding names, unknown compression methods,
 * oversized entries, and excessive entry counts or total declared bytes.
 */
function parseCentralDirectory(cd: Buffer, count: number, limits: ZipLimits): StreamingZipEntry[] {
  if (count > limits.maxEntries) {
    throw new KeyboardImportError(`the package has ${count} entries (limit ${limits.maxEntries})`);
  }
  const entries: StreamingZipEntry[] = [];
  const seen = new Set<string>();
  const seenFolded = new Map<string, string>();
  let total = 0;
  let p = 0;
  for (let n = 0; n < count; n++) {
    if (p + 46 > cd.length || cd.readUInt32LE(p) !== CD_SIG)
      throw new KeyboardImportError("the ZIP directory is damaged");
    const flags = cd.readUInt16LE(p + 8);
    const method = cd.readUInt16LE(p + 10);
    const csize = cd.readUInt32LE(p + 20);
    const usize = cd.readUInt32LE(p + 24);
    const nameLen = cd.readUInt16LE(p + 28);
    const extraLen = cd.readUInt16LE(p + 30);
    const commentLen = cd.readUInt16LE(p + 32);
    const external = cd.readUInt32LE(p + 38);
    const localOffset = cd.readUInt32LE(p + 42);
    if (p + 46 + nameLen > cd.length) throw new KeyboardImportError("the ZIP directory is damaged");
    const name = cd.toString("utf8", p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + commentLen;

    if (flags & 1) throw new KeyboardImportError(`${name} is encrypted`);
    if (csize === 0xffffffff || usize === 0xffffffff || localOffset === 0xffffffff)
      throw new KeyboardImportError("ZIP64 packages are not supported");
    validateEntryName(name);
    if (seen.has(name)) throw new KeyboardImportError(`duplicate entry ${JSON.stringify(name)}`);
    seen.add(name);
    // Names that differ only in case overwrite each other on Windows and macOS.
    const folded = name.toLowerCase();
    const clash = seenFolded.get(folded);
    if (clash !== undefined) {
      throw new KeyboardImportError(
        `entries ${JSON.stringify(clash)} and ${JSON.stringify(name)} differ only in case`,
      );
    }
    seenFolded.set(folded, name);
    if (method !== 0 && method !== 8)
      throw new KeyboardImportError(`${name} uses compression method ${method}`);
    // Declared sizes are refused here, before anything is inflated.
    if (usize > limits.maxEntryBytes)
      throw new KeyboardImportError(`${name} is larger than ${limits.maxEntryBytes} bytes`);
    total += usize;
    if (total > limits.maxTotalBytes)
      throw new KeyboardImportError("the package unpacks to too much data");
    const symlink = ((external >>> 16) & 0o170000) === 0o120000;
    entries.push({
      name,
      symlink,
      isDirectory: name.endsWith("/"),
      method,
      compressedSize: csize,
      uncompressedSize: usize,
      localOffset,
    });
  }
  return entries;
}

function dataStartFromLocalHeader(
  localHeader: Buffer,
  localOffset: number,
  compressedSize: number,
  archiveSize: number,
  name: string,
): number {
  if (localHeader.length < 30 || localHeader.readUInt32LE(0) !== LOCAL_SIG)
    throw new KeyboardImportError(`${name} has a damaged local header`);
  const start = localOffset + 30 + localHeader.readUInt16LE(26) + localHeader.readUInt16LE(28);
  if (start + compressedSize > archiveSize)
    throw new KeyboardImportError(`${name} runs past the end of the file`);
  return start;
}

/** Inflates raw DEFLATE bytes via `fflate.Inflate`, failing immediately if output exceeds `expectedSize`. */
function inflateBounded(raw: Uint8Array, expectedSize: number, name: string): Buffer {
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    const inflater = new Inflate((chunk) => {
      total += chunk.length;
      if (total > expectedSize) {
        throw new KeyboardImportError(`${name} is damaged or larger than it declares`);
      }
      if (chunk.length > 0) chunks.push(chunk);
    });
    inflater.push(raw, true);
  } catch (e) {
    if (e instanceof KeyboardImportError) throw e;
    throw new KeyboardImportError(`${name} is damaged or larger than it declares`);
  }
  if (total !== expectedSize)
    throw new KeyboardImportError(`${name} does not match its declared size`);
  return chunks.length === 0 ? Buffer.alloc(0) : Buffer.concat(chunks, total);
}

/** Creates a constant-memory Node Transform that decodes a ZIP entry via `fflate.Inflate` (or passthrough). */
function createEntryTransform(method: number, expectedSize: number, name: string): Transform {
  let written = 0;
  if (method === 0) {
    return new Transform({
      transform(chunk: Buffer, _enc, cb) {
        written += chunk.length;
        if (written > expectedSize) {
          return cb(new KeyboardImportError(`${name} is damaged or larger than it declares`));
        }
        cb(null, chunk);
      },
      flush(cb) {
        if (written !== expectedSize) {
          return cb(new KeyboardImportError(`${name} does not match its declared size`));
        }
        cb();
      },
    });
  }
  let inflater: Inflate;
  let failed: Error | undefined;
  return new Transform({
    construct(cb) {
      inflater = new Inflate((out) => {
        if (failed) return;
        written += out.length;
        if (written > expectedSize) {
          failed = new KeyboardImportError(`${name} is damaged or larger than it declares`);
          return;
        }
        if (out.length > 0) this.push(Buffer.from(out.buffer, out.byteOffset, out.byteLength));
      });
      cb();
    },
    transform(chunk: Buffer, _enc, cb) {
      try {
        inflater.push(chunk, false);
      } catch (e) {
        failed =
          e instanceof KeyboardImportError
            ? e
            : new KeyboardImportError(`${name} is damaged or larger than it declares`);
      }
      cb(failed);
    },
    flush(cb) {
      try {
        inflater.push(new Uint8Array(0), true);
      } catch (e) {
        failed =
          e instanceof KeyboardImportError
            ? e
            : new KeyboardImportError(`${name} is damaged or larger than it declares`);
      }
      if (!failed && written !== expectedSize) {
        failed = new KeyboardImportError(`${name} does not match its declared size`);
      }
      cb(failed);
    },
  });
}

/**
 * Lists a ZIP in memory without extracting anything to disk. Refuses what a keyboard package never contains:
 * encryption, ZIP64, names that escape (`..`, absolute, backslash, NUL), duplicate and case-colliding names,
 * oversized entries and entry counts (by declared size, before inflating) and sizes that disagree with the data.
 * An entry is inflated via `fflate.Inflate` only when `read()` is called, with its output capped at the declared
 * size (itself capped by `limits`).
 */
export function openZip(buf: Buffer, limits: ZipLimits = KEYBOARD_ZIP_LIMITS): ZipEntry[] {
  if (buf.length > limits.maxArchiveBytes)
    throw new KeyboardImportError("the package is too large");
  const tailStart = Math.max(0, buf.length - MAX_EOCD_SEARCH);
  const { count, cdSize, cdOffset } = findEocd(buf.subarray(tailStart), tailStart, buf.length);
  const rawEntries = parseCentralDirectory(
    buf.subarray(cdOffset, cdOffset + cdSize),
    count,
    limits,
  );
  return rawEntries.map((entry) => ({
    name: entry.name,
    symlink: entry.symlink,
    read() {
      const start = dataStartFromLocalHeader(
        buf.subarray(entry.localOffset, entry.localOffset + 30),
        entry.localOffset,
        entry.compressedSize,
        buf.length,
        entry.name,
      );
      const raw = buf.subarray(start, start + entry.compressedSize);
      if (entry.method === 0) {
        if (raw.length !== entry.uncompressedSize)
          throw new KeyboardImportError(`${entry.name} does not match its declared size`);
        return raw;
      }
      return inflateBounded(raw, entry.uncompressedSize, entry.name);
    },
  }));
}

async function readExact(fh: FileHandle, length: number, position: number): Promise<Buffer> {
  const buf = Buffer.allocUnsafe(length);
  let offset = 0;
  while (offset < length) {
    const { bytesRead } = await fh.read(buf, offset, length - offset, position + offset);
    if (bytesRead === 0) return buf.subarray(0, offset);
    offset += bytesRead;
  }
  return buf;
}

/**
 * Opens a ZIP on disk for streaming extraction backed by `fflate.Inflate`.
 * Reads only the EOCD record and Central Directory into memory, validating every entry's path safety,
 * uniqueness, compression method, encryption flag, and declared limits before any data is read.
 */
export async function openZipFile(
  file: string,
  limits: ZipLimits = {
    maxEntries: 200_000,
    maxEntryBytes: Number.MAX_SAFE_INTEGER,
    maxTotalBytes: Number.MAX_SAFE_INTEGER,
    maxArchiveBytes: Number.MAX_SAFE_INTEGER,
  },
): Promise<StreamingZip> {
  const fh = await open(file, "r");
  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    await fh.close();
  };
  try {
    const st = await fh.stat();
    const archiveSize = st.size;
    if (archiveSize > limits.maxArchiveBytes)
      throw new KeyboardImportError("the package is too large");
    if (archiveSize < 22)
      throw new KeyboardImportError("not a ZIP file (no end-of-archive record)");
    const tailStart = Math.max(0, archiveSize - MAX_EOCD_SEARCH);
    const tail = await readExact(fh, archiveSize - tailStart, tailStart);
    const { count, cdSize, cdOffset } = findEocd(tail, tailStart, archiveSize);
    const cd = await readExact(fh, cdSize, cdOffset);
    if (cd.length !== cdSize) throw new KeyboardImportError("the ZIP directory is damaged");
    const entries = parseCentralDirectory(cd, count, limits);

    return {
      entries,
      close,
      async openReadStream(entry: StreamingZipEntry): Promise<NodeJS.ReadableStream> {
        if (entry.localOffset + 30 > archiveSize)
          throw new KeyboardImportError(`${entry.name} has a damaged local header`);
        const localHeader = await readExact(fh, 30, entry.localOffset);
        const start = dataStartFromLocalHeader(
          localHeader,
          entry.localOffset,
          entry.compressedSize,
          archiveSize,
          entry.name,
        );
        if (entry.compressedSize === 0 && entry.method === 0) {
          if (entry.uncompressedSize !== 0)
            throw new KeyboardImportError(`${entry.name} does not match its declared size`);
          return Readable.from([]);
        }
        const source = createReadStream(file, {
          start,
          end: start + entry.compressedSize - 1,
        });
        const transform = createEntryTransform(entry.method, entry.uncompressedSize, entry.name);
        source.on("error", (err) => transform.destroy(err));
        return source.pipe(transform);
      },
    };
  } catch (e) {
    await close();
    throw e;
  }
}
