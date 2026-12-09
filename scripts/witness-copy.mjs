// The one rule for the MIT conformance witness copy the recorded transcripts and the CI live job share.
// PanGloss's grammarId hashes the project file name and the sibling WritingSystemStore, so the transcripts
// match a binary only when the copy is the project file alone, named w.fwdata. record-transcript.mjs and the
// `live` job in ci.yml both call this; do not copy the witness any other way.
// Usage: node scripts/witness-copy.mjs <witness fieldworks dir> <dest dir>   (prints the project path)
import { copyFileSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Copies `<witnessDir>/project.fwdata` to `<destDir>/w.fwdata` (no WritingSystemStore) and returns that path. */
export function prepareWitnessCopy(witnessDir, destDir) {
  mkdirSync(destDir, { recursive: true });
  const out = join(destDir, "w.fwdata");
  copyFileSync(join(witnessDir, "project.fwdata"), out);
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
