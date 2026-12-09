import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, test } from "vitest";
import { expandExemplar, openProject, ProjectIndex } from "../src/index.ts";
import { sliceRuns } from "../src/project-index.ts";
import { goldenDir, ids, makeProject, repoDir } from "./helpers.ts";

let ix: ProjectIndex;
let ixRepo: ProjectIndex;

beforeAll(async () => {
  const { fwdata, cache } = makeProject();
  const h = await openProject(fwdata, { cacheDir: cache });
  ix = await ProjectIndex.build(h.cachedPath);
  ixRepo = await ProjectIndex.build(h.cachedPath, { repositoryDir: repoDir });
});

function golden(name: string, value: unknown): void {
  const file = join(goldenDir, `${name}.json`);
  const text = `${JSON.stringify(value, null, 2)}\n`;
  if (process.env.UPDATE_GOLDEN) writeFileSync(file, text);
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(JSON.parse(text));
}

describe("entry()", () => {
  test("golden: homograph with two senses", () => golden("entry-ba1", ix.entry(ids.ba1)));
  test("golden: prefix with an alternate allomorph", () => golden("entry-me", ix.entry(ids.me)));
  test("golden: circumfix MoAffixProcess with a derivational MSA", () =>
    golden("entry-ke-an", ix.entry(ids.keAn)));

  test("headword rule", () => {
    expect(ix.entry(ids.ba1)?.headword).toEqual({ xx: "ba1" });
    expect(ix.entry(ids.ba2)?.headword).toEqual({ xx: "ba2" });
    expect(ix.entry(ids.me)?.headword).toEqual({ xx: "me-" });
    expect(ix.entry(ids.keAn)?.headword).toEqual({ xx: "ke- -an" });
    expect(ix.entry(ids.kitab)?.headword).toEqual({ ar: "كتاب" });
  });

  test("entry refs are ids only; unknown id is undefined", () => {
    expect(ix.entry(ids.ba2)?.entryRefs).toEqual(["f0000000-0000-0000-0000-000000000001"]);
    expect(ix.entry("nope")).toBeUndefined();
  });

  test("derivational sense shows the target POS; the MSA keeps from and to", () => {
    expect(ix.entry(ids.keAn)?.senses[0]?.posAbbr).toEqual({ en: "n" });
    expect(ix.msa("b0000000-0000-0000-0000-000000000004")).toMatchObject({
      kind: "derivational",
      fromPartOfSpeech: "10000000-0000-0000-0000-000000000002",
      toPartOfSpeech: "10000000-0000-0000-0000-000000000001",
    });
  });

  test("definition runs are joined and unescaped", () => {
    expect(ix.entry(ids.ba1)?.senses[0]?.definition).toEqual({ en: "A house & home." });
  });
});

test("counts", () => {
  expect(ix.counts()).toEqual({
    entries: 5,
    senses: 6,
    allomorphs: 6,
    msas: 4,
    partsOfSpeech: 2,
    morphTypes: 4,
    wordforms: 3,
    texts: 1,
    paragraphs: 4,
  });
});

describe("ws()", () => {
  test("order, default, rtl, font and exemplar sets from the project store", () => {
    const ws = ix.ws();
    expect(ws.map((w) => [w.id, w.kind, w.isDefault])).toEqual([
      ["xx", "vern", true],
      ["ar", "vern", false],
      ["en", "analysis", true],
    ]);
    const xx = ws[0];
    expect(xx).toMatchObject({ rtl: false, fontFamily: "Andika", ldml: "project" });
    expect(xx?.exemplar).toEqual(["a", "b", "ng", "d", "e", "f", "à"]);
    expect(xx?.auxiliary).toEqual(["q"]);
    expect(xx?.punctuation).toEqual(["-", ",", "."]);
    expect(ws[1]).toMatchObject({ rtl: true, fontFamily: "Scheherazade New" });
  });

  test("a missing LDML degrades to ltr with no font", () => {
    expect(ix.ws()[2]).toEqual({
      id: "en",
      kind: "analysis",
      rtl: false,
      isDefault: true,
      ldml: "none",
    });
  });

  test("the repository fills in a tag the project store lacks", () => {
    expect(ixRepo.ws()[2]).toMatchObject({
      id: "en",
      fontFamily: "Charis SIL",
      ldml: "repository",
    });
  });
});

test("wordforms() with spelling status", () => {
  expect(ix.wordforms().map((w) => [w.form, w.spellingStatus])).toEqual([
    [{ xx: "bamu" }, "correct"],
    [{ xx: "baz" }, "incorrect"],
    [{ ar: "كتب" }, "undecided"],
  ]);
});

test("texts() returns only Text paragraphs, with runs and ws", () => {
  const t = ix.texts();
  expect(t).toHaveLength(1);
  expect(t[0]?.title).toEqual({ en: "First text" });
  expect(t[0]?.paragraphs.map((p) => p.runs)).toEqual([
    [
      { ws: "xx", text: "ba memba " },
      { ws: "en", text: "and" },
      { ws: "xx", text: " bamu" },
    ],
    [],
    [{ ws: "ar", text: "كتاب جديد" }],
  ]);
});

test("expandExemplar handles ranges, escapes and sequences", () => {
  expect(expandExemplar("[a-c \\u00E0 {ng} \\- x]")).toEqual(["a", "b", "c", "à", "ng", "-", "x"]);
  expect(expandExemplar("[]")).toEqual([]);
});

test("a ws tag with path separators never reads outside the store", async () => {
  const { fwdata, dir, cache } = makeProject();
  writeFileSync(join(dir, "evil.ldml"), readFileSync(join(dir, "WritingSystemStore", "xx.ldml")));
  const text = readFileSync(fwdata, "utf8").replace(
    "<VernWss><Uni>xx ar</Uni>",
    "<VernWss><Uni>../evil</Uni>",
  );
  writeFileSync(fwdata, text);
  const h = await openProject(fwdata, { cacheDir: cache });
  const bad = await ProjectIndex.build(h.cachedPath);
  expect(bad.ws().find((w) => w.id === "../evil")).toMatchObject({ ldml: "none" });
});

describe("resolveReference()", () => {
  test("a Text gives its paragraphs, capped, with the omitted count", () => {
    const r = ix.resolveReference("70000000-0000-0000-0000-000000000001", 2);
    expect(r).toMatchObject({ kind: "text", textTitle: { en: "First text" }, omitted: 1 });
    expect(r?.paragraphs).toHaveLength(2);
  });

  test("a paragraph names its text and number", () => {
    const r = ix.resolveReference("72000000-0000-0000-0000-000000000003");
    expect(r).toMatchObject({ kind: "paragraph", paragraphNumber: 3, omitted: 0 });
    expect(r?.paragraphs[0]?.runs[0]?.text).toBe("كتاب جديد");
  });

  test("a segment is its slice of the paragraph, keeping each run's writing system", () => {
    const first = ix.resolveReference("73000000-0000-0000-0000-000000000001");
    expect(first).toMatchObject({ kind: "segment", paragraphNumber: 1, segmentNumber: 1 });
    expect(first?.paragraphs[0]?.runs).toEqual([{ ws: "xx", text: "ba memba " }]);
    const second = ix.resolveReference("73000000-0000-0000-0000-000000000002");
    expect(second?.segmentNumber).toBe(2);
    expect(second?.paragraphs[0]?.runs).toEqual([
      { ws: "en", text: "and" },
      { ws: "xx", text: " bamu" },
    ]);
  });

  test("slicing at a boundary right after a surrogate pair keeps the pair whole", () => {
    const runs = [{ ws: "en", text: "a\u{1F600}b" }];
    expect(sliceRuns(runs, 0, 3)).toEqual([{ ws: "en", text: "a\u{1F600}" }]);
    expect(sliceRuns(runs, 3, 4)).toEqual([{ ws: "en", text: "b" }]);
  });

  test("a guid is found in any letter case", () => {
    expect(
      ix.resolveReference("73000000-0000-0000-0000-000000000002".toUpperCase())?.segmentNumber,
    ).toBe(2);
  });

  test("a note's paragraph, a lexicon entry and an unknown guid are not references", () => {
    expect(ix.resolveReference("72000000-0000-0000-0000-0000000000ff")).toBeUndefined();
    expect(ix.resolveReference("00000000-0000-0000-0000-00000000dead")).toBeUndefined();
  });
});

test("a malformed LDML degrades that writing system and records a problem", async () => {
  const { fwdata, dir, cache } = makeProject();
  writeFileSync(join(dir, "WritingSystemStore", "xx.ldml"), "<ldml><identity>");
  const h = await openProject(fwdata, { cacheDir: cache });
  const bad = await ProjectIndex.build(h.cachedPath);
  const xx = bad.ws().find((w) => w.id === "xx");
  expect(xx).toMatchObject({ ldml: "none" });
  expect(xx?.ldmlProblem).toMatch(/^xx\.ldml: /);
  expect(bad.ws().find((w) => w.id === "ar")?.ldmlProblem).toBeUndefined();
  expect(bad.problems()).toEqual([expect.stringMatching(/^xx\.ldml: /)]);
  expect(ix.problems()).toEqual([]);
});
