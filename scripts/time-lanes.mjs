// Times a quick fix (`suggest` on a misspelled Tamil word) while a workspace scan keeps `check` batches queued (#437).
// "before" sends the scan in the interactive lane (the one FIFO of v0.x) in batches of 100; "after" sends it in the
// background lane in batches of 25 (BACKGROUND_BATCH). Rounds are interleaved (before, after, before, after, ...).
// A note in a PR, never a gate.
//
// Usage: PANGLOSS_BIN=<pangloss> VERN_TEST_TAM=<tam.fwdata of the pinned sample> [ROUNDS=3] [CHAINS=4] [WORDS=6000] \
//        node scripts/time-lanes.mjs
import { copyFileSync, cpSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_BATCH, DEFAULT_BATCH, ServeEngine } from "../packages/engine/src/index.ts";
import { ProjectIndex } from "../packages/fieldworks/src/index.ts";

const bin = process.env.PANGLOSS_BIN;
const tam = process.env.VERN_TEST_TAM;
if (!bin || !tam) {
  console.error("set PANGLOSS_BIN and VERN_TEST_TAM");
  process.exit(2);
}
const ROUNDS = Number(process.env.ROUNDS ?? 3);
const CHAINS = Number(process.env.CHAINS ?? 4);
const WORDS = Number(process.env.WORDS ?? 6000);

const dir = mkdtempSync(join(tmpdir(), "vern-lanes-"));
const copy = join(dir, "tam.fwdata");
copyFileSync(tam, copy);
try {
  cpSync(join(tam, "..", "WritingSystemStore"), join(dir, "WritingSystemStore"), {
    recursive: true,
  });
} catch {}
const index = await ProjectIndex.build(copy, {});
const stems = [
  ...new Set(
    index
      .entryIds()
      .flatMap((id) =>
        Object.values(index.entry(id)?.lexemeForm ?? {}).filter((f) => /^[஀-௿]+$/.test(f)),
      ),
  ),
];
const endings = ["கிறான்", "ான்", "வான்", "ில்", "ை", "ின்", "ுக்கு", "ால்", "ிடம்", "ைப்", "ள்", "ும்"];
const words = stems
  .flatMap((s) => endings.flatMap((e) => [s + e, s + e + "ும்", `${s}${e}ஐ`]))
  .slice(0, WORDS);
console.log(`scan words ${words.length}, stems ${stems.length}`);
// A misspelled word for the quick fix: a real form with its last letter changed.
const typo = (w) => `${w.slice(0, -1)}ஃ`;
const fixes = words.filter((_, i) => i % 97 === 0).map(typo);

const ms = (t) => Math.round(Number(process.hrtime.bigint() - t) / 1e6);
const engine = new ServeEngine({ command: bin, readyTimeoutMs: 180_000, guess: false });
const loaded = await engine.loadProject(copy);
if (!loaded.ok) throw new Error(loaded.error.message);
await engine.suggest(fixes[0]); // warm: the first suggest builds the screen
await engine.suggest(fixes[0]);

async function round(lane, batch) {
  const stop = { now: false };
  const chunks = [];
  for (let i = 0; i < words.length; i += batch) chunks.push(words.slice(i, i + batch));
  let next = 0;
  const scan = Promise.all(
    Array.from({ length: CHAINS }, async () => {
      while (!stop.now && next < chunks.length) await engine.check(chunks[next++], { lane });
    }),
  );
  const times = [];
  const t0 = process.hrtime.bigint();
  for (let k = 0; k < 10 && next < chunks.length; k++) {
    await new Promise((r) => setTimeout(r, 400));
    const t = process.hrtime.bigint();
    const r = await engine.suggest(fixes[k % fixes.length], { lane: "interactive" });
    if (!r.ok) throw new Error(r.error.message);
    times.push(ms(t));
  }
  stop.now = true;
  await scan;
  return { times, scanMs: ms(t0), batches: next };
}

const idle = [];
for (let k = 0; k < 6; k++) {
  const t = process.hrtime.bigint();
  await engine.suggest(fixes[k % fixes.length]);
  idle.push(ms(t));
}
console.log(`idle suggest ms: ${idle.join(" ")}`);
for (let r = 1; r <= ROUNDS; r++) {
  for (const [name, lane, batch] of [
    ["before", "interactive", DEFAULT_BATCH],
    ["after", "background", BACKGROUND_BATCH],
  ]) {
    const { times } = await round(lane, batch);
    const sorted = [...times].sort((a, b) => a - b);
    console.log(
      `round ${r} ${name}: suggest ms ${times.join(" ")}  median ${sorted[sorted.length >> 1]}  max ${sorted.at(-1)}`,
    );
  }
}
await engine.dispose();
