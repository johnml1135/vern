// Re-records a cancel.wire.jsonl from the real binary: each exchange's `send` lines go out together, then as
// many replies as the old recording held are read in arrival order. Same copy rule and binary check as
// record-transcript.mjs; the scenarios (the `send` lines) are kept, only the replies and the header pin change.
// Usage: node scripts/record-wire.mjs <binary> <witness-dir> <wire.jsonl>   (rewrites the file in place)
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { prepareWitnessCopy } from "./witness-copy.mjs";

const [bin, witnessDir, wirePath] = process.argv.slice(2);
if (!wirePath) {
  console.error("usage: record-wire.mjs <binary> <witness-dir> <wire.jsonl>");
  process.exit(2);
}
const project = prepareWitnessCopy(witnessDir, mkdtempSync(join(tmpdir(), "vern-witness-")));
const pin = JSON.parse(readFileSync(new URL("../pangloss.pin.json", import.meta.url), "utf8"));
const [header, ...old] = readFileSync(wirePath, "utf8")
  .split("\n")
  .filter(Boolean)
  .map((l) => JSON.parse(l));

const child = spawn(bin, ["serve", "--project", project, "--guess=false"], {
  stdio: ["pipe", "pipe", "inherit"],
});
const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
const next = async () => {
  const { value, done } = await lines.next();
  if (done) throw new Error("pangloss serve closed its output");
  return JSON.parse(value);
};
const ready = await next();
if (ready.type !== "ready" || `v${ready.engine?.version}` !== pin.tag) {
  throw new Error(`binary ${ready.engine?.version} is not the pin ${pin.tag}`);
}
const out = [{ ...header, pin: pin.tag }];
for (const ex of old) {
  for (const m of ex.send) child.stdin.write(`${JSON.stringify(m)}\n`);
  const recv = [];
  for (let i = 0; i < ex.recv.length; i++) recv.push(await next());
  out.push({ scenario: ex.scenario, send: ex.send, recv });
}
child.kill();
writeFileSync(wirePath, `${out.map((l) => JSON.stringify(l)).join("\n")}\n`);
console.log(`${wirePath}: ${old.length} exchanges on ${ready.engine.build}`);
