import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  buildWordReport,
  primaryLanguage,
  type ReportInput,
  type ReportWord,
} from "../src/index.ts";
import { languageBreakdown, PRIMARY_MIN_SHARE, wordCharacters } from "../src/language/index.ts";

const here = dirname(fileURLToPath(import.meta.url));
/** A word with its places; per-file counts follow the places unless `files` says otherwise. */
const w = (
  word: string,
  cls: ReportWord["cls"],
  places: [string, number][],
  count = places.length,
  files?: [string, number][],
): ReportWord => ({
  word,
  cls,
  count,
  places: places.map(([path, line]) => ({ path, line })),
  files: new Map(
    files ??
      [...new Set(places.map(([p]) => p))].map(
        (p) => [p, places.filter(([q]) => q === p).length] as [string, number],
      ),
  ),
});
const lang = (label: string, words: ReportWord[]) => ({ project: label, label, words });

const input: ReportInput = {
  scope: "folder texts/",
  languages: [
    lang("Swahili", [
      w("kitabu", "accepted", [
        ["texts/a.md", 0],
        ["texts/a.md", 4],
        ["texts/b.md", 1],
      ]),
      w("nyumba", "accepted", [["texts/a.md", 2]]),
      w("kitbau", "unknown", [
        ["texts/b.md", 3],
        ["texts/a.md", 9],
      ]),
      w("a|b", "unknown", [["texts/b.md", 7]]),
      w("kalamu", "ignored", [["texts/b.md", 5]]),
    ]),
    lang("English", [w("book", "other-language", [["texts/b.md", 6]])]),
  ],
  morpheme: {
    query: "PL",
    confirmed: [
      { word: "vitabu", count: 2 },
      { word: "vyumba", count: 1 },
    ],
    maybe: 3,
  },
};

describe("buildWordReport (#25)", () => {
  it("matches the golden report", () => {
    const got = buildWordReport(input);
    if (process.env.UPDATE_GOLDEN) writeFileSync(join(here, "golden/word-report.md"), got);
    expect(got).toBe(readFileSync(join(here, "golden/word-report.md"), "utf8"));
  });

  it("is a pure function: the same input gives the same text and no time appears unless given", () => {
    expect(buildWordReport(input)).toBe(buildWordReport(input));
    expect(buildWordReport(input)).not.toContain("Generated");
    expect(buildWordReport({ ...input, generated: "2026-12-09T00:00:00Z" })).toContain(
      "Generated 2026-12-09T00:00:00Z.",
    );
  });

  it("measures the primary language by word characters with the shared rule, not by tokens", () => {
    // 3 tokens of a 1-letter word against 1 token of a 9-letter word: 25% of tokens, 75% of characters.
    const l = [
      lang("A", [w("a", "accepted", [], 3)]),
      lang("B", [w("abcdefghi", "accepted", [], 1)]),
    ];
    const got = primaryLanguage(l);
    expect(got).toEqual({
      kind: "multilingual",
      shares: [
        { label: "B", percent: 75 },
        { label: "A", percent: 25 },
      ],
    });
    // The same answer as the status bar's function over the same characters.
    const b = languageBreakdown([
      { start: 0, end: 0, chars: wordCharacters("a") * 3, language: "A", source: "default" },
      { start: 0, end: 0, chars: wordCharacters("abcdefghi"), language: "B", source: "default" },
    ]);
    expect(b.multilingual).toBe(true);
    expect(b.shares.map((x) => x.share * 100)).toEqual([75, 25]);
  });

  it("makes a language primary at PRIMARY_MIN_SHARE of the characters, and multilingual just below", () => {
    // Combining marks are one character with their base (grapheme clusters), so "e\u0301" is 1, not 2.
    const mk = (a: number, b: number) => [
      lang("A", [w("x", "accepted", [], a)]),
      lang("B", [w("e\u0301", "accepted", [], b)]),
    ];
    expect(PRIMARY_MIN_SHARE).toBe(0.9);
    expect(primaryLanguage(mk(90, 10))).toEqual({ kind: "primary", label: "A", percent: 90 });
    expect(primaryLanguage(mk(89, 11)).kind).toBe("multilingual");
  });

  it("counts only accepted words toward the primary language, and says none when nothing is accepted", () => {
    const l = [
      lang("A", [w("x", "unknown", [], 50)]),
      lang("B", [w("y", "other-language", [], 5)]),
    ];
    expect(primaryLanguage(l)).toEqual({ kind: "none" });
    expect(buildWordReport({ scope: "workspace", languages: l })).toContain(
      "Primary language: none",
    );
  });

  it("skips the morpheme section when no morpheme is given, and says why when the search could not run", () => {
    const { morpheme: _m, ...bare } = input;
    expect(buildWordReport(bare)).not.toContain("morpheme");
    const skipped = buildWordReport({
      ...bare,
      morpheme: { query: "PL", skipped: "this PanGloss has no screen" },
    });
    expect(skipped).toContain("Skipped: this PanGloss has no screen");
    expect(skipped).toContain("Unknown words"); // the rest stands
  });

  it("escapes pipes in table cells and backticks in code spans", () => {
    const r = buildWordReport({
      scope: "workspace",
      languages: [lang("L", [w("a`b", "accepted", [["we|ird.md", 0]])])],
    });
    expect(r).toContain("we\\|ird.md");
    expect(r).toContain("`` a`b ``");
  });

  it("counts files from exact per-file counts even when only a few places are kept", () => {
    const r = buildWordReport({
      scope: "workspace",
      languages: [
        lang("L", [
          w("x", "accepted", [["f.md", 0]], 500, [
            ["f.md", 300],
            ["g.md", 200],
          ]),
        ]),
      ],
    });
    expect(r).toContain("| f.md | 300 | 300 | 0 | 0 | 0 | 0 |");
    expect(r).toContain("| g.md | 200 | 200 | 0 | 0 | 0 | 0 |");
    expect(r).not.toContain("lower bounds");
  });

  it("words the cap note for the whole workspace and for a part of it", () => {
    const input = { languages: [lang("L", [w("x", "accepted", [["f.md", 0]])])], truncated: 3 };
    expect(buildWordReport({ ...input, scope: "workspace" })).toContain(
      "3 distinct words left out (the workspace wordform limit).",
    );
    expect(buildWordReport({ ...input, scope: "folder texts" })).toContain(
      "(the workspace wordform limit); words of this scope may be among them.",
    );
  });

  it("shows when the files were read next to when the report was made", () => {
    const r = buildWordReport({
      scope: "workspace",
      languages: [],
      generated: "2026-12-09T09:00:00.000Z",
      scanned: "2026-12-09T08:00:00.000Z",
    });
    expect(r).toContain("Generated 2026-12-09T09:00:00.000Z. Files read 2026-12-09T08:00:00.000Z.");
  });

  it("lists cap notes and an incomplete run", () => {
    const r = buildWordReport({
      scope: "workspace",
      languages: [lang("L", [w("x", "accepted", [["f.md", 0]])])],
      truncated: 2,
      omittedFiles: 1,
      skippedFiles: ["img.png"],
      readErrors: [{ path: "bad.md", message: "boom" }],
      incomplete: "cancelled after 10 of 20 words",
    });
    expect(r).toContain("> Incomplete: cancelled after 10 of 20 words");
    expect(r).toContain("2 distinct words left out");
    expect(r).toContain("1 file left out");
    expect(r).toContain("Skipped, no extractor or unreadable: img.png");
    expect(r).toContain("Could not read bad.md: boom");
  });

  it("limits the unknown list and the top words and says how many were left out", () => {
    const words = Array.from({ length: 5 }, (_, i) => w(`u${i}`, "unknown", [["f.md", i]]));
    const r = buildWordReport(
      { scope: "workspace", languages: [lang("L", words)] },
      { maxUnknown: 2, topWords: 3 },
    );
    expect(r).toContain("- ... 3 more not listed.");
    expect(r.split("\n").filter((l) => l.startsWith("| `u")).length).toBe(3);
  });
});
