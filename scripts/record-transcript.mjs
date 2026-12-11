// Records a FakePangloss transcript from the real binary: one request per line in <requests.jsonl>,
// answered by `pangloss serve --project <project> --guess=false`, one at a time.
// Usage: node scripts/record-transcript.mjs <binary> <witness-dir> <requests.jsonl> <out.jsonl> "<note>"
// <witness-dir> may instead be a HermitCrab XML grammar file (.xml), served as it is (a grammar from PanGloss's own tests).
// <witness-dir> is the fieldworks directory of an MIT conformance witness (never lane data); it is copied
// by scripts/witness-copy.mjs, the same rule the CI live job uses, so recordings and CI cannot drift.
// A request is recorded without its id; the reply is recorded without its id.
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { prepareSpellingCopy, prepareWitnessCopy } from "./witness-copy.mjs";

const [bin, witnessDir, requestsPath, outPath, note] = process.argv.slice(2);
if (!note) {
  console.error(
    "usage: record-transcript.mjs <binary> <witness-dir> <requests.jsonl> <out.jsonl> <note>",
  );
  process.exit(2);
}
// VERN_SPELLING=1 adds the SPELLING_MARKS wordforms to the copy (spelling.transcript.jsonl).
const copy = process.env.VERN_SPELLING === "1" ? prepareSpellingCopy : prepareWitnessCopy;
const project = witnessDir.endsWith(".xml")
  ? witnessDir
  : copy(witnessDir, mkdtempSync(join(tmpdir(), "vern-witness-")));
const pin = JSON.parse(readFileSync(new URL("../pangloss.pin.json", import.meta.url), "utf8"));
const requests = readFileSync(requestsPath, "utf8")
  .split("\n")
  .filter((l) => l.trim() !== "")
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
if (ready.type !== "ready") throw new Error(`startup was ${JSON.stringify(ready).slice(0, 300)}`);
if (!ready.engine.version || `v${ready.engine.version}` !== pin.tag) {
  throw new Error(`binary ${ready.engine.version} is not the pin ${pin.tag}`);
}
const out = [
  {
    type: "transcript",
    pin: pin.tag,
    schema: ready.schema,
    schemaVersion: ready.schemaVersion,
    note,
  },
  ready,
];
let n = 0;
for (const request of requests) {
  const id = String(++n);
  child.stdin.write(`${JSON.stringify({ id, ...request })}\n`);
  const { id: _id, ...response } = await next();
  out.push({ request, response });
}
child.stdin.end();
writeFileSync(outPath, `${out.map((l) => JSON.stringify(l)).join("\n")}\n`);
console.log(`${outPath}: ${requests.length} exchanges on ${ready.engine.build}`);
