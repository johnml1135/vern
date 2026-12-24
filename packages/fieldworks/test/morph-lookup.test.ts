import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, test } from "vitest";
import { ProjectIndex } from "../src/index.ts";

const g = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const STEM = "d7f713e8-e8cf-11d3-9764-00c04f186933";
const NFD_E = "é"; // e + combining acute
const NFC_E = "é";

// Analysis writing systems: en current, fr listed but not current. Gloss "cheval" exists only in `de`,
// which is not an analysis writing system.
const fwdata = `<?xml version="1.0" encoding="utf-8"?>
<languageproject version="7000072">
<rt class="LangProject" guid="${g(1)}">
<AnalysisWss><Uni>en fr</Uni></AnalysisWss><CurAnalysisWss><Uni>en</Uni></CurAnalysisWss>
<CurVernWss><Uni>id</Uni></CurVernWss><VernWss><Uni>id</Uni></VernWss>
</rt>
<rt class="MoMorphType" guid="${STEM}" ownerguid="${g(2)}"><Name><AUni ws="en">stem</AUni></Name></rt>
<rt class="PartOfSpeech" guid="${g(10)}" ownerguid="${g(3)}">
<Abbreviation><AUni ws="en">v</AUni></Abbreviation><Name><AUni ws="en">Verb</AUni></Name></rt>
<rt class="PartOfSpeech" guid="${g(11)}" ownerguid="${g(10)}">
<Abbreviation><AUni ws="en">vt</AUni></Abbreviation><Name><AUni ws="en">Transitive</AUni></Name></rt>
<rt class="PartOfSpeech" guid="${g(12)}" ownerguid="${g(3)}">
<Abbreviation><AUni ws="en">n</AUni></Abbreviation><Name><AUni ws="en">Noun</AUni></Name></rt>
<rt class="MoInflClass" guid="${g(13)}" ownerguid="${g(10)}">
<Abbreviation><AUni ws="en">cl1</AUni></Abbreviation><Name><AUni ws="en">Class One</AUni></Name></rt>

<!-- baca: one stem MSA in the sub-category Transitive; glosses read (en), lire (fr), cheval (de) -->
<rt class="LexEntry" guid="${g(100)}"><LexemeForm><objsur guid="${g(101)}" t="o" /></LexemeForm>
<MorphoSyntaxAnalyses><objsur guid="${g(102)}" t="o" /></MorphoSyntaxAnalyses>
<Senses><objsur guid="${g(103)}" t="o" /></Senses></rt>
<rt class="MoStemAllomorph" guid="${g(101)}" ownerguid="${g(100)}"><Form><AUni ws="id">baca</AUni></Form><MorphType><objsur guid="${STEM}" t="r" /></MorphType></rt>
<rt class="MoStemMsa" guid="${g(102)}" ownerguid="${g(100)}"><PartOfSpeech><objsur guid="${g(11)}" t="r" /></PartOfSpeech></rt>
<rt class="LexSense" guid="${g(103)}" ownerguid="${g(100)}"><Gloss><AUni ws="en">read</AUni><AUni ws="fr">lire</AUni><AUni ws="de">cheval</AUni></Gloss>
<MorphoSyntaxAnalysis><objsur guid="${g(102)}" t="r" /></MorphoSyntaxAnalysis></rt>

<!-- jalan: two senses, a noun stem MSA (go) and a verb stem MSA (walk) -->
<rt class="LexEntry" guid="${g(200)}"><LexemeForm><objsur guid="${g(201)}" t="o" /></LexemeForm>
<MorphoSyntaxAnalyses><objsur guid="${g(202)}" t="o" /><objsur guid="${g(203)}" t="o" /></MorphoSyntaxAnalyses>
<Senses><objsur guid="${g(204)}" t="o" /><objsur guid="${g(205)}" t="o" /></Senses></rt>
<rt class="MoStemAllomorph" guid="${g(201)}" ownerguid="${g(200)}"><Form><AUni ws="id">jalan</AUni></Form><MorphType><objsur guid="${STEM}" t="r" /></MorphType></rt>
<rt class="MoStemMsa" guid="${g(202)}" ownerguid="${g(200)}"><PartOfSpeech><objsur guid="${g(12)}" t="r" /></PartOfSpeech></rt>
<rt class="MoStemMsa" guid="${g(203)}" ownerguid="${g(200)}"><PartOfSpeech><objsur guid="${g(10)}" t="r" /></PartOfSpeech></rt>
<rt class="LexSense" guid="${g(204)}" ownerguid="${g(200)}"><Gloss><AUni ws="en">road</AUni></Gloss>
<MorphoSyntaxAnalysis><objsur guid="${g(202)}" t="r" /></MorphoSyntaxAnalysis></rt>
<rt class="LexSense" guid="${g(205)}" ownerguid="${g(200)}"><Gloss><AUni ws="en">walk</AUni></Gloss>
<MorphoSyntaxAnalysis><objsur guid="${g(203)}" t="r" /></MorphoSyntaxAnalysis></rt>

<!-- a decomposed gloss, and a gloss that is the placeholder -->
<rt class="LexEntry" guid="${g(300)}"><LexemeForm><objsur guid="${g(301)}" t="o" /></LexemeForm>
<MorphoSyntaxAnalyses><objsur guid="${g(302)}" t="o" /></MorphoSyntaxAnalyses>
<Senses><objsur guid="${g(303)}" t="o" /></Senses></rt>
<rt class="MoStemAllomorph" guid="${g(301)}" ownerguid="${g(300)}"><Form><AUni ws="id">kafe</AUni></Form><MorphType><objsur guid="${STEM}" t="r" /></MorphType></rt>
<rt class="MoStemMsa" guid="${g(302)}" ownerguid="${g(300)}"><PartOfSpeech><objsur guid="${g(12)}" t="r" /></PartOfSpeech></rt>
<rt class="LexSense" guid="${g(303)}" ownerguid="${g(300)}"><Gloss><AUni ws="en">caf${NFD_E}</AUni><AUni ws="fr">***</AUni></Gloss>
<MorphoSyntaxAnalysis><objsur guid="${g(302)}" t="r" /></MorphoSyntaxAnalysis></rt>
</languageproject>`;

let ix: ProjectIndex;
beforeAll(async () => {
  const dir = mkdtempSync(join(tmpdir(), "vern-morph-"));
  const path = join(dir, "P.fwdata");
  writeFileSync(path, fwdata);
  ix = await ProjectIndex.build(path);
});

describe("msasByGloss", () => {
  test("matches the analysis-ws gloss of the sense linked to each MSA, ignoring case", () => {
    expect(ix.msasByGloss("READ")).toEqual([{ entryId: g(100), msaIds: [g(102)] }]);
    expect(ix.msasByGloss("walk")).toEqual([{ entryId: g(200), msaIds: [g(203)] }]);
    expect(ix.msasByGloss("road")).toEqual([{ entryId: g(200), msaIds: [g(202)] }]);
  });

  test("a gloss in a writing system that is not an analysis one does not match", () => {
    expect(ix.msasByGloss("cheval")).toEqual([]);
  });

  test("only the first analysis writing system with a gloss counts", () => {
    // en has a gloss, so the fr gloss `lire` is not the sense's gloss (LibLCM order).
    expect(ix.msasByGloss("lire")).toEqual([]);
  });

  test("NFC and NFD spellings are the same gloss", () => {
    expect(ix.msasByGloss(`caf${NFC_E}`)).toEqual([{ entryId: g(300), msaIds: [g(302)] }]);
    expect(ix.msasByGloss(`caf${NFD_E}`)).toEqual([{ entryId: g(300), msaIds: [g(302)] }]);
  });

  test("the *** placeholder and an empty gloss match nothing", () => {
    expect(ix.msasByGloss("***")).toEqual([]);
    expect(ix.msasByGloss(" ")).toEqual([]);
  });
});

describe("stemMsasByCategory", () => {
  test("follows the category tree: Verb includes the stems under Transitive", () => {
    expect(ix.stemMsasByCategory("Verb")).toEqual([
      { entryId: g(100), msaIds: [g(102)] },
      { entryId: g(200), msaIds: [g(203)] },
    ]);
    expect(ix.stemMsasByCategory("vt")).toEqual([{ entryId: g(100), msaIds: [g(102)] }]);
  });

  test("returns the MSA of the category, not every MSA of the entry", () => {
    expect(ix.stemMsasByCategory("noun")).toEqual([
      { entryId: g(200), msaIds: [g(202)] },
      { entryId: g(300), msaIds: [g(302)] },
    ]);
    expect(ix.stemMsasByCategory("adverb")).toEqual([]);
  });
});

describe("classToken", () => {
  test("names the other meanings a token has in Motif", () => {
    expect(ix.classToken("Stem")).toBe("kind");
    expect(ix.classToken("inflectional")).toBe("kind");
    expect(ix.classToken("DERIVATIONAL")).toBe("kind");
    expect(ix.classToken("affix")).toBe("kind");
    expect(ix.classToken("class one")).toBe("inflection-class");
    expect(ix.classToken("cl1")).toBe("inflection-class");
    expect(ix.classToken("read")).toBeUndefined();
  });
});

/** A one-entry project: the analysis writing systems, and the entry's MSA and senses as XML. */
async function indexOf(
  wss: { cur: string; analysis: string },
  entry: { msa: string; senses: string },
): Promise<ProjectIndex> {
  const xml = `<?xml version="1.0" encoding="utf-8"?>
<languageproject version="7000072">
<rt class="LangProject" guid="${g(1)}">
<AnalysisWss><Uni>${wss.analysis}</Uni></AnalysisWss><CurAnalysisWss><Uni>${wss.cur}</Uni></CurAnalysisWss>
<CurVernWss><Uni>id</Uni></CurVernWss><VernWss><Uni>id</Uni></VernWss>
</rt>
<rt class="MoMorphType" guid="${STEM}" ownerguid="${g(2)}"><Name><AUni ws="en">stem</AUni></Name></rt>
<rt class="LexEntry" guid="${g(100)}"><LexemeForm><objsur guid="${g(101)}" t="o" /></LexemeForm>
<MorphoSyntaxAnalyses><objsur guid="${g(102)}" t="o" /></MorphoSyntaxAnalyses>
<Senses><objsur guid="${g(103)}" t="o" /><objsur guid="${g(104)}" t="o" /></Senses></rt>
<rt class="MoStemAllomorph" guid="${g(101)}" ownerguid="${g(100)}"><Form><AUni ws="id">x</AUni></Form><MorphType><objsur guid="${STEM}" t="r" /></MorphType></rt>
${entry.msa}
${entry.senses}
</languageproject>`;
  const path = join(mkdtempSync(join(tmpdir(), "vern-morph-")), "P.fwdata");
  writeFileSync(path, xml);
  return ProjectIndex.build(path);
}
const link = `<MorphoSyntaxAnalysis><objsur guid="${g(102)}" t="r" /></MorphoSyntaxAnalysis>`;
const stemMsa = `<rt class="MoStemMsa" guid="${g(102)}" ownerguid="${g(100)}"></rt>`;
const sense = (n: number, gloss: string, linked = true) =>
  `<rt class="LexSense" guid="${g(n)}" ownerguid="${g(100)}"><Gloss>${gloss}</Gloss>${linked ? link : ""}</rt>`;
const hit = [{ entryId: g(100), msaIds: [g(102)] }];

describe("gloss rules, one writing-system order at a time", () => {
  test("an unclassified affix's gloss is found (Motif reads MoUnclassifiedAffixMsa, kind affix)", async () => {
    const x = await indexOf(
      { cur: "en", analysis: "en" },
      {
        msa: `<rt class="MoUnclassifiedAffixMsa" guid="${g(102)}" ownerguid="${g(100)}"></rt>`,
        senses:
          sense(103, `<AUni ws="en">RECIP</AUni>`) +
          sense(104, `<AUni ws="en">other</AUni>`, false),
      },
    );
    expect(x.msasByGloss("RECIP")).toEqual([{ ...hit[0], stem: false }]);
    expect(x.stemMsasByCategory("RECIP")).toEqual([]);
  });

  test("English is read last even when it is not listed as an analysis writing system", async () => {
    const x = await indexOf(
      { cur: "fr", analysis: "fr" },
      { msa: stemMsa, senses: sense(103, `<AUni ws="en">read</AUni>`) },
    );
    expect(x.msasByGloss("read")).toEqual(hit);
  });

  test("the first writing system that has a gloss wins, wherever it is in the order", async () => {
    // fr is current but empty, es is listed second: es is the gloss; the later en one is not.
    const x = await indexOf(
      { cur: "fr", analysis: "fr es" },
      { msa: stemMsa, senses: sense(103, `<AUni ws="es">leer</AUni><AUni ws="en">read</AUni>`) },
    );
    expect(x.msasByGloss("leer")).toEqual(hit);
    expect(x.msasByGloss("read")).toEqual([]);
  });

  test("a sense not linked to the MSA still supplies the gloss: the entry's first sense", async () => {
    const x = await indexOf(
      { cur: "en", analysis: "en" },
      {
        msa: stemMsa,
        senses:
          sense(103, `<AUni ws="en">first</AUni>`, false) +
          sense(104, `<AUni ws="en">second</AUni>`, false),
      },
    );
    expect(x.msasByGloss("first")).toEqual(hit);
    expect(x.msasByGloss("second")).toEqual([]);
  });

  test("a *** gloss is no gloss, and does not fall through to a later writing system", async () => {
    const x = await indexOf(
      { cur: "en", analysis: "en fr" },
      { msa: stemMsa, senses: sense(103, `<AUni ws="en">***</AUni><AUni ws="fr">lire</AUni>`) },
    );
    expect(x.msasByGloss("***")).toEqual([]);
    expect(x.msasByGloss("lire")).toEqual([]);
  });
});
