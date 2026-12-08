// Checks of `{.interlinear}` examples. Codes and semantics follow Motif ADR 0005 D10 (`guide.interlinear-*`)
// and GdrSyncCodes (`guide.example-*`); the Swahili block is the one in the ADR.
import { describe, expect, it } from "vitest";
import {
  type AnalysisLike,
  checkInterlinears,
  INTERLINEAR_CODES,
  type InterlinearDeps,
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

const morph = (form: string, gloss: string, headword = form) => ({ form, headword, gloss });
const parsed = (...analyses: AnalysisLike["analyses"][number]["morphs"][]): AnalysisLike => ({
  status: "ok",
  capped: false,
  analyses: analyses.map((morphs) => ({ morphs })),
});

const NILISOMA = parsed([
  morph("ni", "1SG"),
  morph("li", "PST"),
  morph("som", "read"),
  morph("a", "FV"),
]);
const KITABU = parsed([morph("kitabu", "book")]);

function deps(
  table: Record<string, AnalysisLike>,
  known?: (m: string) => boolean,
): InterlinearDeps {
  return {
    analyze: async (word) =>
      table[word]
        ? { ok: true, value: table[word] }
        : { ok: true, value: { status: "no-parse", capped: false, analyses: [] } },
    ...(known ? { knownForm: known } : {}),
  };
}

describe("checkInterlinears", () => {
  it("marks words whose morphemes and glosses the engine reproduces as agreeing", async () => {
    const r = await checkInterlinears(doc(SWAHILI), deps({ nilisoma: NILISOMA, kitabu: KITABU }));
    expect(r.state).toBe("checked");
    const [il] = r.interlinears;
    expect(il?.block).toBe(1);
    expect(il?.columns.map((c) => c.status)).toEqual(["agrees", "agrees"]);
    expect(il?.findings).toEqual([]);
  });

  it("reports guide.example-not-parsing for a word with no analysis", async () => {
    const r = await checkInterlinears(doc(SWAHILI), deps({ kitabu: KITABU }));
    const il = r.interlinears[0];
    expect(il?.columns[0]?.status).toBe("not-parsing");
    expect(il?.findings.map((f) => [f.code, f.column])).toEqual([
      [INTERLINEAR_CODES.notParsing, 0],
    ]);
  });

  it("reports guide.example-analysis-changed when no analysis uses the cited morphemes", async () => {
    const other = parsed([morph("nili", "1SG.PST"), morph("som", "read"), morph("a", "FV")]);
    const r = await checkInterlinears(doc(SWAHILI), deps({ nilisoma: other, kitabu: KITABU }));
    const col = r.interlinears[0]?.columns[0];
    expect(col?.status).toBe("morphemes-differ");
    expect(col?.engine).toEqual([
      { morphemes: ["nili", "som", "a"], glosses: ["1SG.PST", "read", "FV"] },
    ]);
    expect(r.interlinears[0]?.findings[0]?.code).toBe(INTERLINEAR_CODES.analysisChanged);
  });

  it("reports the same code when the morphemes agree and a gloss differs, ignoring case", async () => {
    const lower = parsed([
      morph("ni", "1sg"),
      morph("li", "PST"),
      morph("som", "read"),
      morph("a", "FV"),
    ]);
    expect(
      (await checkInterlinears(doc(SWAHILI), deps({ nilisoma: lower, kitabu: KITABU })))
        .interlinears[0]?.columns[0]?.status,
    ).toBe("agrees");
    const wrong = parsed([
      morph("ni", "1SG"),
      morph("li", "FUT"),
      morph("som", "read"),
      morph("a", "FV"),
    ]);
    const r = await checkInterlinears(doc(SWAHILI), deps({ nilisoma: wrong, kitabu: KITABU }));
    expect(r.interlinears[0]?.columns[0]?.status).toBe("glosses-differ");
    expect(r.interlinears[0]?.findings[0]?.code).toBe(INTERLINEAR_CODES.analysisChanged);
  });

  it("agrees when any one of several analyses matches, and matches a headword with its markers", async () => {
    const r = await checkInterlinears(
      doc(SWAHILI),
      deps({
        nilisoma: parsed(
          [morph("x", "?")],
          [
            morph("ni-", "1SG", "ni-"),
            morph("li-", "PST"),
            morph("som", "read"),
            morph("-a", "FV"),
          ],
        ),
        kitabu: KITABU,
      }),
    );
    expect(r.interlinears[0]?.columns[0]?.status).toBe("agrees");
  });

  it("leaves a word unchecked, not wrong, when the parse was capped or failed", async () => {
    const d: InterlinearDeps = {
      analyze: async (word) =>
        word === "nilisoma"
          ? { ok: false, error: { code: "timeout", message: "took too long" } }
          : { ok: true, value: { status: "cap", capped: true, analyses: [] } },
    };
    const r = await checkInterlinears(doc(SWAHILI), d);
    const cols = r.interlinears[0]?.columns;
    expect(cols?.map((c) => c.status)).toEqual(["unchecked", "unchecked"]);
    expect(cols?.[0]?.reason).toContain("took too long");
    expect(r.interlinears[0]?.findings).toEqual([]);
  });

  it("reports guide.interlinear-unknown-morpheme for forms no lexical entry has, without hyphens or case", async () => {
    const known = new Set(["ni", "li", "som", "a", "kitabu"]);
    const text = SWAHILI.replace("[ni-li-som-a kitabu]", "[Ni-li-SOM-a kitabo]");
    const r = await checkInterlinears(
      doc(text),
      deps({ nilisoma: NILISOMA, kitabu: KITABU }, (m) => known.has(m)),
    );
    const f = r.interlinears[0]?.findings.filter(
      (x) => x.code === INTERLINEAR_CODES.unknownMorpheme,
    );
    expect(f?.map((x) => x.column)).toEqual([1]);
    expect(f?.[0]?.message).toContain("kitabo");
  });

  it("reports guide.interlinear-misaligned without the engine, for token counts and morpheme-gloss counts", async () => {
    const short = SWAHILI.replace("gloss: 1SG-PST-read-FV book", "gloss: 1SG-PST-read-FV");
    const a = await checkInterlinears(doc(short), {});
    expect(a.interlinears[0]?.findings.map((f) => f.code)).toContain(INTERLINEAR_CODES.misaligned);
    const uneven = SWAHILI.replace("1SG-PST-read-FV book", "1SG-PST-read book");
    const b = await checkInterlinears(doc(uneven), deps({ nilisoma: NILISOMA, kitabu: KITABU }));
    const mis = b.interlinears[0]?.findings.find((f) => f.code === INTERLINEAR_CODES.misaligned);
    expect(mis?.column).toBe(0);
    // A column whose glosses do not pair with its morphemes is not compared against the engine's glosses.
    expect(b.interlinears[0]?.columns[0]?.status).toBe("agrees");
  });

  it("with no engine and no lexicon gives only the structural check, state no-engine", async () => {
    const r = await checkInterlinears(doc(SWAHILI), {});
    expect(r.state).toBe("no-engine");
    expect(r.interlinears[0]?.columns.every((c) => c.status === "unchecked")).toBe(true);
  });

  it("caps the words it analyzes and says so", async () => {
    const calls: string[] = [];
    const d: InterlinearDeps = {
      analyze: async (w) => {
        calls.push(w);
        return { ok: true, value: parsed() };
      },
    };
    const r = await checkInterlinears(doc(SWAHILI), d, { maxWords: 1 });
    expect(calls).toHaveLength(1);
    expect(r.note).toContain("1");
    expect(r.interlinears[0]?.columns[1]?.status).toBe("unchecked");
  });

  it("analyzes each distinct word once", async () => {
    const twice = `${SWAHILI}\n${SWAHILI}`;
    let n = 0;
    await checkInterlinears(doc(twice), {
      analyze: async () => {
        n++;
        return { ok: true, value: parsed() };
      },
    });
    expect(n).toBe(2);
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
