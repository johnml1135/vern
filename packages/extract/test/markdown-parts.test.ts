import { describe, expect, it } from "vitest";
import { fwmdExtractor, markdownExtractor } from "../src/index.ts";
import { extractParts, partBounds, partsOf } from "../src/markdown.ts";

// The parts of a large file against a reference that does not cut (`minPart` Infinity: the whole text is one piece),
// and against what the test knows by itself: where each paragraph is in the file. Small parts (`minPart` 300) make
// several parts of a short text, and the text puts the hard characters right after the cuts (#253).
const spans = (raw: string, fwmd: boolean, minPart: number) =>
  [...extractParts(raw, fwmd, minPart)].flatMap((p) => p.spans);

/** Paragraphs separated by one blank line; the first line of each is `lead` + a word. */
function paragraphs(eol: string, fwmd: boolean) {
  const leads = ["😀 ", "கூ ", "&amp; ", "\\* ", "வீடு ", "𝒜 ", "க்ஷ ", "é "];
  const paras: { text: string; at: number }[] = [];
  let raw = fwmd ? `---${eol}fwmd: 1${eol}vernacular: ta${eol}---${eol}${eol}` : "";
  for (let p = 0; p < 60; p++) {
    const lead = leads[p % leads.length] as string;
    const lines = [0, 1, 2, 3].map((l) => `${l === 0 ? lead : ""}மரம் ${p}-${l} house`);
    const body = fwmd ? `[${lines.join(" ")}]{lang=ta}` : lines.join(eol);
    paras.push({ text: body, at: raw.length });
    raw += body + eol + eol;
  }
  return { raw, paras };
}

describe("a large Markdown file is read in parts that make the one-piece reading (#253)", () => {
  for (const eol of ["\n", "\r\n"]) {
    for (const [name, fwmd] of [
      ["markdown", false],
      ["fwmd", true],
    ] as const) {
      it(`${name}, ${eol === "\n" ? "LF" : "CRLF"}: parts equal the one-piece reading and the offsets the test computed`, () => {
        const { raw, paras } = paragraphs(eol, fwmd);
        expect(partsOf(raw, 300).length).toBeGreaterThan(5);
        const cut = spans(raw, fwmd, 300);
        const whole = spans(raw, fwmd, Number.POSITIVE_INFINITY);
        expect(cut).toEqual(whole);
        expect(cut).toHaveLength(60);
        // Independent of both: each paragraph's span starts where the test wrote the paragraph.
        for (const [i, s] of cut.entries()) {
          const p = paras[i] as { text: string; at: number };
          const inner = fwmd ? p.at + 1 : p.at;
          expect(s.raw[0], `paragraph ${i} starts at its offset`).toBe(inner);
          expect(raw.slice(...s.raw).startsWith(raw.slice(inner, inner + 3))).toBe(true);
          // Decoded text comes back to the file: the first and last character of the span map to the raw ones.
          const [a, b] = s.map.rangeToRaw([0, s.text.length]);
          expect([a, b]).toEqual([s.raw[0], s.raw[1]]);
        }
        // The hard leads, decoded: emoji and mathematical A (astral), a combining mark, an entity and an escape.
        const text = (i: number) => (cut[i] as { text: string }).text;
        expect(text(0).startsWith("😀 மரம்")).toBe(true);
        expect(text(1).startsWith("கூ மரம்")).toBe(true);
        if (!fwmd) {
          expect(text(2).startsWith("& மரம்")).toBe(true);
          expect(text(3).startsWith("* மரம்")).toBe(true);
        }
        expect(text(5).startsWith("𝒜 மரம்")).toBe(true);
      });
    }
  }

  it("the extractors' own parts() make the same spans as extract()", () => {
    const { raw } = paragraphs("\n", false);
    expect([...(markdownExtractor.parts?.(raw) ?? [])].flatMap((p) => p.spans)).toEqual(
      markdownExtractor.extract(raw).spans,
    );
    expect(fwmdExtractor.parts).toBeDefined();
  });

  it("is cut only where nothing reaches across: not at a definition, block HTML or a fence", () => {
    const body = `${"word word word.\n\n".repeat(7000)}`;
    expect(partsOf(body).length).toBeGreaterThan(1);
    expect(partsOf(`${body}[a]: http://x\n`)).toHaveLength(1);
    expect(partsOf(`${body}<div>\n`)).toHaveLength(1);
    expect(partsOf(`${body}\`\`\`\ncode\n\`\`\`\n`)).toHaveLength(1);
    expect(partsOf("short\n\ntext")).toHaveLength(1);
    expect(partsOf("word ".repeat(40_000))).toHaveLength(1);
  });

  it("no part is longer than the part size plus one paragraph, so no read holds the host for long", () => {
    const { raw } = paragraphs("\n", false);
    const cuts = partsOf(raw, 300);
    const longest = Math.max(...cuts.map(([a, b]) => b - a));
    expect(longest).toBeLessThan(300 + 400);
  });

  it("a FWMD Guide full of fences is cut between blocks, never inside a fence, and reads as in one piece (#264)", () => {
    const fm = "---\nfwmd: 1\nvernacular: ta\n---\n\n";
    let raw = fm;
    const fences: [number, number][] = [];
    for (let p = 0; p < 80; p++) {
      raw += `[மரம் ${p} house வீடு]{lang=ta}\n\n`;
      if (p % 3 === 0) {
        const at = raw.length;
        // A blank line and a line at column 0 inside the fence: a cut there would split the gloss.
        raw += `\`\`\`{.gloss #g${p}}\n\\tx-ta  மரம் வீடு\n\nnot a paragraph\n\\ft-en  tree house\n\`\`\`\n\n`;
        fences.push([at, raw.length]);
      }
    }
    const cuts = partsOf(raw, 300, true);
    expect(cuts.length).toBeGreaterThan(5);
    for (const [, to] of cuts.slice(0, -1))
      expect(fences.some(([a, b]) => to > a && to < b)).toBe(false);
    expect(spans(raw, true, 300)).toEqual(spans(raw, true, Number.POSITIVE_INFINITY));
    // Plain Markdown still refuses to cut at a fence.
    expect(partsOf(raw, 300)).toHaveLength(1);
  });
});

describe("the scan for cuts is spread between the parts (#442)", () => {
  it("finds each cut when asked, and the same cuts as partsOf", () => {
    const raw = Array.from({ length: 400 }, (_, i) => `Paragraph ${i} ${"word ".repeat(40)}`).join(
      "\n\n",
    );
    const gen = partBounds(raw, 300, false);
    const first = gen.next();
    expect(first.done).toBe(false);
    // One cut found; the rest of the text has not been scanned (the generator is suspended, not finished).
    expect(first.value).toEqual(partsOf(raw, 300)[0]);
    expect([first.value, ...gen]).toEqual(partsOf(raw, 300));
  });
});
