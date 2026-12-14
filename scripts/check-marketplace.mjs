// Polls the Marketplace until every platform's vsix of one version can be downloaded, or fails naming the missing ones.
// Usage: node scripts/check-marketplace.mjs <version> [intervalSeconds=60] [timeoutMinutes=15]
// Platforms are the keys of pangloss.pin.json (one vsix each). On 2026-12-14 publish.yml logged "Published" for 9
// platforms but only the first was downloadable until a manual re-run; "Published" is not the proof.
import { readFileSync } from "node:fs";

const [version, interval = "60", timeout = "15"] = process.argv.slice(2);
if (!version) {
  console.error(
    "usage: node scripts/check-marketplace.mjs <version> [intervalSeconds] [timeoutMinutes]",
  );
  process.exit(2);
}
const base = process.env.MARKETPLACE_BASE ?? "https://marketplace.visualstudio.com";
const platforms = Object.keys(JSON.parse(readFileSync("pangloss.pin.json", "utf8")).assets);
const urlOf = (p) =>
  `${base}/_apis/public/gallery/publishers/johnml1135/vsextensions/vern/${version}/vspackage?targetPlatform=${p}`;

// HEAD can be refused by the gallery; a GET that is cancelled after the status keeps this cheap.
async function available(p) {
  const ctl = new AbortController();
  try {
    const r = await fetch(urlOf(p), { signal: ctl.signal });
    return r.status === 200;
  } catch {
    return false;
  } finally {
    ctl.abort();
  }
}

const deadline = Date.now() + Number(timeout) * 60_000;
let missing = platforms;
for (;;) {
  const results = await Promise.all(missing.map(async (p) => [p, await available(p)]));
  missing = results.filter(([, ok]) => !ok).map(([p]) => p);
  if (missing.length === 0) {
    console.log(`all ${platforms.length} platforms of vern ${version} are downloadable`);
    process.exit(0);
  }
  console.log(`still not downloadable: ${missing.join(", ")}`);
  if (Date.now() + Number(interval) * 1000 > deadline) break;
  await new Promise((r) => setTimeout(r, Number(interval) * 1000));
}
console.error(
  `::error::vern ${version} is not downloadable from the Marketplace for: ${missing.join(", ")}. ` +
    `Run publish again (Actions > publish > Run workflow, tag v${version}, dry_run=false); --skip-duplicate publishes only what is missing.`,
);
process.exit(1);
