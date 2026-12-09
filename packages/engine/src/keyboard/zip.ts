import { inflateRawSync } from "node:zlib";

/** Why a package was refused; `message` is meant for the user. */
export class KeyboardImportError extends Error {
  override readonly name = "KeyboardImportError";
}

const MAX_ENTRIES = 1000;
const MAX_ENTRY_BYTES = 8 * 1024 * 1024;
const MAX_TOTAL_BYTES = 512 * 1024 * 1024;
const MAX_ARCHIVE_BYTES = 64 * 1024 * 1024;

export interface ZipEntry {
  name: string;
  read(): Buffer;
}

/**
 * Lists a ZIP in memory without extracting anything to disk. Refuses what a keyboard package never contains:
 * encryption, ZIP64, names that escape (`..`, absolute, backslash, NUL), duplicate names, oversized entries and
 * sizes that disagree with the data. An entry is inflated only when `read()` is called, with its output capped
 * at the declared size (itself capped).
 */
export function openZip(buf: Buffer): ZipEntry[] {
  if (buf.length > MAX_ARCHIVE_BYTES) throw new KeyboardImportError("the package is too large");
  const min = Math.max(0, buf.length - 22 - 0xffff);
  let eocd = -1;
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new KeyboardImportError("not a ZIP file (no end-of-archive record)");
  const count = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff)
    throw new KeyboardImportError("ZIP64 packages are not supported");
  if (count > MAX_ENTRIES)
    throw new KeyboardImportError(`the package has ${count} entries (limit ${MAX_ENTRIES})`);
  if (cdOffset + cdSize > eocd) throw new KeyboardImportError("the ZIP directory is out of range");

  const entries: ZipEntry[] = [];
  const seen = new Set<string>();
  let total = 0;
  let p = cdOffset;
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50)
      throw new KeyboardImportError("the ZIP directory is damaged");
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const usize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    if (p + 46 + nameLen > buf.length)
      throw new KeyboardImportError("the ZIP directory is damaged");
    const name = buf.toString("utf8", p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + commentLen;

    if (flags & 1) throw new KeyboardImportError(`${name} is encrypted`);
    if (csize === 0xffffffff || usize === 0xffffffff || local === 0xffffffff)
      throw new KeyboardImportError("ZIP64 packages are not supported");
    if (
      name.includes("\0") ||
      name.includes("\\") ||
      name.startsWith("/") ||
      /^[A-Za-z]:/.test(name) ||
      name.split("/").includes("..")
    )
      throw new KeyboardImportError(`unsafe entry name ${JSON.stringify(name)}`);
    if (seen.has(name)) throw new KeyboardImportError(`duplicate entry ${JSON.stringify(name)}`);
    seen.add(name);
    if (method !== 0 && method !== 8)
      throw new KeyboardImportError(`${name} uses compression method ${method}`);
    total += usize;
    if (total > MAX_TOTAL_BYTES)
      throw new KeyboardImportError("the package unpacks to too much data");

    entries.push({
      name,
      read() {
        if (usize > MAX_ENTRY_BYTES)
          throw new KeyboardImportError(`${name} is larger than ${MAX_ENTRY_BYTES} bytes`);
        if (local + 30 > buf.length || buf.readUInt32LE(local) !== 0x04034b50)
          throw new KeyboardImportError(`${name} has a damaged local header`);
        const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
        if (start + csize > buf.length)
          throw new KeyboardImportError(`${name} runs past the end of the file`);
        const raw = buf.subarray(start, start + csize);
        let out: Buffer;
        try {
          out = method === 0 ? raw : inflateRawSync(raw, { maxOutputLength: Math.max(usize, 1) });
        } catch {
          throw new KeyboardImportError(`${name} is damaged or larger than it declares`);
        }
        if (out.length !== usize)
          throw new KeyboardImportError(`${name} does not match its declared size`);
        return out;
      },
    });
  }
  return entries;
}
