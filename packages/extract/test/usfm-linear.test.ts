import { afterEach, describe, expect, it, vi } from "vitest";
import { usfmExtractor } from "../src/usfm.ts";

/**
 * Reading a USFM file costs about the size of the file (#489). A search for a closer that runs to the end of
 * the file once per marker makes it grow with the square of the size. Counting characters looked at, not time:
 * `indexOf` and `lastIndexOf` calls on the document are summed by how far each one searched.
 */
const original = { indexOf: String.prototype.indexOf, lastIndexOf: String.prototype.lastIndexOf };

function searched(raw: string): number {
  let total = 0;
  const count = (name: "indexOf" | "lastIndexOf") =>
    vi.spyOn(String.prototype, name).mockImplementation(function (
      this: string,
      needle: string,
      from?: number,
    ) {
      const at = (original[name] as (n: string, f?: number) => number).call(this, needle, from);
      if (this.length === raw.length) {
        const start = from ?? (name === "indexOf" ? 0 : this.length);
        total += Math.abs((at < 0 ? (name === "indexOf" ? this.length : 0) : at) - start);
      }
      return at;
    });
  count("indexOf");
  count("lastIndexOf");
  try {
    usfmExtractor.extract(raw);
  } finally {
    vi.restoreAllMocks();
  }
  return total;
}

const doc = (verses: number, note: string) => {
  let s = "\\id GEN\n\\c 1\n\\p\n";
  for (let i = 1; i <= verses; i++) s += `\\v ${i} baka tolu mire${i % 3 === 0 ? note : ""}\n`;
  return s;
};

const notes: Record<string, string> = {
  "a closed note with inner markers": " \\f + \\fr 1:1 \\ft mire sanda\\f* ",
  "a closed note with a milestone": ' \\f + \\fr 1:1 \\ft mire \\qt-s |sid="a"\\* sanda\\f* ',
  "an unclosed note": " \\f + \\fr 1:1 \\ft mire sanda ",
};

describe("usfm: work does not depend on the rest of the file (#489)", () => {
  afterEach(() => vi.restoreAllMocks());
  for (const [name, note] of Object.entries(notes)) {
    it(`${name}: four times the file, about four times the characters looked at`, () => {
      const small = searched(doc(2_000, note));
      const large = searched(doc(8_000, note));
      expect(large).toBeLessThanOrEqual(small * 6);
    });
  }
});
