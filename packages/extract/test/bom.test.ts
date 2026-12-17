import { describe, expect, it } from "vitest";
import {
  fwmdExtractor,
  markdownExtractor,
  plainTextExtractor,
  usfmExtractor,
} from "../src/index.ts";

const BOM = "﻿";

const bodies: [string, typeof markdownExtractor, string][] = [
  ["markdown", markdownExtractor, "Zorp blento quix.\n\nSecond glarn."],
  ["fwmd", fwmdExtractor, "Zorp blento quix.\n\nSecond glarn."],
  ["plain", plainTextExtractor, "Zorp blento quix.\n\nSecond glarn."],
  ["usfm", usfmExtractor, "\\id GEN\n\\c 1\n\\p\n\\v 1 Zorp blento quix.\n"],
];

describe.each(bodies)("%s with and without a byte order mark", (_name, extractor, body) => {
  it("keeps every span's text and range identical to the raw slice, shifted by the mark", () => {
    const plain = extractor.extract(body);
    const marked = extractor.extract(BOM + body);
    expect(marked.spans.map((s) => s.text)).toEqual(plain.spans.map((s) => s.text));
    for (const [i, s] of marked.spans.entries()) {
      const p = plain.spans[i]!;
      expect(s.raw).toEqual([p.raw[0] + 1, p.raw[1] + 1]);
      expect((BOM + body).slice(...s.raw)).toBe(p.text);
      for (let k = 0; k < s.text.length; k++) expect(s.map.toRaw(k)).toBe(p.map.toRaw(k) + 1);
    }
  });

  it("does not turn a mark followed by spaces into an indented code block", () => {
    const raw = `${BOM}   Zorp blento.`;
    const s = extractor.extract(raw).spans;
    if (extractor === usfmExtractor) return;
    expect(s.map((x) => x.text)).toEqual(["Zorp blento."]);
    expect(raw.slice(...(s[0]?.raw ?? [0, 0]))).toBe("Zorp blento.");
  });
});
