import { checkInterlinears, parse } from "@vern/fwmd";
import { describe, expect, test } from "vitest";
import { guideProblems, wordColumns } from "./guide-problems.ts";

const TEXT =
  '---\nfwmd: 1\nanalysis: "en"\nvernacular: "id"\n---\n\nIntro.\n\n::: {.interlinear}\nword: [membaca buku]{.v}\nmorphemes: [mem-baca buku]{.v}\ngloss: AV-read\n:::\n';

const notParsing = {
  ok: true as const,
  value: { status: "no-parse", capped: false, analyses: [] },
};

describe("wordColumns", () => {
  test("skips the markup and keeps source columns", () => {
    const line = "word: [membaca buku]{.v}";
    const cols = wordColumns(line, "word");
    expect(cols.map((c) => line.slice(c.start, c.end))).toEqual(["membaca", "buku"]);
  });
  test("a line of another label has no words", () => {
    expect(wordColumns("gloss: A B", "word")).toEqual([]);
  });
});

describe("guideProblems", () => {
  const doc = parse(TEXT);
  const text = (r: {
    start: { line: number; character: number };
    end: { line: number; character: number };
  }) => TEXT.split("\n")[r.start.line]?.slice(r.start.character, r.end.character);

  test("maps each finding to its line and word with code and source", async () => {
    const checks = await checkInterlinears(doc, {
      analyze: async () => notParsing,
      idsOf: () => new Set(["x"]),
    });
    const problems = guideProblems(TEXT, doc, checks);
    const byCode = (c: string) => problems.filter((p) => p.code === c);

    const not = byCode("vern.guide.interlinear-not-parsing");
    expect(not.map((p) => text(p.range))).toEqual(["membaca", "buku"]);
    expect(not.every((p) => p.source === "vern" && p.range.start.line === 9)).toBe(true);

    // Token counts differ (2, 2, 1): the whole example is misaligned, reported on its word line.
    const mis = byCode("guide.interlinear-misaligned");
    expect(mis.length).toBeGreaterThan(0);
    for (const p of mis) {
      expect(p.source).toBe("vern (Motif rule)");
      expect(p.severity).toBe("warning");
    }
    expect(text(mis[0]?.range as never)).toBe("word: [membaca buku]{.v}");
  });

  test("a morpheme finding on a column points at that word of the morphemes line", async () => {
    const checks = await checkInterlinears(doc, {
      idsOf: (m) => new Set(m === "buku" ? [] : ["x"]),
      unavailable: "engine-not-loaded",
    });
    const unknown = guideProblems(TEXT, doc, checks).filter(
      (p) => p.code === "guide.interlinear-unknown-morpheme",
    );
    expect(unknown).toHaveLength(1);
    expect(unknown[0]?.range.start.line).toBe(10);
    expect(text(unknown[0]?.range as never)).toBe("buku");
  });

  test("no findings, no problems", () => {
    expect(
      guideProblems(TEXT, doc, { state: "checked", interlinears: [], unsupported: [] }),
    ).toEqual([]);
  });
});
