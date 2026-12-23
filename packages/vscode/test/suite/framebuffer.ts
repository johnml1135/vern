/**
 * The virtual display's screen as a PNG, without ImageMagick (#622). `Xvfb -fbdir <dir>` keeps the screen in
 * `<dir>/Xvfb_screen0`, an XWD dump: a header of 25 big or little endian words, the window's name, the colour map and
 * then the pixels. Only what Xvfb writes at depth 24 is read; anything else is an error.
 */
import { crc32, deflateSync } from "node:zlib";

export interface Picture {
  width: number;
  height: number;
  /** Three bytes a pixel, row by row. */
  rgb: Buffer;
}

export function readXwd(file: Buffer): Picture {
  // `file_version` is 7 in the header's own byte order.
  const big = file.readUInt32BE(4) === 7;
  const word = (i: number) => (big ? file.readUInt32BE(i * 4) : file.readUInt32LE(i * 4));
  const [headerSize, version, width, height, byteOrder] = [0, 1, 4, 5, 7].map(word) as number[];
  const [bits, stride, red, green, blue, colors] = [11, 12, 14, 15, 16, 19].map(word) as number[];
  if (
    version !== 7 ||
    bits !== 32 ||
    byteOrder !== 0 ||
    red !== 0xff0000 ||
    green !== 0xff00 ||
    blue !== 0xff
  )
    throw new Error(
      `not a 24-bit Xvfb screen: version ${version}, ${bits} bits, byte order ${byteOrder}`,
    );
  const start = (headerSize as number) + (colors as number) * 12;
  const [w, h, row] = [width, height, stride] as number[] as [number, number, number];
  if (file.length < start + row * h) throw new Error("the screen dump is cut short");
  const rgb = Buffer.allocUnsafe(w * h * 3);
  let to = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0, from = start + y * row; x < w; x++, from += 4) {
      rgb[to++] = file[from + 2] as number;
      rgb[to++] = file[from + 1] as number;
      rgb[to++] = file[from] as number;
    }
  }
  return { width: w, height: h, rgb };
}

/** A truecolour PNG: each row is preceded by filter 0. */
export function encodePng({ width, height, rgb }: Picture): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 2, 0, 0, 0], 8);
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++)
    rgb.copy(rows, y * (width * 3 + 1) + 1, y * width * 3, (y + 1) * width * 3);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", head),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
