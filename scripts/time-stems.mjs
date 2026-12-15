// Times the Root finder's whole `stems` pass on the public tam sample for one PanGloss binary (the PanGloss #1256
// comparison): every distinct word of the input, in chunks of 40, `limit` 5, `timeoutMs` 10000 (what
// `roots/propose.ts` sends), `serve --guess=false`. Default input: the REAL text the sample ships (its `corpus/*.txt`
// when it has one, else its Grammar Guide `guide/*.fwmd`), Tamil letter runs, distinct. `--fixture`: the generated
// integration word list instead, a size stress test only (lemmas with suffixes glued on, never what users see).
// `--words-file <path>`: one word per line from any file (kept out of the repo when the words are private). Reads both reply shapes: `choices[].class` (before
// v0.40.0) and `.classes`. A note in the PR, never a gate.
// Usage: node scripts/time-stems.mjs <pangloss binary> [workspace dir] [--fixture | --words-file <path>]
import { mkdtempSync, readdirSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ServeClient } from "../packages/engine/src/serve-client.ts";
import { prepareFixture } from "./integration-fixture.mjs";

const bin = process.argv[2];
if (!bin) {
  console.error("usage: node scripts/time-stems.mjs <pangloss binary> [workspace dir]");
  process.exit(2);
}
const args = process.argv
  .slice(2)
  .filter((a, i, all) => !a.startsWith("--") && all[i - 1] !== "--words-file");
const stress = process.argv.includes("--fixture");
const wi = process.argv.indexOf("--words-file");
const wordsFile = wi > 0 ? process.argv[wi + 1] : undefined;
const dir = args[1] ?? mkdtempSync(join(tmpdir(), "vern-stems-time-"));
const fixture = await prepareFixture(dir);
const sampleFiles = (d, want) =>
  readdirSync(d).flatMap((n) => {
    const f = join(d, n);
    return statSync(f).isDirectory() ? sampleFiles(f, want) : want(f) ? [f] : [];
  });
let source;
let texts;
if (wordsFile) {
  source = "a word file given on the command line";
  texts = [readFileSync(wordsFile, "utf8")];
} else if (stress) {
  source = "fixture word list (synthetic size stress)";
  texts = [readFileSync(join(fixture.workspace, fixture.wordList.file), "utf8")];
} else {
  const root = join(dir, "sample");
  const corpus = sampleFiles(root, (f) => /\/corpus\/.*\.txt$/.test(f));
  const files = corpus.length ? corpus : sampleFiles(root, (f) => /\/guide\/.*\.fwmd$/.test(f));
  source = corpus.length
    ? "the sample's corpus/*.txt"
    : "the sample's Grammar Guide text (it ships no corpus/)";
  texts = files.map((f) => readFileSync(f, "utf8"));
}
const words = [...new Set(texts.flatMap((t) => t.match(/[\u0B80-\u0BFF]+/gu) ?? []))];
console.log(`input: ${source}, ${words.length} distinct Tamil words`);
const client = new ServeClient({
  command: bin,
  args: ["serve", "--project", fixture.project, "--guess=false"],
  readyTimeoutMs: 120_000,
});
try {
  const ready = await client.start();
  const status = {};
  let choices = 0;
  let whole = 0;
  const t0 = performance.now();
  for (let i = 0; i < words.length; i += 40) {
    const r = await client.request("stems", {
      words: words.slice(i, i + 40),
      limit: 5,
      timeoutMs: 10_000,
    });
    for (const x of r.results ?? []) {
      status[x.status] = (status[x.status] ?? 0) + 1;
      for (const c of x.choices ?? []) {
        choices++;
        if (c.stem.normalize("NFC") === x.word.normalize("NFC")) whole++;
      }
    }
  }
  const s = (performance.now() - t0) / 1000;
  console.log(
    `${ready.engine?.build ?? bin}: ${words.length} words, ${s.toFixed(1)} s, ${choices} choices, ${whole} whole-word (${choices ? ((100 * whole) / choices).toFixed(1) : 0}%), statuses ${JSON.stringify(status)}`,
  );
} finally {
  await client.dispose();
}
