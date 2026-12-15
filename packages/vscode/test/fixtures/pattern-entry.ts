import { readFileSync, writeFileSync } from "node:fs";

// A lexical pattern entry for the public tam sample (#281). The pinned sample has none, so PanGloss's `stems` answers
// "unavailable" and the Root finder's proposals, Accept and re-check are untested. A test copies the sample project
// and calls `addPatternEntry` on the COPY: a natural class `Any` holding every phoneme, and a noun stem entry whose
// allomorph is `[Any]*` (HermitCrab's lexical pattern; FieldWorks' Lexicon "Pattern" entry). The sample is never changed.

/** The guids this adds, so a test can find them. */
export const PATTERN = {
  entry: "0badf00d-0000-4000-8000-000000000001",
  allomorph: "0badf00d-0000-4000-8000-000000000002",
  msa: "0badf00d-0000-4000-8000-000000000003",
  sense: "0badf00d-0000-4000-8000-000000000004",
  naturalClass: "0badf00d-0000-4000-8000-000000000005",
  form: "[Any]*",
  gloss: "any noun",
} as const;

/**
 * Adds the pattern entry to a COPY of the tam project (`.fwdata`). The entry takes the part of speech and the
 * inflection class of the first stem entry the project has, so it is a noun like the real ones.
 */
export function addPatternEntry(fwdata: string): void {
  let xml = readFileSync(fwdata, "utf8");
  const phonemes = [...xml.matchAll(/<rt class="PhPhoneme" guid="([0-9a-f-]{36})"/g)].map(
    (m) => m[1],
  );
  if (phonemes.length === 0) throw new Error("the project has no phonemes");
  const owner = /<rt class="PhPhonData" guid="([0-9a-f-]{36})"/.exec(xml)?.[1];
  if (!owner) throw new Error("the project has no phonological data");
  const msa = /<rt class="MoStemMsa" [^>]*>([\s\S]*?)<\/rt>/.exec(xml)?.[1];
  if (!msa) throw new Error("the project has no stem entry to copy a part of speech from");
  const list = "<NaturalClasses>\n";
  const at = xml.indexOf(list, xml.indexOf(`<rt class="PhPhonData" guid="${owner}"`));
  if (at < 0) throw new Error("the phonological data has no natural classes");
  xml = `${xml.slice(0, at + list.length)}<objsur guid="${PATTERN.naturalClass}" t="o" />\n${xml.slice(at + list.length)}`;
  const rt = (cls: string, guid: string, ownerGuid: string | undefined, body: string) =>
    `<rt class="${cls}" guid="${guid}"${ownerGuid ? ` ownerguid="${ownerGuid}"` : ""}>\n${body}</rt>\n`;
  const added = [
    rt(
      "PhNCSegments",
      PATTERN.naturalClass,
      owner,
      `<Abbreviation>\n<AUni ws="en">Any</AUni>\n</Abbreviation>\n<Name>\n<AUni ws="en">any segment</AUni>\n</Name>\n<Segments>\n${phonemes
        .map((g) => `<objsur guid="${g}" t="r" />\n`)
        .join("")}</Segments>\n`,
    ),
    rt(
      "LexEntry",
      PATTERN.entry,
      undefined,
      `<DoNotUseForParsing val="False" />\n<HomographNumber val="0" />\n<LexemeForm>\n<objsur guid="${PATTERN.allomorph}" t="o" />\n</LexemeForm>\n<MorphoSyntaxAnalyses>\n<objsur guid="${PATTERN.msa}" t="o" />\n</MorphoSyntaxAnalyses>\n<Senses>\n<objsur guid="${PATTERN.sense}" t="o" />\n</Senses>\n`,
    ),
    rt("MoStemMsa", PATTERN.msa, PATTERN.entry, msa.replace(/^\n/, "")),
    rt(
      "MoStemAllomorph",
      PATTERN.allomorph,
      PATTERN.entry,
      `<Form>\n<AUni ws="ta">${PATTERN.form}</AUni>\n</Form>\n<IsAbstract val="False" />\n<MorphType>\n<objsur guid="d7f713e8-e8cf-11d3-9764-00c04f186933" t="r" />\n</MorphType>\n`,
    ),
    rt(
      "LexSense",
      PATTERN.sense,
      PATTERN.entry,
      `<Gloss>\n<AUni ws="en">${PATTERN.gloss}</AUni>\n</Gloss>\n<MorphoSyntaxAnalysis>\n<objsur guid="${PATTERN.msa}" t="r" />\n</MorphoSyntaxAnalysis>\n`,
    ),
  ].join("");
  const end = xml.lastIndexOf("</languageproject>");
  if (end < 0) throw new Error("not a FieldWorks project file");
  writeFileSync(fwdata, `${xml.slice(0, end)}${added}${xml.slice(end)}`);
}
