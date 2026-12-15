import { describe, expect, it } from "vitest";
import { fwmdExtractor, markdownExtractor } from "../src/index.ts";
import { partsOf } from "../src/markdown.ts";

// A real-sized Markdown file (#253): 14,000 lines in paragraphs of 20 lines (the 56,000-line run is the PR's measurement), with escapes, entities, links and (in the
// FWMD one) language spans, so the parts and the one-piece read are compared on text that has markup to decode.
function bigMarkdown(fwmd: boolean): string {
  const out: string[] = fwmd ? ["---", "fwmd: 1", "vernacular: ta", "analysis: en", "---", ""] : [];
  for (let p = 0; p < 700; p++) {
    for (let l = 0; l < 20; l++) {
      const w = `வீடு${p}`;
      out.push(
        fwmd
          ? `[${w} மரம்]{lang=ta} and the \\* house &amp; [link](http://x/${l}) end.`
          : `${w} மரம் and the \\* house &amp; [link](http://x/${l}) end.`,
      );
    }
    out.push("");
  }
  return out.join("\n");
}

describe("a large Markdown file is read in parts that make the one-piece reading (#253)", () => {
  for (const [name, ex, fwmd] of [
    ["markdown", markdownExtractor, false],
    ["fwmd", fwmdExtractor, true],
  ] as const) {
    it(`${name}: parts joined are what extract returns, and there are several`, () => {
      const raw = bigMarkdown(fwmd);
      expect(raw.split("\n").length).toBeGreaterThan(14_000);
      const parts = [...(ex.parts?.(raw) ?? [])];
      expect(parts.length).toBeGreaterThan(5);
      const joined = parts.flatMap((p) => p.spans);
      const whole = ex.extract(raw);
      expect(joined).toEqual(whole.spans);
      expect(joined.length).toBe(700 * (fwmd ? 20 * 2 : 1));
      // Every span's raw range holds what its map says, so the offsets of a later part are the file's, not the part's.
      for (const s of joined.slice(-40)) {
        const [a, b] = s.map.rangeToRaw([0, s.text.length]);
        expect(raw.slice(a, b).length).toBeGreaterThan(0);
        expect([a, b]).toEqual([s.raw[0], s.raw[1]]);
      }
      const last = joined.at(-1);
      expect(last && raw.slice(last.raw[0], last.raw[1])).toContain("end.");
    }, 60_000);
  }

  it("is cut only where nothing reaches across: not at a definition, block HTML or a fence", () => {
    const body = `${"word word word.\n\n".repeat(7000)}`;
    expect(partsOf(body).length).toBeGreaterThan(1);
    expect(partsOf(`${body}[a]: http://x\n`)).toHaveLength(1);
    expect(partsOf(`${body}<div>\n`)).toHaveLength(1);
    expect(partsOf(`${body}\`\`\`\ncode\n\`\`\`\n`)).toHaveLength(1);
    expect(partsOf("short\n\ntext")).toHaveLength(1);
    // One long paragraph has no blank line to cut at.
    expect(partsOf("word ".repeat(40_000))).toHaveLength(1);
  });
});
