// Times `stems` on the public tam sample for one PanGloss binary, for the PanGloss #1256 comparison (the whole word
// as a stem). One request of 40 unknown words (as the Root finder sends, limit 5) and 20 one-word requests (as the
// Quick Fix menu sends, limit 3). Reads both reply shapes: `choices[].class` (before v0.40.0) and `.classes`.
// A note in the PR, never a gate.
// Usage: node scripts/time-stems.mjs <pangloss binary> [workspace dir]
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ServeClient } from "../packages/engine/src/serve-client.ts";
import { prepareFixture } from "./integration-fixture.mjs";

const bin = process.argv[2];
if (!bin) {
  console.error("usage: node scripts/time-stems.mjs <pangloss binary> [workspace dir]");
  process.exit(2);
}
const dir = process.argv[3] ?? mkdtempSync(join(tmpdir(), "vern-stems-time-"));
const fixture = await prepareFixture(dir);
const list = readFileSync(join(dir, "wordlist/words-56k.txt"), "utf8").split("\n").filter(Boolean);
const distinct = [...new Set(list)];

const client = new ServeClient({
  command: bin,
  args: ["serve", "--project", fixture.project, "--guess=false"],
  readyTimeoutMs: 120_000,
});
try {
  const ready = await client.start();
  // The first 40 and 20 distinct words of the list that the grammar does not accept (the same on every binary).
  const unknown = [];
  for (let i = 0; i < distinct.length && unknown.length < 60; i += 200) {
    const chunk = distinct.slice(i, i + 200);
    const r = await client.request("check", { checks: chunk.map((word) => ({ word })) });
    for (const [j, v] of (r.results ?? []).entries())
      if (v.status === "misspelled" && unknown.length < 60) unknown.push(chunk[j]);
  }
  const batch = unknown.slice(0, 40);
  const singles = unknown.slice(40, 60);
  const whole = (w, c) => c.stem.normalize("NFC") === w.normalize("NFC");
  const tally = (results) => {
    let words = 0;
    let withWhole = 0;
    let choices = 0;
    let wholeChoices = 0;
    for (const r of results) {
      words++;
      let any = false;
      for (const c of r.choices ?? []) {
        choices++;
        if (whole(r.word, c)) {
          wholeChoices++;
          any = true;
        }
      }
      if (any) withWhole++;
    }
    return `${withWhole}/${words} words offer the whole word as a stem; ${wholeChoices}/${choices} choices are the whole word`;
  };
  const t0 = performance.now();
  const b = await client.request("stems", { words: batch, limit: 5, timeoutMs: 10_000 });
  const batchMs = performance.now() - t0;
  const t1 = performance.now();
  const results = [];
  for (const w of singles) {
    const r = await client.request("stems", { words: [w], limit: 3, timeoutMs: 10_000 });
    results.push(...(r.results ?? []));
  }
  const singlesMs = performance.now() - t1;
  console.log(
    `stems timing on the tam sample (${ready.engine?.build ?? bin}), words from the generated word list`,
  );
  console.log(
    `  40 words, one request: ${(batchMs / 1000).toFixed(1)} s, complete=${b.complete}; ${tally(b.results ?? [])}`,
  );
  console.log(
    `  20 words, one request each: ${(singlesMs / 1000).toFixed(1)} s; ${tally(results)}`,
  );
} finally {
  await client.dispose();
}
