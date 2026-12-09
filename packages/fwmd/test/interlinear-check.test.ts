// Checks of `{.interlinear}` examples. The two Motif codes keep Motif's triggers (ADR 0005 D10); the live-parse
// checks carry vern codes. The Swahili and Tamil blocks and the mismatch cases are Motif's GuideInterlinearTests.
import { describe, expect, it } from "vitest";
import {
  type AnalysisLike,
  checkInterlinears,
  exampleLanguages,
  INTERLINEAR_CODES,
  type InterlinearDeps,
  type MorphLike,
  parse,
  unsupportedBlocks,
} from "../src/index.ts";

const FM = '---\nfwmd: 1\nanalysis: "en"\nvernacular: "swh"\n---\n\n';
const doc = (md: string) => parse(FM + md);

const SWAHILI = `Intro.

::: {.interlinear}
word: [nilisoma kitabu]{.v}
morphemes: [ni-li-som-a kitabu]{.v}
gloss: 1SG-PST-read-FV book
translation: I read a book.
:::
`;

const TAMIL = `::: {.interlinear}
word: [நான் புத்தகம் படித்தேன்]{.v}
morphemes: [நான் புத்தகம் படி-த்த்-ஏன்]{.v}
gloss: 1SG book read-PST-1SG
translation: I read the book.
:::
`;

// A tiny lexicon: each form resolves to the entry (and allomorph) ids it belongs to.
const LEX: Record<string, string[]> = {
  ni: ["e-ni"],
  li: ["e-li"],
  som: ["e-som"],
  a: ["e-a"],
  kitabu: ["e-kitabu"],
  mem: ["e-men", "a-mem"],
  men: ["e-men", "a-men"],
  baca: ["e-baca"],
};
const idsOf = (m: string): ReadonlySet<string> => new Set(LEX[m] ?? []);

const morph = (form: string, gloss: string, entryId: string, extra: Partial<MorphLike> = {}) => ({
  form,
  headword: form,
  gloss,
  entryId,
  ...extra,
});
const parsed = (...analyses: MorphLike[][]): AnalysisLike => ({
  status: "ok",
  capped: false,
  analyses: analyses.map((morphs) => ({ morphs })),
});
const NILISOMA = parsed([
  morph("ni", "1SG", "e-ni"),
  morph("li", "PST", "e-li"),
  morph("som", "read", "e-som"),
  morph("a", "FV", "e-a"),
]);
const KITABU = parsed([morph("kitabu", "book", "e-kitabu")]);

function deps(table: Record<string, AnalysisLike>, extra: Partial<InterlinearDeps> = {}) {
  const asked: string[] = [];
  const d: InterlinearDeps = {
    analyze: async (word) => {
      asked.push(word);
      return {
        ok: true,
        value: table[word] ?? { status: "no-parse", capped: false, analyses: [] },
      };
    },
    idsOf,
    ...extra,
  };
  return { d, asked };
}
const run = (md: string, table: Record<string, AnalysisLike>, extra?: Partial<InterlinearDeps>) =>
  checkInterlinears(doc(md), deps(table, extra).d);
const codes = (r: Awaited<ReturnType<typeof run>>) =>
  r.interlinears[0]?.findings.map((f) => f.code) ?? [];

describe("live parse (vern codes)", () => {
  it("marks words whose morphemes and glosses the engine reproduces as agreeing", async () => {
    const r = await run(SWAHILI, { nilisoma: NILISOMA, kitabu: KITABU });
    expect(r.state).toBe("checked");
    expect(r.interlinears[0]?.block).toBe(1);
    expect(r.interlinears[0]?.columns.map((c) => c.status)).toEqual(["agrees", "agrees"]);
    expect(codes(r)).toEqual([]);
  });

  it("reports vern.guide.interlinear-not-parsing, labelled as a vern finding", async () => {
    const r = await run(SWAHILI, { kitabu: KITABU });
    const f = r.interlinears[0]?.findings;
    expect(f?.map((x) => [x.code, x.column, x.source])).toEqual([
      [INTERLINEAR_CODES.notParsing, 0, "vern"],
    ]);
    expect(f?.[0]?.code.startsWith("vern.guide.")).toBe(true);
  });

  it("reports vern.guide.interlinear-analysis-differs when no analysis holds a cited morpheme", async () => {
    const other = parsed([morph("nili", "1SG.PST", "e-nili"), morph("som", "read", "e-som")]);
    const r = await run(SWAHILI, { nilisoma: other, kitabu: KITABU });
    expect(r.interlinears[0]?.columns[0]?.status).toBe("morphemes-differ");
    expect(r.interlinears[0]?.columns[0]?.engine[0]?.morphemes).toEqual(["nili", "som"]);
    expect(codes(r)).toEqual([INTERLINEAR_CODES.analysisDiffers]);
  });

  it("matches by containment: extra morphs, a zero morph or another order still agree", async () => {
    const more = parsed([
      morph("∅", "", "e-zero"),
      morph("a", "FV", "e-a"),
      morph("som", "read", "e-som"),
      morph("li", "PST", "e-li"),
      morph("ni", "1SG", "e-ni"),
    ]);
    const r = await run(SWAHILI, { nilisoma: more, kitabu: KITABU });
    expect(r.interlinears[0]?.columns[0]?.status).toBe("agrees");
  });

  it("agrees when any one of several analyses matches", async () => {
    const r = await run(SWAHILI, {
      nilisoma: parsed([morph("x", "?", "e-x")], NILISOMA.analyses[0]?.morphs ?? []),
      kitabu: KITABU,
    });
    expect(r.interlinears[0]?.columns[0]?.status).toBe("agrees");
  });

  it("matches a cited allomorph to its owning entry (mem- agrees with the engine's meⁿ)", async () => {
    const md =
      "::: {.interlinear}\nword: [membaca]{.v}\nmorphemes: [mem-baca]{.v}\ngloss: AV-read\n:::\n";
    const engine = parsed([
      morph("meⁿ", "AV", "e-men", { formId: "a-men" }),
      morph("baca", "read", "e-baca"),
    ]);
    expect((await run(md, { membaca: engine })).interlinears[0]?.columns[0]?.status).toBe("agrees");
    // The same cited form, but the engine's morph belongs to another entry.
    const other = parsed([morph("meⁿ", "AV", "e-other"), morph("baca", "read", "e-baca")]);
    expect((await run(md, { membaca: other })).interlinears[0]?.columns[0]?.status).toBe(
      "morphemes-differ",
    );
  });

  it("matches an engine morph by its formId or msaId alone, and tolerates an empty engine gloss", async () => {
    const md =
      "::: {.interlinear}\nword: [membaca]{.v}\nmorphemes: [mem-baca]{.v}\ngloss: AV-read\n:::\n";
    const byForm = parsed([
      { form: "x", headword: "x", gloss: "AV", formId: "a-mem" },
      morph("baca", "", "e-baca"),
    ]);
    expect((await run(md, { membaca: byForm })).interlinears[0]?.columns[0]?.status).toBe("agrees");
    const byMsa = parsed([
      { form: "x", headword: "x", gloss: "AV", msaId: "e-men" },
      morph("baca", "read", "e-baca"),
    ]);
    expect((await run(md, { membaca: byMsa })).interlinears[0]?.columns[0]?.status).toBe("agrees");
  });

  it("reports a gloss-only difference as vern.guide.gloss-differs at low severity, ignoring case", async () => {
    const lower = parsed([
      morph("ni", "1sg", "e-ni"),
      morph("li", "pst", "e-li"),
      morph("som", "read", "e-som"),
      morph("a", "FV", "e-a"),
    ]);
    expect(
      (await run(SWAHILI, { nilisoma: lower, kitabu: KITABU })).interlinears[0]?.columns[0]?.status,
    ).toBe("agrees");
    const wrong = parsed([
      morph("ni", "1SG", "e-ni"),
      morph("li", "FUT", "e-li"),
      morph("som", "read", "e-som"),
      morph("a", "FV", "e-a"),
    ]);
    const r = await run(SWAHILI, { nilisoma: wrong, kitabu: KITABU });
    expect(codes(r)).toEqual([INTERLINEAR_CODES.glossDiffers]);
    expect(r.interlinears[0]?.findings[0]?.severity).toBe("low");
  });

  it("leaves a word unchecked, not wrong, when the parse failed or was capped", async () => {
    const d: InterlinearDeps = {
      idsOf,
      analyze: async (word) =>
        word === "nilisoma"
          ? { ok: false, error: { message: "took too long" } }
          : { ok: true, value: { status: "cap", capped: true, analyses: [] } },
    };
    const r = await checkInterlinears(doc(SWAHILI), d);
    const cols = r.interlinears[0]?.columns;
    expect(cols?.map((c) => c.status)).toEqual(["unchecked", "unchecked"]);
    expect(cols?.[0]?.reason).toContain("took too long");
    expect(codes(r)).toEqual([]);
    const partial: AnalysisLike = {
      status: "cap",
      capped: true,
      analyses: [{ morphs: [morph("x", "?", "e-x")] }],
    };
    const p = await run(SWAHILI, { nilisoma: partial, kitabu: KITABU });
    expect(p.interlinears[0]?.columns[0]?.status).toBe("unchecked");
  });

  it("trims punctuation before analyzing and shows the word as written", async () => {
    const md = SWAHILI.replace("[nilisoma kitabu]", "[(nilisoma, kitabu.]");
    const { d, asked } = deps({ nilisoma: NILISOMA, kitabu: KITABU });
    const r = await checkInterlinears(doc(md), d);
    expect(asked).toEqual(["nilisoma", "kitabu"]);
    expect(r.interlinears[0]?.columns.map((c) => c.word)).toEqual(["(nilisoma,", "kitabu."]);
    expect(r.interlinears[0]?.columns.map((c) => c.status)).toEqual(["agrees", "agrees"]);
  });

  it("reads a Tamil block in NFD, by tokens", async () => {
    const r = await checkInterlinears(doc(TAMIL), deps({}, { idsOf: () => new Set(["x"]) }).d);
    const cols = r.interlinears[0]?.columns;
    expect(cols?.map((c) => c.morphemes.length)).toEqual([1, 1, 3]);
    expect(cols?.[2]?.glosses).toEqual(["read", "PST", "1SG"]);
    expect(codes(r)).toEqual([
      INTERLINEAR_CODES.notParsing,
      INTERLINEAR_CODES.notParsing,
      INTERLINEAR_CODES.notParsing,
    ]);
  });

  it("reads a line marked with a writing system", async () => {
    const md = SWAHILI.replace("[nilisoma kitabu]{.v}", "[nilisoma kitabu]{ws=swh}");
    const r = await run(md, { nilisoma: NILISOMA, kitabu: KITABU });
    expect(r.interlinears[0]?.columns.map((c) => c.status)).toEqual(["agrees", "agrees"]);
  });

  it("with no engine says why, and still runs the checks that need none", async () => {
    const a = await checkInterlinears(doc(SWAHILI), { idsOf, unavailable: "engine-not-loaded" });
    expect(a.state).toBe("engine-not-loaded");
    expect(a.interlinears[0]?.columns.every((c) => c.status === "unchecked")).toBe(true);
    expect((await checkInterlinears(doc(SWAHILI), { unavailable: "no-project" })).state).toBe(
      "no-project",
    );
  });

  it("caps the words it analyzes, says so, and analyzes each distinct word once", async () => {
    const one = deps({});
    const r = await checkInterlinears(doc(SWAHILI), one.d, { maxWords: 1 });
    expect(one.asked).toHaveLength(1);
    expect(r.note).toContain("1");
    expect(r.interlinears[0]?.columns[1]?.status).toBe("unchecked");
    const second = SWAHILI.replace("[nilisoma kitabu]", "[kitabu nilisoma]")
      .replace("[ni-li-som-a kitabu]", "[kitabu ni-li-som-a]")
      .replace("1SG-PST-read-FV book", "book 1SG-PST-read-FV");
    const two = deps({});
    await checkInterlinears(doc(`${SWAHILI}\n${second}\n`), two.d);
    expect(two.asked.sort()).toEqual(["kitabu", "nilisoma"]);
  });

  it("stops with state cancelled when the document has moved on", async () => {
    let calls = 0;
    const r = await checkInterlinears(doc(SWAHILI), {
      ...deps({}).d,
      isCurrent: () => calls++ < 1,
    });
    expect(r.state).toBe("cancelled");
  });
});

describe("Motif checks", () => {
  it("reports guide.interlinear-unknown-morpheme for a form no entry has, and nothing more for that column", async () => {
    const md = SWAHILI.replace("[ni-li-som-a kitabu]", "[Ni-li-SOM-a kitabo]");
    const r = await run(md, { nilisoma: NILISOMA, kitabu: KITABU });
    const f = r.interlinears[0]?.findings;
    expect(f?.map((x) => [x.code, x.column, x.source])).toEqual([
      [INTERLINEAR_CODES.unknownMorpheme, 1, "motif"],
    ]);
    expect(f?.[0]?.message).toContain("kitabo");
    expect(r.interlinears[0]?.columns[1]?.status).toBe("unchecked");
  });

  it("reports guide.interlinear-misaligned for token counts (Motif's a b / a / x y)", async () => {
    const r = await run(
      "::: {.interlinear}\nword: a b\nmorphemes: a\ngloss: x y\n:::\n",
      {},
      { analyze: undefined },
    );
    expect(codes(r)).toContain(INTERLINEAR_CODES.misaligned);
  });

  it("reports guide.interlinear-misaligned for a morpheme-gloss count in one column", async () => {
    const r = await run(SWAHILI.replace("1SG-PST-read-FV book", "1SG-PST-read book"), {
      nilisoma: NILISOMA,
      kitabu: KITABU,
    });
    const mis = r.interlinears[0]?.findings.find((f) => f.code === INTERLINEAR_CODES.misaligned);
    expect(mis?.column).toBe(0);
    expect(mis?.message).toContain("4 morpheme(s)");
    expect(r.interlinears[0]?.columns[0]?.status).toBe("agrees");
  });

  it("reports a missing, duplicate and unknown line under the same code", async () => {
    const missing = await run(
      "::: {.interlinear}\nword: a\nmorphemes: a\n:::\n",
      {},
      { analyze: undefined },
    );
    expect(missing.interlinears[0]?.findings.map((f) => f.message)).toContain(
      "An example needs a gloss line.",
    );
    const dup = await run(
      "::: {.interlinear}\nword: a\nword: b\nmorphemes: a\ngloss: x\n:::\n",
      {},
      { analyze: undefined },
    );
    expect(dup.interlinears[0]?.findings.map((f) => f.message)).toContain(
      'The label "word" appears twice.',
    );
    const unk = await run(
      "::: {.interlinear}\nword: a\nmorphemes: a\ngloss: x\nnote: hi\n:::\n",
      {},
      { analyze: undefined },
    );
    expect(unk.interlinears[0]?.findings.map((f) => f.code)).toContain(
      INTERLINEAR_CODES.misaligned,
    );
  });
});

describe("unsupportedBlocks", () => {
  it("names the motif-query and motif-claim blocks vern cannot run, with the reason", () => {
    const d = doc(
      "```motif-query\nid: q\nrun: motif query forms --where kind=plural\n```\n\n```motif-claim\nid: c\nwords: q\nexpect: kind=plural\n```\n\n```motif-show\nquery: q\n```\n",
    );
    const u = unsupportedBlocks(d);
    expect(u.map((x) => [x.block, x.fence])).toEqual([
      [0, "motif-query"],
      [1, "motif-claim"],
    ]);
    expect(u[0]?.reason).toMatch(/corpus/);
  });
});

describe("exampleLanguages and per-example deps (#95)", () => {
  const ex = (w: string) =>
    parse(
      `---\nfwmd: 1\nanalysis: "en"\nvernacular: "id"\n---\n\n::: {.interlinear}\nword: ${w}\nmorphemes: x\ngloss: y\n:::\n`,
    );
  it("is the word line's writing systems, else the Guide's vernacular", () => {
    const [own, dflt] = [ex("[kitabu]{ws=swh}"), ex("[buku]{.v}")];
    expect(exampleLanguages(own, own.blocks[0] as never)).toEqual(["swh"]);
    expect(exampleLanguages(dflt, dflt.blocks[0] as never)).toEqual(["id"]);
  });
  it("forExample picks the deps of each example and an example no project covers is no-grammar", async () => {
    const seen: string[][] = [];
    const r = await checkInterlinears(ex("[kitabu]{ws=swh}"), {
      forExample: (l) => {
        seen.push([...l]);
        return { unavailable: "no-grammar" };
      },
    });
    expect(seen).toEqual([["swh"]]);
    expect(r.state).toBe("no-grammar");
  });
});
