// The one rule for the MIT conformance witness copy the recorded transcripts and the CI live job share.
// PanGloss's grammarId hashes the project file name and the sibling WritingSystemStore, so the transcripts
// match a binary only when the copy is the project file alone, named w.fwdata. record-transcript.mjs and the
// `live` job in ci.yml both call this; do not copy the witness any other way.
// Usage: node scripts/witness-copy.mjs <witness fieldworks dir> <dest dir>   (prints the project path)
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Copies `<witnessDir>/project.fwdata` to `<destDir>/w.fwdata` (no WritingSystemStore) and returns that path. */
export function prepareWitnessCopy(witnessDir, destDir) {
  mkdirSync(destDir, { recursive: true });
  const out = join(destDir, "w.fwdata");
  copyFileSync(join(witnessDir, "project.fwdata"), out);
  return out;
}

// The wordforms a spelling copy adds, as [guid suffix, writing system, form, SpellingStatus] (FieldWorks: 0 undecided,
// 1 incorrect, 2 correct). They exercise PanGloss's SpellingStatus overlay on the witness grammar (#1113): ga parses
// but is marked incorrect, tada does not parse but is marked correct, taga is a suggestion candidate marked incorrect,
// Da and da conflict, zq has a status PanGloss does not know, and one marked form has no form in the default writing system.
export const SPELLING_MARKS = [
  ["01", "en", "ga", 1],
  ["02", "en", "tada", 2],
  ["03", "en", "taga", 1],
  ["04", "en", "Da", 2],
  ["05", "en", "da", 1],
  ["06", "en", "zq", 3],
  ["07", "zz", "qq", 1],
  ["08", "en", "ba", 0],
];

/** Adds a WfiWordform for each of `SPELLING_MARKS` to the project file at `path`, in place (a copy, never a real project). */
export function addSpellingMarks(path) {
  const records = SPELLING_MARKS.map(
    ([n, ws, form, status]) =>
      `<rt class="WfiWordform" guid="00000000-0000-0000-0000-0000000008${n}">\n<Checksum val="0" />\n<Form>\n<AUni ws="${ws}">${form}</AUni>\n</Form>\n<SpellingStatus val="${status}" />\n</rt>\n`,
  ).join("");
  const text = readFileSync(path, "utf8");
  if (!text.includes("</languageproject>")) throw new Error("no </languageproject> in the project");
  writeFileSync(path, text.replace("</languageproject>", `${records}</languageproject>`));
}

/** The witness copy plus the spelling marks; same name and place rule as `prepareWitnessCopy`. */
export function prepareSpellingCopy(witnessDir, destDir) {
  const out = prepareWitnessCopy(witnessDir, destDir);
  addSpellingMarks(out);
  return out;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [witnessDir, destDir] = process.argv.slice(2);
  if (!witnessDir || !destDir) {
    console.error("usage: witness-copy.mjs <witness fieldworks dir> <dest dir>");
    process.exit(2);
  }
  console.log(prepareWitnessCopy(witnessDir, destDir));
}
