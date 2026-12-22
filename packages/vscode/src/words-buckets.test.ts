import type { WordVerdict, WorkspaceWords } from "@vern/engine";
import { describe, expect, it } from "vitest";
import { bucketChoices, bucketSummary, bucketTotals, WordsController } from "./words-controller.ts";
import { copyReasonList, copyText } from "./words-why.ts";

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

describe("copy the words of one reason (vern#545)", () => {
  it("puts one tab-separated line per shown word: word, reason, bucket id, rule id, tokens", async () => {
    const c = await loaded();
    c.setBucket("another script");
    const rows = (c.view().languages[0]?.groups ?? []).flatMap((g) => g.words);
    expect(copyReasonList(rows)).toBe(
      "abc\tAnother script\tother-script\t\t4\nxyz\tAnother script\tother-script\t\t2",
    );
  });
});
