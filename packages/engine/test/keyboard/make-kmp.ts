import { crc32, deflateRawSync } from "node:zlib";

// Test-only builders: a tiny compiled Keyman keyboard (.kmx) and a .kmp (ZIP) around it. Written for these tests,
// so no third-party keyboard ships in the repo. Layout of the .kmx: keyman common/include/kmx_file.h.
const VK = (c: string) => c.charCodeAt(0);
const ISVK = 0x4000;
const NCAPS = 0x0200;

export interface Rule {
  vk: number;
  flags: number;
  out: string;
  context?: string;
}

/** AZERTY-like swaps plus an AltGr and a Shift rule and a dead-key style context rule. */
export const FIXTURE_RULES: Rule[] = [
  { vk: VK("Q"), flags: ISVK | NCAPS, out: "a" },
  { vk: VK("A"), flags: ISVK | NCAPS, out: "q" },
  { vk: VK("W"), flags: ISVK | NCAPS, out: "z" },
  { vk: VK("Z"), flags: ISVK | NCAPS, out: "w" },
  { vk: VK("Q"), flags: ISVK | NCAPS | 0x10, out: "A" },
  { vk: VK("A"), flags: ISVK | NCAPS | 0x10, out: "Q" },
  { vk: VK("E"), flags: ISVK | NCAPS | 0x08, out: "\u1eb9" }, // AltGr+E = e with dot below
  { vk: VK("Q"), flags: ISVK | 0x0100, out: "A" }, // the caps variant is ignored
  { vk: VK("S"), flags: ISVK | NCAPS, out: "x", context: "n" }, // context rule: ignored
  { vk: VK("D"), flags: ISVK | NCAPS, out: "\uffff\x04\x01" }, // dead key code: ignored
];

function u16z(s: string): Buffer {
  return Buffer.concat([Buffer.from(s, "utf16le"), Buffer.alloc(2)]);
}

export function makeKmx(rules: Rule[]): Buffer {
  const header = 64;
  const storeSize = 12;
  const groupSize = 24;
  const keySize = 20;
  const stores = 0; // none
  const groupOff = header;
  const keyOff = groupOff + groupSize * 2;
  const strOff = keyOff + keySize * rules.length;
  const strings: Buffer[] = [];
  let at = strOff;
  const str = (s: string): number => {
    if (s === "") return 0;
    const b = u16z(s);
    strings.push(b);
    const o = at;
    at += b.length;
    return o;
  };
  const keys = Buffer.alloc(keySize * rules.length);
  rules.forEach((r, i) => {
    const o = i * keySize;
    keys.writeUInt16LE(r.vk, o);
    keys.writeUInt32LE(0, o + 4);
    keys.writeUInt32LE(r.flags, o + 8);
    keys.writeUInt32LE(str(r.out), o + 12);
    keys.writeUInt32LE(str(r.context ?? ""), o + 16);
  });
  const h = Buffer.alloc(header);
  h.writeUInt32LE(0x5354584b, 0); // KXTS
  h.writeUInt32LE(0x0000_0a00, 4); // file version
  h.writeUInt32LE(stores, 24);
  h.writeUInt32LE(2, 28);
  h.writeUInt32LE(header, 32);
  h.writeUInt32LE(groupOff, 36);
  h.writeUInt32LE(1, 40); // start group ansi
  h.writeUInt32LE(1, 44); // start group unicode
  void storeSize;
  const g = Buffer.alloc(groupSize * 2);
  // group 0: begin, no keys; group 1: main, uses keys
  g.writeUInt32LE(keyOff, 24 + 4);
  g.writeUInt32LE(rules.length, 24 + 16);
  g.writeUInt32LE(1, 24 + 20);
  return Buffer.concat([h, g, keys, ...strings]);
}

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

export const kmpJson = (version = "1.2") =>
  Buffer.from(
    JSON.stringify({
      info: { name: { description: "Test AZ" }, version: { description: version } },
    }),
  );

export const fixtureKmp = (extra: ZipFile[] = []): Buffer =>
  makeZip([
    { name: "kmp.json", data: kmpJson() },
    { name: "test_az.kmx", data: makeKmx(FIXTURE_RULES) },
    ...extra,
  ]);
