import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  ADDED_STEMS_NOTE,
  buildWordCountsTsv,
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

  it("says in the morpheme section when its search did not look at Added stems (vern#707)", () => {
    const got = buildWordReport({
      ...input,
      morpheme: { query: "root.class:n", confirmed: [], maybe: 0, addedStemsUnsearched: true },
    });
    expect(got).toContain(ADDED_STEMS_NOTE);
    expect(buildWordReport(input)).not.toContain(ADDED_STEMS_NOTE);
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
    expect(r).toContain("- ... 3 more not listed (the counts TSV has every word).");
    expect(r.split("\n").filter((l) => l.startsWith("| `u")).length).toBe(3);
  });
});

describe("word report provenance, coverage and counts (#220, #223)", () => {
  const provenance = {
    grammars: [
      {
        name: "tam",
        grammarId: "tam-7f3a+pg0.39.31",
        configHash: "c0ffee",
        engine: "0.39.31 build abc123",
      },
    ],
    settings: [
      "Limits in force: vern.words.maxWordforms 20000.",
      "tam (ta) in corpus: 12 ignored or accepted words, 3 Added stems.",
    ],
  };

  it("leads with what was searched of what there was, then names the grammar, engine and settings", () => {
    const md = buildWordReport({
      ...input,
      coverage: {
        words: { searched: 20_000, total: 30_188 },
        files: { searched: 450, total: 450 },
      },
      provenance,
    });
    const lines = md.split("\n");
    expect(lines[2]).toBe("**Partial: searched 20,000 of 30,188 words in 450 of 450 files.**");
    // The headline comes before any total.
    expect(md.indexOf("Partial: searched")).toBeLessThan(md.indexOf("## Summary"));
    expect(md).toContain(
      "- Grammar `tam`, id `tam-7f3a+pg0.39.31`, config `c0ffee`, PanGloss 0.39.31 build abc123.",
    );
    expect(md).toContain("- Limits in force: vern.words.maxWordforms 20000.");
    expect(md).toContain("- tam (ta) in corpus: 12 ignored or accepted words, 3 Added stems.");
  });

  it("says 'of up to' when the words total may include other folders' words", () => {
    const md = buildWordReport({
      ...input,
      coverage: { words: { searched: 3000, total: 10076 }, files: { searched: 30, total: 30 } },
      coverageWordsAtMost: true,
    });
    expect(md).toContain("**Partial: searched 3,000 of up to 10,076 words in 30 of 30 files.**");
  });

  it("calls a complete scan complete", () => {
    const md = buildWordReport({
      ...input,
      coverage: { words: { searched: 9, total: 9 }, files: { searched: 2, total: 2 } },
    });
    expect(md).toContain("**Searched 9 of 9 words in 2 of 2 files.**");
    expect(md).toContain("Every total below covers all of them.");
  });

  it("saves every unknown word of a 5,000-unknown corpus where the Markdown lists 200", () => {
    const unknown = Array.from({ length: 5000 }, (_, i) =>
      w(`u${String(i).padStart(4, "0")}`, "unknown", [[`f${i % 7}.txt`, i]], 1 + (i % 3)),
    );
    const big: ReportInput = {
      scope: "workspace",
      languages: [lang("Tamil", [...unknown, w("ok", "accepted", [["f0.txt", 1]])])],
      provenance,
    };
    const md = buildWordReport(big);
    expect(md).toContain("- ... 4800 more not listed (the counts TSV has every word).");
    expect(md).toContain("- Grammar `tam`");
    const rows = buildWordCountsTsv(big)
      .trimEnd()
      .split("\n")
      .map((l) => l.split("\t"));
    expect(rows[0]).toEqual([
      "language",
      "word",
      "status",
      "tokens",
      "files",
      "reason",
      "bucket",
      "rule id",
    ]);
    expect(rows.filter((r) => r[2] === "unknown")).toHaveLength(5000);
    expect(new Set(rows.filter((r) => r[2] === "unknown").map((r) => r[1])).size).toBe(5000);
    // Most frequent first: tokens are 1..3 per word.
    expect(rows[1]?.[3]).toBe("3");
    expect(rows.at(-1)?.[3]).toBe("1");
  });

  it("gives the reason, bucket and rule id of each word, and words and tokens per reason (vern#544)", () => {
    const why = (label: string, bucket: string, ruleId?: string): ReportWord["reason"] => ({
      label,
      bucket,
      ...(ruleId ? { ruleId } : {}),
    });
    const a = {
      ...w("abc", "other-language", [["f", 0]], 4),
      reason: why("Another script", "other-script"),
    };
    const b = {
      ...w("xyz", "other-language", [["f", 1]], 2),
      reason: why("Another script", "other-script"),
    };
    const c = {
      ...w("u@v.w", "ignored", [["f", 2]], 1),
      reason: why("Not a word (a policy rule)", "non-word", "policy.emails"),
    };
    const none = w("plain", "accepted", [["f", 3]], 5);
    const inp = { languages: [lang("L", [a, b, c, none])] };
    const rows = buildWordCountsTsv(inp)
      .trimEnd()
      .split("\n")
      .map((l) => l.split("\t"));
    expect(rows.find((r) => r[1] === "u@v.w")?.slice(2)).toEqual([
      "ignored",
      "1",
      "1",
      "Not a word (a policy rule)",
      "non-word",
      "policy.emails",
    ]);
    expect(rows.find((r) => r[1] === "plain")?.slice(5, 8)).toEqual(["", "", ""]);
    const md = buildWordReport({ scope: "workspace", ...inp });
    expect(md).toContain("## Reasons");
    expect(md).toContain("| Another script | 2 | 6 |");
    expect(md).toContain("| Not a word (a policy rule) | 1 | 1 |");
    expect(md).toContain("1 word has no reason yet");
    expect(buildWordReport({ scope: "workspace", ...inp, unchecked: 4 })).toContain(
      "5 words have no reason yet",
    );
    expect(buildWordReport({ scope: "workspace", languages: [lang("L", [none])] })).not.toContain(
      "## Reasons",
    );
  });

  it("keeps a tab or newline in a word from breaking a row", () => {
    const tsv = buildWordCountsTsv({
      languages: [lang("L", [w("a\tb\nc", "unknown", [["f", 0]])])],
    });
    expect(tsv.trimEnd().split("\n")).toHaveLength(2);
  });
});

describe("per-language Reasons tables (#555)", () => {
  const why = (label: string, bucket: string, ruleId?: string): ReportWord["reason"] => ({
    label,
    bucket,
    ...(ruleId ? { ruleId } : {}),
  });
  const reasonSection = (md: string) => md.split("## Reasons")[1]?.split("\n## ")[0] ?? "";

  it("shows the total table plus one table per language when two languages have reasons", () => {
    const md = buildWordReport({
      scope: "workspace",
      languages: [
        lang("Swahili", [
          {
            ...w("abc", "other-language", [["a.md", 0]], 4),
            reason: why("Another script", "other-script"),
          },
          {
            ...w("xyz", "other-language", [["a.md", 1]], 2),
            reason: why("Another script", "other-script"),
          },
          {
            ...w("u@v", "ignored", [["a.md", 2]], 1),
            reason: why("Not a word (a policy rule)", "non-word", "policy.emails"),
          },
          w("plain", "accepted", [["a.md", 3]], 5),
        ]),
        lang("Tamil", [
          {
            ...w("qrs", "other-language", [["b.md", 0]], 3),
            reason: why("Another script", "other-script"),
          },
          { ...w("tuv", "unknown", [["b.md", 1]], 7), reason: why("Unknown", "unknown") },
          { ...w("wxy", "unknown", [["b.md", 2]], 2), reason: why("Unknown", "unknown") },
        ]),
      ],
      unchecked: 2,
    });
    const section = reasonSection(md);
    expect(section).toContain(
      [
        "| Reason | Words | Tokens |",
        "| --- | ---: | ---: |",
        "| Another script | 3 | 9 |",
        "| Unknown | 2 | 9 |",
        "| Not a word (a policy rule) | 1 | 1 |",
        "",
        "3 words have no reason yet (not checked, or PanGloss gave no verdict).",
        "",
        "### Swahili",
        "",
        "| Reason | Words | Tokens |",
        "| --- | ---: | ---: |",
        "| Another script | 2 | 6 |",
        "| Not a word (a policy rule) | 1 | 1 |",
        "",
        "1 word has no reason yet (not checked, or PanGloss gave no verdict).",
        "",
        "### Tamil",
        "",
        "| Reason | Words | Tokens |",
        "| --- | ---: | ---: |",
        "| Unknown | 2 | 9 |",
        "| Another script | 1 | 3 |",
      ].join("\n"),
    );
  });

  it("does not repeat a subsection when there is only one language", () => {
    const md = buildWordReport({
      scope: "workspace",
      languages: [
        lang("Swahili", [
          {
            ...w("abc", "other-language", [["a.md", 0]], 4),
            reason: why("Another script", "other-script"),
          },
        ]),
      ],
    });
    const section = reasonSection(md);
    expect(section).toContain("| Another script | 1 | 4 |");
    expect(section).not.toContain("### Swahili");
  });

  it("handles two languages where one has reasons and the other has only unreasoned or no words", () => {
    const withUnreasoned = buildWordReport({
      scope: "workspace",
      languages: [
        lang("Swahili", [
          {
            ...w("abc", "other-language", [["a.md", 0]], 4),
            reason: why("Another script", "other-script"),
          },
        ]),
        lang("Tamil", [w("plain", "accepted", [["b.md", 0]], 5)]),
      ],
    });
    const section = reasonSection(withUnreasoned);
    expect(section).toContain(
      [
        "| Reason | Words | Tokens |",
        "| --- | ---: | ---: |",
        "| Another script | 1 | 4 |",
        "",
        "1 word has no reason yet (not checked, or PanGloss gave no verdict).",
        "",
        "### Swahili",
        "",
        "| Reason | Words | Tokens |",
        "| --- | ---: | ---: |",
        "| Another script | 1 | 4 |",
        "",
        "### Tamil",
        "",
        "1 word has no reason yet (not checked, or PanGloss gave no verdict).",
      ].join("\n"),
    );

    const withEmpty = buildWordReport({
      scope: "workspace",
      languages: [
        lang("Swahili", [
          {
            ...w("abc", "other-language", [["a.md", 0]], 4),
            reason: why("Another script", "other-script"),
          },
        ]),
        lang("Tamil", []),
      ],
    });
    expect(reasonSection(withEmpty)).toContain("### Swahili");
    expect(reasonSection(withEmpty)).not.toContain("### Tamil");
  });

  it("counts the same wordform separately under each language's own reason and sums both in the total", () => {
    const md = buildWordReport({
      scope: "workspace",
      languages: [
        lang("Swahili", [
          { ...w("book", "accepted", [["a.md", 0]], 3), reason: why("Accepted", "accepted") },
        ]),
        lang("Tamil", [
          {
            ...w("book", "other-language", [["b.md", 0]], 5),
            reason: why("Another script", "other-script"),
          },
        ]),
      ],
    });
    const section = reasonSection(md);
    expect(section).toContain(
      [
        "| Reason | Words | Tokens |",
        "| --- | ---: | ---: |",
        "| Accepted | 1 | 3 |",
        "| Another script | 1 | 5 |",
        "",
        "### Swahili",
        "",
        "| Reason | Words | Tokens |",
        "| --- | ---: | ---: |",
        "| Accepted | 1 | 3 |",
        "",
        "### Tamil",
        "",
        "| Reason | Words | Tokens |",
        "| --- | ---: | ---: |",
        "| Another script | 1 | 5 |",
      ].join("\n"),
    );
  });

  it("omits ## Reasons when no language has reasons", () => {
    const md = buildWordReport({
      scope: "workspace",
      languages: [
        lang("Swahili", [w("kitabu", "accepted", [["a.md", 0]], 2)]),
        lang("Tamil", [w("book", "other-language", [["b.md", 0]], 1)]),
      ],
    });
    expect(md).not.toContain("## Reasons");
  });
});
