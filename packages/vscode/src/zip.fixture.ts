import { crc32, deflateRawSync } from "node:zlib";

// A small ZIP writer for tests (stored or deflated entries, optional symlink mode or a lying declared size).
// Same as the engine test helper; vscode cannot import across the package rootDir.
export interface ZipFile {
  name: string;
  data: Buffer;
  method?: 0 | 8;
  flags?: number;
  /** Declared uncompressed size when it should differ from the data (a lying archive). */
  declaredSize?: number;
  /** Mark the entry as a Unix symbolic link in its directory entry. */
  symlink?: boolean;
}

export function makeZip(files: ZipFile[]): Buffer {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let off = 0;
  for (const f of files) {
    const name = Buffer.from(f.name);
    const method = f.method ?? 8;
    const body = method === 8 ? deflateRawSync(f.data) : f.data;
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(f.flags ?? 0, 6);
    lh.writeUInt16LE(method, 8);
    lh.writeUInt32LE(crc32(f.data), 14);
    lh.writeUInt32LE(body.length, 18);
    lh.writeUInt32LE(f.declaredSize ?? f.data.length, 22);
    lh.writeUInt16LE(name.length, 26);
    parts.push(lh, name, body);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(f.symlink ? (3 << 8) | 20 : 20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(f.flags ?? 0, 8);
    ch.writeUInt16LE(method, 10);
    ch.writeUInt32LE(crc32(f.data), 16);
    ch.writeUInt32LE(body.length, 20);
    ch.writeUInt32LE(f.declaredSize ?? f.data.length, 24);
    ch.writeUInt16LE(name.length, 28);
    if (f.symlink) ch.writeUInt32LE((0o120777 << 16) >>> 0, 38);
    ch.writeUInt32LE(off, 42);
    central.push(ch, name);
    off += 30 + name.length + body.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(off, 16);
  return Buffer.concat([...parts, cd, end]);
}
