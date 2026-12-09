// Prints how long one `screen` batch takes on the MIT witness, cold (first request, builds the query) and
// warm (same request again), for #107. A note in the job log, never a gate.
// Usage: PANGLOSS_BIN=<binary> VERN_TEST_FWDATA=<witness copy, see witness-copy.mjs> node scripts/time-screen.mjs
import { readFileSync } from "node:fs";
import { ServeClient } from "../packages/engine/src/serve-client.ts";

const bin = process.env.PANGLOSS_BIN;
const project = process.env.VERN_TEST_FWDATA;
if (!bin || !project) {
  console.error("set PANGLOSS_BIN and VERN_TEST_FWDATA");
  process.exit(2);
}
// The root the recorded witness transcript screens (the same root live.test.ts uses), read from that
// transcript so there is one source for it.
const recorded = readFileSync(
  new URL("../packages/engine/test/fixtures/witness.transcript.jsonl", import.meta.url),
  "utf8",
)
  .split("\n")
  .filter(Boolean)
  .map((l) => JSON.parse(l))
  .find((l) => l.request?.op === "screen" && l.response?.queries?.q?.status === "followed");
const rootId = recorded.request.queries[0].objects[0].id;

const syllables = ["ta", "ga", "da", "ba"];
const words = [];
for (const a of syllables)
  for (const b of syllables)
    for (const c of syllables) for (const d of syllables) words.push(a + b + c + d);

const client = new ServeClient({
  command: bin,
  args: ["serve", "--project", project, "--guess=false"],
  readyTimeoutMs: 60_000,
});
try {
  const ready = await client.start();
  const screen = async () => {
    const t0 = performance.now();
    const reply = await client.request("screen", {
      words,
      queries: [{ name: "q", objects: [{ kind: "root", id: rootId }] }],
    });
    return `${(performance.now() - t0).toFixed(1)} ms ${JSON.stringify(reply.queries?.q?.counts)}`;
  };
  const cold = await screen();
  const warm = await screen();
  console.log(`screen timing, ${words.length} words on the MIT witness (${ready.engine?.build}):`);
  console.log(`  cold: ${cold}`);
  console.log(`  warm: ${warm}`);
} finally {
  await client.dispose();
}
