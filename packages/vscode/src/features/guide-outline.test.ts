import { describe, expect, test } from "vitest";
import { type FoldRange, guideOutline, type OutlineSymbol, plainText } from "./guide-outline.ts";

/** The tree as indented lines: `name [kind line-endLine]`. */
const show = (list: readonly OutlineSymbol[], depth = 0): string[] =>
  list.flatMap((s) => [
    `${"  ".repeat(depth)}${s.name} [${s.kind} ${s.line}-${s.endLine}]`,
    ...show(s.children, depth + 1),
  ]);

// Two parts' worth of a whole-Guide export: GDR-1 is a part, GDR-2 its section; GDR-3 a second part.
// guid 01a215f2-321e-15da-135d-dd96a9eeeba7 is named by `parent: "AaIV8jIeFdoTXd2Wqe7rpw"`.
const EXPORT = [
  "---", // 0
  "fwmd: 1",
  'record: "/lists/GDR/GDR-1"',
  "guid: 01a215f2-321e-15da-135d-dd96a9eeeba7",
  'parent: ""',
  "position: 1",
  "---", // 6
  "",
  "::: {field=title}", // 8
  "Tamil grammar: overview",
  ":::", // 10
  "",
  "::: {field=discussion}", // 12
  "### How it works",
  "",
  "Text.",
  "",
  '::: {custom-style=""}', // 17
  "```motif-query", // 18
  "id: q1",
  "title: Corpus words",
  "run: motif query corpus forms",
  "```", // 22
  ":::", // 23
  "",
  "### Decisions",
  "",
  "- one",
  ":::", // 28
  "",
  "---", // 30
  "fwmd: 1",
  'record: "/lists/GDR/GDR-2"',
  "guid: 01a215f2-4bee-fe23-487a-82efb04b489f",
  'parent: "AaIV8jIeFdoTXd2Wqe7rpw"',
  "position: 2",
  "---", // 36
  "",
  "::: {field=title}",
  "Measurement",
  ":::", // 40
  "",
  "::: {field=discussion}",
  "### Method",
  "Text.",
  ":::", // 45
  "",
  "---", // 47
  "fwmd: 1",
  'record: "/lists/GDR/GDR-3"',
  "guid: 01a215f2-0000-0000-0000-000000000000",
  'parent: ""',
  "---", // 52
  "",
  "::: {field=title}",
  "Second part",
  ":::", // 56
  "",
].join("\n");

const spans = (f: FoldRange[]) => f.map((x) => `${x.start}-${x.end}`);

describe("guideOutline of a whole-Guide export", () => {
  const { symbols, folds } = guideOutline(EXPORT);

  test("parts hold their sections; sections hold headings, which hold queries; ids are in the names", () => {
    expect(show(symbols)).toEqual([
      "GDR-1 Tamil grammar: overview [part 0-45]",
      "  How it works [heading 13-23]",
      "    motif-query: Corpus words [query 18-22]",
      "  Decisions [heading 25-27]",
      "  GDR-2 Measurement [section 30-45]",
      "    Method [heading 43-44]",
      "GDR-3 Second part [part 47-56]",
    ]);
  });

  test("a heading typed after the last record is a child of that record's part (#454)", () => {
    const typed = guideOutline(`${EXPORT}\n# Added heading\n`).symbols;
    const last = typed[typed.length - 1];
    expect(last?.name).toBe("GDR-3 Second part");
    expect(last?.children.map((c) => c.name)).toContain("Added heading");
    expect(JSON.stringify(typed)).toContain("Added heading");
  });

  test("a heading in a div ends where the div closes, so folds never cross a div's edge", () => {
    expect(spans(folds)).toEqual([
      "0-45", // part GDR-1, which covers its section
      "8-10",
      "12-28",
      "13-23",
      "17-23",
      "18-22",
      "25-27",
      "30-45",
      "38-40",
      "42-45",
      "43-44",
      "47-56",
      "54-56",
    ]);
  });
});

describe("guideOutline of a working copy", () => {
  const COPY = [
    "---", // 0
    "fwmd: 1",
    'analysis: "en"',
    'vernacular: "ta"',
    "---", // 4
    "",
    "# GDR-1 Verbs", // 6
    "",
    "Intro.",
    "",
    "## GDR-2 Nasal assimilation", // 10
    "",
    "### How it works", // 12
    "",
    "```", // 14
    "# not a heading",
    "```", // 16
    "",
    "Text.",
    "",
    "---", // 20: a rule, not a header
    "",
    "### Examples", // 22
    "",
    "```{.gloss}", // 24
    "\\tx-id  x",
    "```", // 26
    "",
  ].join("\n");
  const { symbols, folds } = guideOutline(COPY);

  test("# is a part, ## a section and ### a heading; a fenced # line is no heading", () => {
    expect(show(symbols)).toEqual([
      "GDR-1 Verbs [part 6-26]",
      "  GDR-2 Nasal assimilation [section 10-26]",
      "    How it works [heading 12-20]",
      "    Examples [heading 22-26]",
    ]);
  });

  test("front matter, the query fence and the gloss fence fold", () => {
    expect(spans(folds)).toEqual(["0-4", "6-26", "10-26", "12-20", "14-16", "22-26", "24-26"]);
    expect(folds[0]?.region).toBe(true);
  });

  test("CRLF line endings give the same outline", () => {
    expect(show(guideOutline(COPY.replace(/\n/g, "\r\n")).symbols)).toEqual(show(symbols));
  });
});

describe("guideOutline edges", () => {
  test("an empty document and plain prose have no symbols and no folds", () => {
    expect(guideOutline("")).toEqual({ symbols: [], folds: [] });
    expect(guideOutline("Just words.\n\nMore words.\n")).toEqual({ symbols: [], folds: [] });
  });

  test("an unclosed fence or div makes no fold, and an empty heading still has a name", () => {
    const { symbols, folds } = guideOutline("# \n\n```\ncode\n\n::: {.x}\ntext\n");
    // Only the heading folds (it covers the rest of the file); the fence at line 2 and the div at line 5 do not.
    expect(spans(folds)).toEqual(["0-6"]);
    expect(symbols.every((s) => s.name !== "")).toBe(true);
  });

  test("a whole-Guide export of 30 sections and 160 headings reads in a few milliseconds", () => {
    const one = EXPORT.split("\n").slice(0, 47).join("\n");
    const big = Array.from({ length: 40 }, () => one).join("\n");
    const t = performance.now();
    const { symbols } = guideOutline(big);
    const ms = performance.now() - t;
    expect(symbols.length).toBeGreaterThan(0);
    // Loose on purpose: a slow runner must not fail this, but a quadratic pass over 1,900 lines would.
    expect(ms).toBeLessThan(250);
  });
});

describe("plainText", () => {
  test("drops span markup, links and a trailing attribute group", () => {
    expect(plainText("[Verbs]{.v} and [more](/objects/x) {#id}")).toBe("Verbs and more");
  });
});
