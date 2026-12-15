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

/** The cut scan as it was before #442 (an array, one regex per line), kept as the reference the lazy one must match. */
function oldPartsOf(text: string, minPart: number, fencesOk: boolean): [number, number][] {
  const whole: [number, number][] = [[0, text.length]];
  if (text.length < 2 * minPart) return whole;
  if (/^[ \t]*</m.test(text) || text.includes("]:") || (!fencesOk && /`{3}|~{3}/.test(text)))
    return whole;
  let fence: { ch: string; len: number } | undefined;
  const out: [number, number][] = [];
  let from = 0;
  let pos = 0;
  let afterBlank = false;
  while (pos < text.length) {
    let eol = text.indexOf("\n", pos);
    if (eol < 0) eol = text.length;
    let blank = true;
    for (let i = pos; i < eol; i++) {
      const c = text.charCodeAt(i);
      if (c !== 32 && c !== 9 && c !== 13) {
        blank = false;
        break;
      }
    }
    if (!blank && afterBlank && !fence && pos - from >= minPart) {
      const c = text.charCodeAt(pos);
      if (c !== 32 && c !== 9) {
        out.push([from, pos]);
        from = pos;
      }
    }
    if (fencesOk) {
      const m = /^[ \t]*(`{3,}|~{3,})/.exec(text.slice(pos, Math.min(eol, pos + 200)));
      if (m) {
        const mark = m[1] as string;
        if (!fence) fence = { ch: mark.charAt(0), len: mark.length };
        else if (mark.charAt(0) === fence.ch && mark.length >= fence.len) fence = undefined;
      }
    }
    afterBlank = blank;
    pos = eol + 1;
  }
  out.push([from, text.length]);
  return out;
}

describe("the scan for cuts is spread between the parts (#442)", () => {
  const para = (i: number) => `Paragraph ${i} ${"word ".repeat(30)}`;
  const body = (n: number, sep = "\n\n") => Array.from({ length: n }, (_, i) => para(i)).join(sep);
  const shapes: Record<string, string> = {
    lf: body(300),
    crlf: body(300, "\r\n\r\n"),
    "no final newline": body(200),
    "final newline": `${body(200)}\n`,
    empty: "",
    "one long line": "word ".repeat(5000),
    "backtick fence": `${body(40)}\n\n\`\`\`\ncode\n\n${body(5)}\n\`\`\`\n\n${body(80)}`,
    "tilde fence": `${body(40)}\n\n~~~~\ncode\n\n${body(5)}\n~~~~\n\n${body(80)}`,
    "tab-indented fence": `${body(40)}\n\n\t\`\`\`\ncode\n\n${body(5)}\n\t\`\`\`\n\n${body(80)}`,
    "fence indented past 200": `${body(40)}\n\n${" ".repeat(250)}\`\`\`\ninner\n\n${body(80)}`,
    "fence of two backticks": `${body(40)}\n\n\`\`\nnot a fence\n\n${body(80)}`,
    "mixed marks": `${body(40)}\n\n\`\`\`\ncode\n~~~\n\nstill code\n\`\`\`\n\n${body(80)}`,
    "front matter": `---\ntitle: x\nlang: ta\n---\n\n${body(200)}`,
    "indented continuation": `${body(40)}\n\n  indented\n\n${body(80)}`,
  };
  for (const [name, raw] of Object.entries(shapes))
    for (const fencesOk of [false, true])
      for (const minPart of [300, 4_000])
        it(`cuts ${name} as before (fencesOk ${fencesOk}, parts of ${minPart})`, () => {
          expect(partsOf(raw, minPart, fencesOk)).toEqual(oldPartsOf(raw, minPart, fencesOk));
          expect([...partBounds(raw, minPart, fencesOk)]).toEqual(
            oldPartsOf(raw, minPart, fencesOk),
          );
        });

  it("finds a cut only when asked: the generator is suspended after the first part", () => {
    const gen = partBounds(body(400), 300, false);
    const first = gen.next();
    expect(first.done).toBe(false);
    expect(first.value).toEqual(oldPartsOf(body(400), 300, false)[0]);
    // Not finished: the rest of the text has not been scanned.
    expect(gen.next().done).toBe(false);
  });
});
