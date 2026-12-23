import { inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { encodePng, readXwd } from "../test/suite/framebuffer";

/** A 2x2 screen as Xvfb writes it: blue-green-red-pad pixels, a padded row, a name and one colour map entry. */
function xwd(order: "BE" | "LE", bits = 32): Buffer {
  const words = new Array<number>(25).fill(0);
  Object.assign(words, { 0: 104, 1: 7, 4: 2, 5: 2, 7: 0, 11: bits, 12: 12, 19: 1 });
  Object.assign(words, { 14: 0xff0000, 15: 0xff00, 16: 0xff });
  const head = Buffer.alloc(104 + 12);
  words.forEach((w, i) => {
    head[`writeUInt32${order}`](w, i * 4);
  });
  const rows = [
    [3, 2, 1, 0, 6, 5, 4, 0, 99, 99, 99, 99],
    [9, 8, 7, 0, 12, 11, 10, 0, 99, 99, 99, 99],
  ];
  return Buffer.concat([head, Buffer.from(rows.flat())]);
}

describe("the virtual display's screen as a picture (#622)", () => {
  it.each(["BE", "LE"] as const)("reads a %s header: red, green, blue, row by row", (order) => {
    const { width, height, rgb } = readXwd(xwd(order));
    expect([width, height]).toEqual([2, 2]);
    expect([...rgb]).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  });

  it("refuses a depth it does not read, and a dump that is cut short", () => {
    expect(() => readXwd(xwd("BE", 16))).toThrow(/not a 24-bit/);
    expect(() => readXwd(xwd("BE").subarray(0, 130))).toThrow(/cut short/);
  });

  it("writes a PNG that holds the same pixels", () => {
    const png = encodePng(readXwd(xwd("BE")));
    expect([...png.subarray(1, 4)]).toEqual([...Buffer.from("PNG")]);
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([2, 2]);
    const idat = png.indexOf("IDAT");
    const rows = inflateSync(png.subarray(idat + 4, idat + 4 + png.readUInt32BE(idat - 4)));
    expect([...rows]).toEqual([0, 1, 2, 3, 4, 5, 6, 0, 7, 8, 9, 10, 11, 12]);
  });
});
