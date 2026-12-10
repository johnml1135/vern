import { xmlExtractor } from "@vern/extract";
import { describe, expect, it } from "vitest";
import {
  acceptedBreakdown,
  type LensSpan,
  languageBreakdown,
  lensSpans,
  PRIMARY_MIN_SHARE,
  sourceLabel,
  wordCharacters,
} from "../src/index.ts";
import { segmenter } from "./segmenter.ts";

const span = (
  language: string,
  chars: number,
  source: LensSpan["source"] = "markup",
): LensSpan => ({
  start: 0,
  end: chars,
  chars,
  language,
  source,
});

const MIXED =
  '<d><p xml:lang="swh">kitabu changu kizuri sana</p><p xml:lang="id">buku</p><p>neutral text here</p></d>';

describe("lensSpans", () => {
  it("takes each span's first language and its source, assumed where nothing declares one", () => {
    const spans = lensSpans(xmlExtractor.extract(MIXED), { default: "swh" });
    expect(spans.map((s) => [s.language, s.source])).toEqual([
      ["swh", "markup"],
      ["id", "markup"],
      ["swh", "default"],
    ]);
    expect(MIXED.slice(spans[1]?.start, spans[1]?.end)).toContain("buku");
  });

  it("a file's declared language beats the default and a detection moves a declared set's winner", () => {
    const ex = xmlExtractor.extract("<d><p>kitabu buku</p></d>");
    const file = lensSpans(ex, { file: ["id", "swh"], default: "en" });
    expect(file[0]).toMatchObject({ language: "id", source: "file" });
    const detected = lensSpans(ex, { file: ["id", "swh"], default: "en" }, () => ({
      kind: "detected",
      language: "swh",
    }));
    expect(detected[0]).toMatchObject({ language: "swh", source: "detection" });
  });

  it("explicit markup is never overridden by detection", () => {
    const ex = xmlExtractor.extract('<d><p xml:lang="swh">kitabu</p></d>');
    const s = lensSpans(ex, { default: "id" }, () => ({ kind: "detected", language: "id" }));
    expect(s[0]).toMatchObject({ language: "swh", source: "markup" });
  });
});

describe("sourceLabel", () => {
  it("says assumed for the default only", () => {
    expect(sourceLabel("default")).toBe("(assumed) primary");
    expect(sourceLabel("markup")).toBe("markup");
    expect(sourceLabel("file")).toBe("file setting");
    expect(sourceLabel("detection")).toBe("detection");
  });
});

describe("languageBreakdown", () => {
  it("is empty without text", () => {
    expect(languageBreakdown([])).toEqual({ multilingual: false, shares: [] });
    expect(languageBreakdown([span("swh", 0)]).primary).toBeUndefined();
  });

  it("weights by characters, largest first", () => {
    const b = languageBreakdown([span("id", 10), span("swh", 60), span("swh", 20), span("en", 10)]);
    expect(b.primary).toBe("swh");
    expect(b.shares.map((s) => [s.language, s.spans, s.share])).toEqual([
      ["swh", 2, 0.8],
      ["en", 1, 0.1],
      ["id", 1, 0.1],
    ]);
  });

  it("is multilingual only when no language reaches the primary share", () => {
    expect(languageBreakdown([span("swh", 91), span("id", 9)]).multilingual).toBe(false);
    expect(languageBreakdown([span("swh", 90), span("id", 10)]).multilingual).toBe(false);
    expect(languageBreakdown([span("swh", 89), span("id", 11)]).multilingual).toBe(true);
    expect(languageBreakdown([span("swh", 40), span("id", 30), span("en", 30)]).multilingual).toBe(
      true,
    );
    expect(PRIMARY_MIN_SHARE).toBe(0.9);
  });

  it("a one-language document is not multilingual", () => {
    const b = languageBreakdown([span("swh", 5)]);
    expect(b).toMatchObject({ primary: "swh", multilingual: false });
    expect(b.shares[0]?.share).toBe(1);
  });
});

describe("wordCharacters", () => {
  it("counts letters and numbers by grapheme, not spaces or punctuation", () => {
    expect(wordCharacters("kitabu, changu! 12")).toBe(14);
    expect(wordCharacters("   \n\t ")).toBe(0);
    expect(wordCharacters("\u{1D4D0}\u{1D4D1}")).toBe(2); // astral letters are one each
  });

  it("counts a base letter with its marks or vowel signs as one grapheme", () => {
    expect(wordCharacters("e\u0301")).toBe(1);
    expect(wordCharacters("\u0915\u093F")).toBe(1); // Devanagari ka + vowel sign i
    expect(wordCharacters("\u0915\u093F\u0924\u093E\u092C")).toBe(3); // kitab: ki ta ba
  });

  it("counts a Devanagari conjunct as one unit, so the script is weighed by its graphemes", () => {
    // ksha = ka + virama + ssa: two letters, one cluster (the old letter count said 2).
    expect(wordCharacters("\u0915\u094D\u0937")).toBe(1);
    const b = languageBreakdown([
      {
        start: 0,
        end: 1,
        chars: wordCharacters("\u0915\u094D\u0937\u0915\u094D\u0937"),
        language: "hi",
        source: "markup",
      },
      { start: 0, end: 1, chars: wordCharacters("ab"), language: "en", source: "markup" },
    ]);
    expect(b.shares.map((s) => [s.language, s.chars])).toEqual([
      ["en", 2],
      ["hi", 2],
    ]);
  });

  it("counts right-to-left text the same as its reverse", () => {
    const ar = "\u0643\u062A\u0627\u0628";
    expect(wordCharacters(ar)).toBe(4);
    expect(wordCharacters([...ar].reverse().join(""))).toBe(4);
  });
});

describe("a document with nothing to count", () => {
  it("has no primary language when its spans are empty or only whitespace and punctuation", () => {
    const ex = xmlExtractor.extract('<d><p xml:lang="swh">   </p><p xml:lang="id">...</p></d>');
    const b = languageBreakdown(lensSpans(ex, { default: "swh" }));
    expect(b).toEqual({ multilingual: false, shares: [] });
  });

  it("weights an RTL span by its letters beside a Latin one", () => {
    const ex = xmlExtractor.extract(
      '<d><p xml:lang="ar">\u0643\u062A\u0627\u0628 \u062C\u062F\u064A\u062F</p><p xml:lang="swh">kitabu</p></d>',
    );
    const b = languageBreakdown(lensSpans(ex, { default: "swh" }));
    expect(b.shares.map((s) => [s.language, s.chars])).toEqual([
      ["ar", 8],
      ["swh", 6],
    ]);
  });
});

describe("the share agrees with the words PanGloss's segment finds (FakeEngine)", () => {
  it("a mixed-language fixture has the same primary language by words and by word characters", async () => {
    const mixed =
      '<d><p xml:lang="swh">kitabu changu kizuri sana</p><p xml:lang="swh">mtoto mzuri</p><p xml:lang="id">buku</p></d>';
    const spans = lensSpans(xmlExtractor.extract(mixed), { default: "swh" });
    const byWords = new Map<string, number>();
    const ex = xmlExtractor.extract(mixed);
    for (const [i, s] of ex.spans.entries()) {
      const r = await segmenter.segment({ mode: "words", text: s.text });
      const words = r.ok && "words" in r.value ? r.value.words.length : 0;
      const lang = spans[i]?.language as string;
      byWords.set(lang, (byWords.get(lang) ?? 0) + words);
    }
    const b = languageBreakdown(spans);
    expect(b.primary).toBe("swh");
    expect([...byWords].sort((a, c) => c[1] - a[1])[0]?.[0]).toBe(b.primary);
    expect(b.shares.map((s) => s.language)).toEqual(["swh", "id"]);
  });
});

describe("acceptedBreakdown (O30)", () => {
  it("is primary at exactly 90% of accepted word characters", () => {
    const b = acceptedBreakdown([
      { language: "en", chars: 10, words: 2 },
      { language: "swh", chars: 90, words: 9 },
    ]);
    expect(b).toMatchObject({ primary: "swh", multilingual: false });
    expect(b.shares.map((s) => [s.language, s.share, s.spans])).toEqual([
      ["swh", 0.9, 9],
      ["en", 0.1, 2],
    ]);
  });

  it("is multilingual below 90%, and empty when nothing was accepted", () => {
    expect(
      acceptedBreakdown([
        { language: "swh", chars: 89, words: 8 },
        { language: "en", chars: 11, words: 2 },
      ]).multilingual,
    ).toBe(true);
    expect(acceptedBreakdown([])).toEqual({ multilingual: false, shares: [] });
  });

  it("agrees with languageBreakdown for the same weights", () => {
    expect(
      acceptedBreakdown([
        { language: "a", chars: 3, words: 1 },
        { language: "b", chars: 3, words: 1 },
      ]).shares.map((s) => s.language),
    ).toEqual(languageBreakdown([span("a", 3), span("b", 3)]).shares.map((s) => s.language));
  });
});
