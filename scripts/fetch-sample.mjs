// Prints the path of the pinned tam sample's project .fwdata, downloading it first when it is not cached
// (sha256-checked against vern-sample.pin.json). For CI's live job and local runs.
// Usage: node scripts/fetch-sample.mjs [cache dir]
import { ensureTamSample } from "../packages/vscode/test/fixtures/tam-sample.ts";

console.log(await ensureTamSample(process.argv[2]));
