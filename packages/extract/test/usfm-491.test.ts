import { describe, expect, it } from "vitest";
import { blockFormatOf, readBlock, stringSource, usfmExtractor } from "../src/index.ts";
import { exact, firstDifference, scanString } from "./block-helpers.ts";

const texts = (xs: { text: string }[]) => xs.map((s) => s.text);

describe("usfm #491: single-line files (no line breaks)", () => {
  it("extracts prose and exact UTF-16 offsets from a file with no line breaks", () => {
    const raw = "\\id GEN \\c 1 \\p \\v 1 baka tolu \\v 2 mire";
    const { spans, diagnostics } = usfmExtractor.extract(raw);
    expect(diagnostics).toEqual([]);
    expect(texts(spans)).toEqual(["baka tolu mire"]);
    const s = spans[0] as NonNullable<(typeof spans)[0]>;
    const bakaAt = s.text.indexOf("baka");
    const toluAt = s.text.indexOf("tolu");
    const mireAt = s.text.indexOf("mire");
    expect(raw.slice(...s.map.rangeToRaw([bakaAt, bakaAt + 4]))).toBe("baka");
    expect(raw.slice(...s.map.rangeToRaw([toluAt, toluAt + 4]))).toBe("tolu");
    expect(raw.slice(...s.map.rangeToRaw([mireAt, mireAt + 4]))).toBe("mire");
  });

  it("ends \\id, \\ide, and \\rem at the next paragraph/chapter/verse marker without a newline", () => {
    expect(
      texts(usfmExtractor.extract("\\id GEN Genesis book info \\c 1 \\p \\v 1 baka").spans),
    ).toEqual(["baka"]);
    expect(texts(usfmExtractor.extract("\\id GEN \\v 1 baka").spans)).toEqual(["baka"]);
    expect(texts(usfmExtractor.extract("\\ide UTF-8 \\p \\v 1 baka").spans)).toEqual(["baka"]);
    expect(texts(usfmExtractor.extract("\\rem comment \\p \\v 1 baka").spans)).toEqual(["baka"]);
    expect(texts(usfmExtractor.extract("\\rem comment \\v 1 baka").spans)).toEqual(["baka"]);
    expect(
      texts(usfmExtractor.extract("\\rem some \\w word\\w* comment \\p \\v 1 baka").spans),
    ).toEqual(["baka"]);
    expect(texts(usfmExtractor.extract("\\r (John 1.1) \\p \\v 1 baka").spans)).toEqual(["baka"]);
    expect(texts(usfmExtractor.extract("\\c 1 \\cp A \\p \\v 1 baka").spans)).toEqual(["baka"]);
    expect(
      usfmExtractor
        .extract("\\id GEN \\h Genesis \\c 1 \\p \\v 1 baka")
        .spans.map((s) => [s.role ?? "prose", s.text]),
    ).toEqual([
      ["label", "Genesis"],
      ["prose", "baka"],
    ]);
  });

  it("keeps multi-line header skipping (including inline markers inside \\rem) unchanged", () => {
    const raw =
      "\\id GEN Genesis book info\n\\rem note with \\w ignored\\w* text\n\\c 1\n\\p \\v 1 baka";
    const { spans, diagnostics } = usfmExtractor.extract(raw);
    expect(diagnostics).toEqual([]);
    expect(texts(spans)).toEqual(["baka"]);
  });

  it("cuts blocks consistently on single-line files and preserves context", () => {
    const raw = "\\id GEN \\c 1 \\p \\v 1 baka tolu \\v 2 mire";
    const format = blockFormatOf(usfmExtractor);
    const { source, outline } = scanString(raw, format);
    expect(outline.blocks.length).toBeGreaterThanOrEqual(3);
    expect(outline.blocks[0]?.usfmContext).toEqual({ book: "GEN" });
    expect(outline.blocks[1]?.usfmContext).toEqual({ book: "GEN", chapter: "1" });
    expect(outline.blocks[2]?.usfmContext).toEqual({ book: "GEN", chapter: "1" });

    const readings = outline.blocks.map((_b, i) =>
      readBlock(source, outline, i, { checkAnyway: true }),
    );
    const byBlocks = {
      spans: readings.flatMap((r) => r?.spans ?? []),
      diagnostics: readings.flatMap((r) => r?.diagnostics ?? []),
    };
    expect(firstDifference(exact(usfmExtractor.extract(raw)), exact(byBlocks))).toBe("");
  });

  it("cuts blocks consistently on single-line \\rem followed by \\p", () => {
    const raw = "\\rem note \\p \\v 1 baka \\p \\v 2 mire";
    const format = blockFormatOf(usfmExtractor);
    const { source, outline } = scanString(raw, format);
    expect(outline.blocks.map((b) => raw.slice(b.start, b.end))).toEqual([
      "\\rem note ",
      "\\p \\v 1 baka ",
      "\\p \\v 2 mire",
    ]);
    const readings = outline.blocks.map((_b, i) =>
      readBlock(source, outline, i, { checkAnyway: true }),
    );
    const byBlocks = {
      spans: readings.flatMap((r) => r?.spans ?? []),
      diagnostics: readings.flatMap((r) => r?.diagnostics ?? []),
    };
    expect(firstDifference(exact(usfmExtractor.extract(raw)), exact(byBlocks))).toBe("");
  });
});

describe("usfm #491: unfinished milestones", () => {
  const cases = [
    {
      name: "known \\qt-s with attrs followed by paragraphs",
      raw: '\\v 1 baka \\qt-s |sid="q" tolu\n\\p para two\n\\p para three',
      expectedTexts: ["baka tolu", "para two", "para three"],
      marker: "\\qt-s",
    },
    {
      name: "known \\qt-s with attrs at EOF",
      raw: '\\v 1 baka \\qt-s |sid="q" tolu',
      expectedTexts: ["baka tolu"],
      marker: "\\qt-s",
    },
    {
      name: "known \\qt1-s with attrs followed by paragraph",
      raw: '\\v 1 baka \\qt1-s |sid="q" tolu\n\\p para two',
      expectedTexts: ["baka tolu", "para two"],
      marker: "\\qt1-s",
    },
    {
      name: "known \\qt-e with attrs followed by paragraph",
      raw: '\\v 1 baka \\qt-e |eid="q" tolu\n\\p para two',
      expectedTexts: ["baka tolu", "para two"],
      marker: "\\qt-e",
    },
    {
      name: "unknown \\k-s with attrs followed by paragraphs",
      raw: '\\v 1 baka \\k-s |sid="k" tolu\n\\p para two\n\\p para three',
      expectedTexts: ["baka tolu", "para two", "para three"],
      marker: "\\k-s",
    },
    {
      name: "unknown \\k-s with attrs at EOF",
      raw: '\\v 1 baka \\k-s |sid="k" tolu',
      expectedTexts: ["baka tolu"],
      marker: "\\k-s",
    },
    {
      name: "custom \\zfoo-s with attrs followed by paragraphs",
      raw: '\\v 1 baka \\zfoo-s |attr="1" tolu\n\\p para two\n\\p para three',
      expectedTexts: ["baka tolu", "para two", "para three"],
      marker: "\\zfoo-s",
    },
    {
      name: "custom \\zfoo-s with attrs at EOF",
      raw: '\\v 1 baka \\zfoo-s |attr="1" tolu',
      expectedTexts: ["baka tolu"],
      marker: "\\zfoo-s",
    },
    {
      name: "unknown \\k-s with stray \\* in a later paragraph",
      raw: '\\v 1 baka \\k-s |sid="k" tolu\n\\p para two\\*',
      expectedTexts: ["baka tolu", "para two"],
      marker: "\\k-s",
    },
  ];

  for (const c of cases) {
    it(c.name, () => {
      const { spans, diagnostics } = usfmExtractor.extract(c.raw);
      expect(texts(spans)).toEqual(c.expectedTexts);
      for (const s of spans) {
        expect(s.text).not.toMatch(/\\(qt1?|k|zfoo)-[se]|sid=|attr=/);
      }
      const toluSpan = spans[0] as NonNullable<(typeof spans)[0]>;
      const at = toluSpan.text.indexOf("tolu");
      expect(c.raw.slice(...toluSpan.map.rangeToRaw([at, at + 4]))).toBe("tolu");

      expect(diagnostics).toHaveLength(1);
      expect(diagnostics[0]).toMatchObject({
        severity: "warning",
        code: "usfm.unclosed-marker",
      });
      expect(c.raw.slice(...(diagnostics[0]?.raw ?? [0, 0])).startsWith(c.marker)).toBe(true);
    });
  }

  it("handles unfinished milestones without trailing prose or with unclosed attribute quotes", () => {
    for (const raw of [
      '\\v 1 baka \\qt-s |sid="q"\n\\p para two',
      '\\v 1 baka \\qt-s |sid="q\n\\p para two',
      '\\v 1 baka \\k-s |sid="k"\n\\p para two',
      '\\v 1 baka \\k-s |sid="k\n\\p para two',
      "\\v 1 baka \\qt-s |tolu\n\\p para two",
      "\\v 1 baka \\qt-s",
      "\\v 1 baka \\k-s",
    ]) {
      const { spans, diagnostics } = usfmExtractor.extract(raw);
      const expected = raw.includes("\\p para two") ? ["baka", "para two"] : ["baka"];
      expect(texts(spans), raw).toEqual(expected);
      expect(
        diagnostics.map((d) => d.code),
        raw,
      ).toEqual(["usfm.unclosed-marker"]);
    }
  });

  it("recovers cleanly before inline markers and inside notes", () => {
    const qtWithWord = usfmExtractor.extract(
      '\\v 1 baka \\qt-s |sid="q" tolu \\w word\\w*\n\\p para two',
    );
    expect(texts(qtWithWord.spans)).toEqual(["baka tolu word", "para two"]);
    expect(qtWithWord.diagnostics.map((d) => d.code)).toEqual(["usfm.unclosed-marker"]);

    const kWithWord = usfmExtractor.extract(
      '\\v 1 baka \\k-s |sid="k" tolu \\w word\\w*\n\\p para two',
    );
    expect(texts(kWithWord.spans)).toEqual(["baka tolu word", "para two"]);
    expect(kWithWord.diagnostics.map((d) => d.code)).toEqual(["usfm.unclosed-marker"]);

    const qtInNote = usfmExtractor.extract('\\p a \\f + \\ft hi \\qt-s |sid="q" tolu\\f* b');
    expect(qtInNote.spans.map((s) => [s.role ?? "prose", s.text])).toEqual([
      ["prose", "a  b"],
      ["note", "hi tolu"],
    ]);
    expect(qtInNote.diagnostics.map((d) => d.code)).toEqual(["usfm.unclosed-marker"]);

    const kInNote = usfmExtractor.extract('\\p a \\f + \\ft hi \\k-s |sid="k" tolu\\f* b');
    expect(kInNote.spans.map((s) => [s.role ?? "prose", s.text])).toEqual([
      ["prose", "a  b"],
      ["note", "hi tolu"],
    ]);
    expect(kInNote.diagnostics.map((d) => d.code)).toEqual(["usfm.unclosed-marker"]);
  });

  it("cuts blocks consistently when an unfinished milestone precedes paragraphs", () => {
    const raw = '\\v 1 baka \\qt-s |sid="q" tolu\n\\p para two\n\\p para three';
    const format = blockFormatOf(usfmExtractor);
    const { source, outline } = scanString(raw, format);
    expect(outline.blocks.map((b) => raw.slice(b.start, b.end))).toEqual([
      '\\v 1 baka \\qt-s |sid="q" tolu\n',
      "\\p para two\n",
      "\\p para three",
    ]);
    const readings = outline.blocks.map((_b, i) =>
      readBlock(source, outline, i, { checkAnyway: true }),
    );
    const byBlocks = {
      spans: readings.flatMap((r) => r?.spans ?? []),
      diagnostics: readings.flatMap((r) => r?.diagnostics ?? []),
    };
    expect(firstDifference(exact(usfmExtractor.extract(raw)), exact(byBlocks))).toBe("");
    expect(stringSource(raw).lineCount).toBe(3);
  });

  it("keeps closed milestones warning-free", () => {
    expect(usfmExtractor.extract('\\v 1 baka \\qt-s |sid="q"\\*tolu\\qt-e\\*').diagnostics).toEqual(
      [],
    );
    expect(usfmExtractor.extract('\\v 1 baka \\k-s |sid="k"\\*tolu\\k-e\\*').diagnostics).toEqual(
      [],
    );
    expect(usfmExtractor.extract('\\v 1 baka \\k-s |sid="k"\n\\*tolu\\k-e\\*').diagnostics).toEqual(
      [],
    );
    expect(
      usfmExtractor.extract('\\v 1 baka \\zfoo-s |bar="baz"\\*word\\zfoo-e\\*').diagnostics,
    ).toEqual([]);
    expect(usfmExtractor.extract('\\v 1 baka \\qt-s |sid="q"\\*tolu\\*').diagnostics).toEqual([]);
    expect(usfmExtractor.extract("\\v 1 baka \\qt-s\\*tolu\\*").diagnostics).toEqual([]);
    expect(usfmExtractor.extract('\\v 1 baka \\qt-s |sid="q" \\* \\p two').diagnostics).toEqual([]);
    expect(usfmExtractor.extract("\\v 1 baka \\qt-s \\* \\w w\\w*").diagnostics).toEqual([]);
    expect(usfmExtractor.extract("\\v 1 baka \\qt-s\n\\*\n\\p two").diagnostics).toEqual([]);
    expect(usfmExtractor.extract("\\v 1 baka \\qt-s\t\\*\t").diagnostics).toEqual([]);
    const literalAttrAfter = usfmExtractor.extract('\\v 1 baka \\qt-s |sid="q"\\* |sid="q"');
    expect(literalAttrAfter.diagnostics).toEqual([]);
    expect(texts(literalAttrAfter.spans)).toEqual(['baka  |sid="q"']);
  });

  it("does not jump to a later token when a double-space unclosed milestone already matches at start", () => {
    const raw = "\\v 1 baka \\qt-s  x \\qt-s x ";
    const { spans, diagnostics } = usfmExtractor.extract(raw);
    expect(texts(spans)).toEqual(["baka x x"]);
    const s = spans[0] as NonNullable<(typeof spans)[0]>;
    const firstX = s.text.indexOf("x");
    const secondX = s.text.indexOf("x", firstX + 1);
    expect(s.map.rangeToRaw([firstX, firstX + 1])).toEqual([17, 18]);
    expect(s.map.rangeToRaw([secondX, secondX + 1])).toEqual([25, 26]);
    expect(diagnostics.map((d) => d.raw)).toEqual([
      [10, 15],
      [19, 24],
    ]);
  });

  it("keeps exact UTF-16 offsets when an unclosed stylesheet milestone is followed by \\t, \\n, \\r\\n, or NBSP", () => {
    for (const [sep, expectedDiag] of [
      ["\t", "\\qt-s"],
      ["\n", "\\qt-s"],
      ["\r\n", "\\qt-s"],
      ["\u00a0", "\\qt-s"],
    ] as const) {
      const raw = `\\v 1 baka \\qt-s${sep}tolu`;
      const { spans, diagnostics } = usfmExtractor.extract(raw);
      expect(spans, JSON.stringify(sep)).toHaveLength(1);
      const s = spans[0] as NonNullable<(typeof spans)[0]>;
      expect(s.raw[1]).toBeLessThanOrEqual(raw.length);
      const at = s.text.indexOf("tolu");
      expect(raw.slice(...s.map.rangeToRaw([at, at + 4])), JSON.stringify(sep)).toBe("tolu");
      expect(diagnostics).toHaveLength(1);
      expect(raw.slice(...(diagnostics[0]?.raw ?? [0, 0])), JSON.stringify(sep)).toBe(expectedDiag);
    }

    const tabAttrPara = '\\v 1 baka \\qt-s\t|sid="q" tolu\n\\p two';
    const r1 = usfmExtractor.extract(tabAttrPara);
    expect(texts(r1.spans)).toEqual(["baka tolu", "two"]);
    const s1 = r1.spans[0] as NonNullable<(typeof r1.spans)[0]>;
    const t1 = s1.text.indexOf("tolu");
    expect(tabAttrPara.slice(...s1.map.rangeToRaw([t1, t1 + 4]))).toBe("tolu");
    expect(tabAttrPara.slice(...(r1.diagnostics[0]?.raw ?? [0, 0]))).toBe('\\qt-s\t|sid="q"');

    const tabAttrWord = '\\v 1 baka \\qt-s\t|sid="q" tolu \\w word\\w*';
    const r2 = usfmExtractor.extract(tabAttrWord);
    expect(texts(r2.spans)).toEqual(["baka tolu word"]);
    const s2 = r2.spans[0] as NonNullable<(typeof r2.spans)[0]>;
    const t2 = s2.text.indexOf("tolu");
    const w2 = s2.text.indexOf("word");
    expect(tabAttrWord.slice(...s2.map.rangeToRaw([t2, t2 + 4]))).toBe("tolu");
    expect(tabAttrWord.slice(...s2.map.rangeToRaw([w2, w2 + 4]))).toBe("word");
  });

  it("never matches attribute pairs across line breaks on an unclosed quote", () => {
    for (const raw of [
      '\\v 1 baka \\qt-s |sid="q\nHe said "hello" tolu',
      '\\v 1 baka \\k-s |sid="k\nHe said "hello" tolu',
      '\\v 1 baka \\qt-s |sid="q\r\nHe said "hello" tolu',
    ]) {
      const { spans, diagnostics } = usfmExtractor.extract(raw);
      expect(spans, raw).toHaveLength(1);
      const s = spans[0] as NonNullable<(typeof spans)[0]>;
      expect(s.text, raw).toContain('He said "hello" tolu');
      const at = s.text.indexOf("He said");
      expect(raw.slice(...s.map.rangeToRaw([at, at + 7])), raw).toBe("He said");
      expect(
        diagnostics.map((d) => d.code),
        raw,
      ).toEqual(["usfm.unclosed-marker"]);
    }
  });

  it("strips unparsed attributes and warns when a Milestone token has prose before a stray \\*", () => {
    for (const [raw, expectedDiag] of [
      ['\\v 1 baka \\qt-s |sid="q" tolu\\*', '\\qt-s |sid="q"'],
      ['\\v 1 baka \\qt-e |eid="q" tolu\\*', '\\qt-e |eid="q"'],
      ['\\v 1 baka \\qt-s\t|sid="q" tolu\\*', '\\qt-s\t|sid="q"'],
      ["\\v 1 baka \\qt-s tolu\\*", "\\qt-s"],
    ] as const) {
      const { spans, diagnostics } = usfmExtractor.extract(raw);
      expect(texts(spans), raw).toEqual(["baka tolu"]);
      const s = spans[0] as NonNullable<(typeof spans)[0]>;
      const at = s.text.indexOf("tolu");
      expect(raw.slice(...s.map.rangeToRaw([at, at + 4])), raw).toBe("tolu");
      expect(
        diagnostics.map((d) => d.code),
        raw,
      ).toEqual(["usfm.unclosed-marker"]);
      expect(raw.slice(...(diagnostics[0]?.raw ?? [0, 0])), raw).toBe(expectedDiag);
    }
  });

  it("clears skipLine when a closed milestone inside \\rem spans a newline", () => {
    for (const raw of [
      '\\rem note \\k-s |sid="k"\n\\* after',
      '\\rem note \\k-s |sid="k"\ntolu\\* after',
      '\\rem note \\qt-s |sid="q"\n\\* after',
      '\\rem note \\k-s |sid="k"\\* still rem\n\\p after',
    ]) {
      const { spans, diagnostics } = usfmExtractor.extract(raw);
      expect(texts(spans), raw).toEqual(["after"]);
      expect(diagnostics, raw).toEqual([]);
      const s = spans[0] as NonNullable<(typeof spans)[0]>;
      expect(raw.slice(...s.map.rangeToRaw([0, 5])), raw).toBe("after");
    }
  });
});
