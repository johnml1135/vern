// Quality and timing of one PanGloss binary on the REAL Tamil prose fixture (#338): packages/vscode/test/fixtures/tam-prose/
// (about 4,900 words of Bible narrative and Wikipedia articles, CC BY-SA 4.0, see its ATTRIBUTION.md) against the public tam
// sample grammar (vern-sample.pin.json). Prints the word count, distinct word types, how many types the grammar leaves
// unknown, the time of `check` over all types, and the time of `stems` (one batch of 40 unknown words) and of `suggest`
// (the first 20 unknown words). A note in a PR, never a gate. This is where real-text timing comes from; the generated
// integration fixture (scripts/integration-fixture.mjs) is a size stress test only.
// Usage: node scripts/time-prose.mjs <pangloss binary> [--words-file <path>]
//   --words-file: use the Tamil words of that file instead (for private text that must stay out of the repo).
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ServeEngine } from "../packages/engine/src/index.ts";
import { ensureTamSample } from "../packages/vscode/test/fixtures/tam-sample.ts";

const bin = process.argv[2];
if (!bin) {
  console.error("usage: node scripts/time-prose.mjs <pangloss binary> [--words-file <path>]");
  process.exit(2);
}
const wi = process.argv.indexOf("--words-file");
const dir = join(import.meta.dirname, "..", "packages", "vscode", "test", "fixtures", "tam-prose");
const files =
  wi > 0
    ? [process.argv[wi + 1]]
    : readdirSync(dir)
        .filter((f) => f.endsWith(".txt"))
        .map((f) => join(dir, f));
const tokens = files.flatMap(
  (f) =>
    readFileSync(f, "utf8")
      .normalize("NFC")
      .match(/[஀-௿]+/gu) ?? [],
);
const types = [...new Set(tokens)];
const ms = (t0) => `${(performance.now() - t0).toFixed(0)} ms`;

const sample = await ensureTamSample(mkdtempSync(join(tmpdir(), "vern-prose-")));
const engine = new ServeEngine({
  command: bin,
  readyTimeoutMs: 120_000,
  guess: false,
  stemsBatch: true,
});
try {
  const loaded = await engine.loadProject(sample.project);
  if (!loaded.ok) throw new Error(loaded.error.message);
  console.log(
    `input: ${files.length} files, ${tokens.length} Tamil words, ${types.length} distinct types`,
  );
  const unknown = [];
  const status = {};
  const t0 = performance.now();
  for (let i = 0; i < types.length; i += 500) {
    const chunk = types.slice(i, i + 500);
    const r = await engine.check(chunk);
    if (!r.ok) throw new Error(r.error.message);
    r.value.forEach((v, j) => {
      status[v.status] = (status[v.status] ?? 0) + 1;
      if (v.status !== "accepted") unknown.push(chunk[j]);
    });
  }
  console.log(`check of all types: ${ms(t0)}; statuses ${JSON.stringify(status)}`);
  const share = (100 * unknown.length) / types.length;
  console.log(`not accepted: ${unknown.length} of ${types.length} types (${share.toFixed(1)}%)`);
  const probe = unknown.slice(0, 40);
  const t1 = performance.now();
  const stems = await engine.stems(probe, { limit: 5, timeoutMs: 10_000 });
  if (stems.ok) {
    const counts = {};
    for (const r of stems.value.results) counts[r.status] = (counts[r.status] ?? 0) + 1;
    console.log(
      `stems, ${probe.length} unknown words in one request: ${ms(t1)}; statuses ${JSON.stringify(counts)}`,
    );
  } else console.log(`stems: ${stems.error.code}: ${stems.error.message}`);
  const times = [];
  const ends = {};
  for (const w of unknown.slice(0, 20)) {
    const t = performance.now();
    const r = await engine.suggest(w, { maxSuggestions: 5 });
    if (!r.ok) {
      console.log(`suggest: ${r.error.code}: ${r.error.message}`);
      break;
    }
    times.push(performance.now() - t);
    const end = `${r.value.status}, ${r.value.complete ? "complete" : `stopped: ${r.value.stopReason ?? "?"}`}`;
    ends[end] = (ends[end] ?? 0) + 1;
  }
  if (times.length) {
    times.sort((a, b) => a - b);
    const q = (p) => times[Math.min(times.length - 1, Math.floor(p * times.length))].toFixed(0);
    console.log(
      `suggest, ${times.length} unknown words one by one: median ${q(0.5)} ms, p90 ${q(0.9)} ms, max ${times[times.length - 1].toFixed(0)} ms`,
    );
    console.log(`suggest outcomes: ${JSON.stringify(ends)}`);
  }
} finally {
  await engine.dispose?.();
}
