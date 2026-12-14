// Times the Root finder's whole `stems` pass on the public tam sample for one PanGloss binary (the PanGloss #1256
// comparison): every distinct word of the integration fixture's word list, in chunks of 40, `limit` 5, `timeoutMs`
// 10000 (what `roots/propose.ts` sends), `serve --guess=false`. Reads both reply shapes: `choices[].class` (before
// v0.40.0) and `.classes`. A note in the PR, never a gate.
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
const words = [
  ...new Set(
    readFileSync(join(fixture.workspace, fixture.wordList.file), "utf8")
      .split("\n")
      .map((w) => w.trim())
      .filter(Boolean),
  ),
];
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
