#!/usr/bin/env node
// A PanGloss that is the real one in every way but one: it refuses every `suggest` with bad_request, as the
// pinned binary would for a cost table it did not accept (#301). Used to show the "PanGloss refused the suggest
// request" warning in a real VS Code window (docs/walkthroughs/suggest-refused.md). `--describe` and `serve` are
// passed through to the binary named by VERN_REAL_PANGLOSS; stdin is read by line, a `suggest` is answered here.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

const real = process.env.VERN_REAL_PANGLOSS;
if (!real) {
  console.error("VERN_REAL_PANGLOSS is not set");
  process.exit(2);
}
const child = spawn(real, process.argv.slice(2), { stdio: ["pipe", "inherit", "inherit"] });
child.on("exit", (code) => process.exit(code ?? 1));
const lines = createInterface({ input: process.stdin });
lines.on("line", (line) => {
  let op;
  let id;
  try {
    ({ op, id } = JSON.parse(line));
  } catch {
    // not JSON: the real serve answers it
  }
  if (op === "suggest") {
    process.stdout.write(
      `${JSON.stringify({ id, type: "error", code: "bad_request", message: '"costTable": missing field `schemaVersion`' })}\n`,
    );
    return;
  }
  child.stdin.write(`${line}\n`);
});
lines.on("close", () => child.stdin.end());
