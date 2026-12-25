import type { WordVerdict, WorkspaceWords } from "@vern/engine";
import { describe, expect, it } from "vitest";
import { bucketChoices, bucketSummary, bucketTotals, WordsController } from "./words-controller.ts";
import { copyReasonList, copyText, formatPlaces, WORD_LIST_COLUMNS } from "./words-why.ts";

const occ = (count: number, files = 1) => ({
  occurrences: [],
  count,
  perFile: new Map(Array.from({ length: files }, (_, i) => [`f${i}.md`, count])),
});
const scan: WorkspaceWords = {
  groups: [
    {
      project: "tam",
      wordforms: new Map([
        ["abc", occ(4)],
        ["xyz", occ(2)],
        ["abd", occ(1)],
        ["good", occ(3)],
      ]),
    },
  ],
  skipped: [],
  readErrors: [],
  truncated: 0,
  unrouted: new Map(),
  filesRead: new Set(),
  filesOmitted: 0,
};
const verdicts: Record<string, WordVerdict> = {
  abc: { class: "other-language", bucket: "other-script" },
  xyz: { class: "other-language", bucket: "other-script" },
  abd: { class: "unknown", bucket: "out-of-inventory" },
  good: { class: "accepted", bucket: "accepted" },
};

async function loaded() {
  const c = new WordsController({
    scan: async () => ({ ok: true, value: scan }),
    classify: async (_p, words) => ({
      ok: true,
      value: new Map(words.map((w) => [w, verdicts[w] as WordVerdict])),
    }),
    labelOf: (p) => p ?? "none",
    changed: () => {},
    log: () => {},
  });
  await c.refresh();
  return c;
}

describe("bucket counts and filter (vern#540)", () => {
  it("counts words and tokens per bucket in each group, as PanGloss bucketed them", async () => {
    const c = await loaded();
    const groups = c.view().languages[0]?.groups ?? [];
    const other = groups.find((g) => g.key === "other-language");
    expect(other?.buckets).toEqual([{ label: "another script", words: 2, tokens: 6 }]);
    expect(bucketSummary(other?.buckets ?? [])).toBe("Another script: 2 words, 6 tokens");
    const totals = bucketTotals(c.view().languages);
    expect(totals.map((b) => [b.label, b.words])).toEqual([
      ["another script", 2],
      ["accepted", 1],
      ["characters the grammar lacks", 1],
    ]);
  });

  it("shows only one bucket's words and keeps every count", async () => {
    const c = await loaded();
    c.setBucket("characters the grammar lacks");
    const groups = c.view().languages[0]?.groups ?? [];
    expect(groups.flatMap((g) => g.words.map((w) => w.word))).toEqual(["abd"]);
    expect(groups.find((g) => g.key === "unknown")?.buckets[0]?.words).toBe(1);
    expect(c.view().bucket).toBe("characters the grammar lacks");
    // Groups the filter leaves empty are not listed.
    expect(groups.map((g) => g.key)).toEqual(["unknown"]);
    c.setBucket(undefined);
    expect(c.view().languages[0]?.groups.flatMap((g) => g.words)).toHaveLength(4);
  });
});

describe("reason picker items", () => {
  it("capitalises the names, keeps the lowercase key and says when counts are so far", async () => {
    const totals = bucketTotals((await loaded()).view().languages);
    const items = bucketChoices(totals, "another script", true);
    expect(items.map((i) => i.label)).toEqual([
      "Every reason",
      "$(check) Another script",
      "Accepted",
      "Characters the grammar lacks",
    ]);
    expect(items[1]?.bucket).toBe("another script");
    expect(items[1]?.description).toBe("2 words, 6 tokens (counts so far: still checking)");
    expect(bucketChoices(totals, undefined, false)[0]?.label).toBe("$(check) Every reason");
  });
});

describe("copy a word's reason (vern#539)", () => {
  it("gives the word, counts, bucket id, rule id and the evidence lines", () => {
    const text = copyText(
      "x\u0436",
      { count: 2, files: 1 },
      {
        class: "undecided",
        bucket: "non-word",
        ruleId: "policy.urls",
      },
    );
    expect(text.split("\n")).toEqual([
      "Word: x\u0436",
      "Found: 2 times in 1 file",
      "Reason: not a word (a policy rule)",
      "Bucket: non-word",
      "Rule id: policy.urls",
      "Rule: Web addresses",
    ]);
  });
});

describe("copy shown words with header and places (#545, #556, #557)", () => {
  it("starts with TSV column names matching the word report and lists each shown word", async () => {
    const c = await loaded();
    c.setBucket("another script");
    const rows = (c.view().languages[0]?.groups ?? []).flatMap((g) => g.words);
    expect(WORD_LIST_COLUMNS).toEqual(["word", "reason", "bucket", "rule id", "tokens"]);
    expect(copyReasonList(rows)).toBe(
      [
        "word\treason\tbucket\trule id\ttokens",
        "abc\tAnother script\tother-script\t\t4",
        "xyz\tAnother script\tother-script\t\t2",
      ].join("\n"),
    );
  });

  it("works without a reason filter and optionally appends a formula-safe places column", async () => {
    const c = await loaded();
    const rows = (c.view().languages[0]?.groups ?? []).flatMap((g) =>
      g.words.map((w) => ({ ...w, places: w.word === "abd" ? "=a.md:1; b.md:3" : "c.md:2" })),
    );
    expect(rows.length).toBe(4);
    const tsv = copyReasonList(rows, { includePlaces: true });
    const lines = tsv.split("\n");
    expect(lines[0]).toBe("word\treason\tbucket\trule id\ttokens\tplaces");
    expect(lines).toHaveLength(5);
    expect(lines[1]).toBe(
      "abd\tCharacters the grammar lacks\tout-of-inventory\t\t1\t'=a.md:1; b.md:3",
    );
    expect(lines[2]).toBe("good\tAccepted\taccepted\t\t3\tc.md:2");
    expect(lines[3]).toBe("abc\tAnother script\tother-script\t\t4\tc.md:2");
    expect(lines[4]).toBe("xyz\tAnother script\tother-script\t\t2\tc.md:2");
  });

  it("passes ruleId through formula/tab sanitization", () => {
    const tsv = copyReasonList([
      {
        word: "foo",
        count: 1,
        verdict: { class: "undecided", bucket: "non-word", ruleId: "=bad\trule" },
      },
    ]);
    expect(tsv.split("\n")[1]).toBe("foo\tNot a word (a policy rule)\tnon-word\t'=bad rule\t1");
  });

  it("formats deduplicated 1-based file:line places and falls back to perFile paths", () => {
    const formatted = formatPlaces({
      occurrences: [
        { path: "notes/a.md", line: 0 },
        { path: "notes/a.md", line: 0 },
        { path: "notes/b.md", line: 4 },
      ],
      perFile: new Map([
        ["notes/a.md", 2],
        ["notes/b.md", 1],
        ["notes/c.md", 3],
      ]),
    });
    expect(formatted).toBe("notes/a.md:1; notes/b.md:5; notes/c.md");
    expect(formatPlaces(undefined)).toBe("");
    expect(
      formatPlaces(
        {
          occurrences: [
            { path: "a.md", line: 0 },
            { path: "b.md", line: 1 },
            { path: "c.md", line: 2 },
          ],
          perFile: new Map(),
        },
        2,
      ),
    ).toBe("a.md:1; b.md:2");
  });
});
