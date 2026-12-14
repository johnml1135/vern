import { checkInterlinears, parse, readGuide } from "@vern/fwmd";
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

describe("wordColumns edge cases", () => {
  test("an escaped bracket is text and keeps its column", () => {
    const line = "word: a\\[b c";
    const cols = wordColumns(line, "word");
    expect(cols.map((c) => line.slice(c.start, c.end))).toEqual(["a\\[b", "c"]);
  });
});

describe("guideProblems edge cases", () => {
  const unknown = async (text: string, bad: string) => {
    const doc = parse(text);
    const checks = await checkInterlinears(doc, {
      unavailable: "engine-not-loaded",
      idsOf: (m) => new Set(m === bad ? [] : ["x"]),
    });
    return guideProblems(text, doc, checks).filter(
      (p) => p.code === "guide.interlinear-unknown-morpheme",
    );
  };
  const head = '---\nfwmd: 1\nanalysis: "en"\nvernacular: "id"\n---\n\n';
  const slice = (
    t: string,
    p: { range: { start: { line: number; character: number }; end: { character: number } } },
  ) => t.split(/\r?\n/)[p.range.start.line]?.slice(p.range.start.character, p.range.end.character);

  test("ws-marked words map to the marked word", async () => {
    const t = `${head}::: {.interlinear}\nword: [mem]{lang=id} buku\nmorphemes: [mem]{lang=id} [buku]{lang=id}\ngloss: AV book\n:::\n`;
    const [p, ...rest] = await unknown(t, "buku");
    expect(rest).toEqual([]);
    expect(p?.range.start.line).toBe(8);
    expect(slice(t, p as never)).toBe("buku");
  });

  test("NFD words map by UTF-16 units of the source", async () => {
    const buku = "bu\u0301ku";
    const t = `${head}::: {.interlinear}\nword: a ${buku}\nmorphemes: a ${buku}\ngloss: X Y\n:::\n`;
    const [p] = await unknown(t, buku.normalize("NFC").toLowerCase().replace(/[-=~]/g, ""));
    expect(p).toBeDefined();
    expect(slice(t, p as never)).toBe(buku);
  });

  test("CRLF line endings keep the line and the word", async () => {
    const t =
      `${head}::: {.interlinear}\nword: a buku\nmorphemes: a buku\ngloss: X Y\n:::\n`.replace(
        /\n/g,
        "\r\n",
      );
    const [p] = await unknown(t, "buku");
    expect(p?.range.start.line).toBe(8);
    expect(slice(t, p as never)).toBe("buku");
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

describe("an export's problems are on the export's own lines (#244)", () => {
  const section = (n: number, discussion: string) =>
    [
      "---",
      "fwmd: 1",
      `record: "/lists/GDR/GDR-${n}"`,
      `guid: 00000000-0000-0000-0000-00000000000${n}`,
      'parent: ""',
      `position: ${n}`,
      "---",
      "",
      "::: {field=title}",
      `Section ${n}`,
      ":::",
      "",
      "::: {field=description}",
      "",
      ":::",
      "",
      "::: {field=discussion}",
      discussion,
      ":::",
      "",
    ].join("\n");
  const example = [
    "Intro.",
    "",
    "::: {.interlinear}",
    "word: [membaca buku]{.v}",
    "morphemes: [mem-baca buku]{.v}",
    "gloss: AV-read",
    ":::",
  ].join("\n");
  const text = `${section(1, "First.")}\n${section(2, example)}`;

  test("the word line of the example is the export's word line, and the columns are the word's", async () => {
    const read = readGuide(text);
    expect(read.isExport).toBe(true);
    const checks = await checkInterlinears(read.document, { unavailable: "engine-not-loaded" });
    const problems = guideProblems(read.text, read.document, checks);
    const mis = problems.find((p) => p.code === "guide.interlinear-misaligned");
    expect(mis).toBeDefined();
    const source = text.split("\n");
    const line = read.sourceLine(mis?.range.start.line ?? -1);
    expect(source[line]).toBe("word: [membaca buku]{.v}");
    expect(line).toBe(source.findIndex((l) => l.startsWith("word:")));
    // Without the mapping the same problem is on a line of the converted text, which is another line.
    expect(mis?.range.start.line).not.toBe(line);
  });
});
