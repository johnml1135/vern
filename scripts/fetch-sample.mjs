// Prints the path of the pinned tam sample's project .fwdata, installing the sample first when it is not there
// (the zip is sha256-checked against vern-sample.pin.json and cached). For CI's live job and local runs.
// Usage: node scripts/fetch-sample.mjs [install dir]
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureTamSample } from "../packages/vscode/test/fixtures/tam-sample.ts";

const dir = process.argv[2] ?? mkdtempSync(join(tmpdir(), "vern-tam-"));
console.log((await ensureTamSample(dir)).project);
