// Polls a registry until every platform's vsix of one version can be downloaded, or fails naming the missing ones.
// Usage: node scripts/check-marketplace.mjs <version> [intervalSeconds=60] [timeoutMinutes=15] [marketplace|open-vsx]
// Platforms are the keys of pangloss.pin.json (one vsix each). On 2026-12-14 publish.yml logged "Published" for 9
// platforms but only the first was downloadable until a manual re-run; "Published" is not the proof.
// Open VSX is asked for each platform's metadata first, which names the download.
import { readFileSync } from "node:fs";

const [version, interval = "60", timeout = "15", target = "marketplace"] = process.argv.slice(2);
if (!version || !["marketplace", "open-vsx"].includes(target)) {
  console.error(
    "usage: node scripts/check-marketplace.mjs <version> [intervalSeconds] [timeoutMinutes] [marketplace|open-vsx]",
  );
  process.exit(2);
}
const openVsx = target === "open-vsx";
const name = openVsx ? "Open VSX" : "the Marketplace";
const platforms = Object.keys(JSON.parse(readFileSync("pangloss.pin.json", "utf8")).assets);

// HEAD can be refused by the gallery; a GET that is cancelled after the status keeps this cheap.
async function downloads(url) {
  const ctl = new AbortController();
  try {
    const r = await fetch(url, {
      signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(30_000)]),
    });
    return r.status === 200;
  } catch {
    return false;
  } finally {
    ctl.abort();
  }
}

async function available(p) {
  if (!openVsx) {
    const base = process.env.MARKETPLACE_BASE ?? "https://marketplace.visualstudio.com";
    return downloads(
      `${base}/_apis/public/gallery/publishers/johnml1135/vsextensions/vern/${version}/vspackage?targetPlatform=${p}`,
    );
  }
  try {
    const base = process.env.OPEN_VSX_BASE ?? "https://open-vsx.org";
    const found = await fetch(`${base}/api/johnml1135/vern/${p}/${version}`, {
      signal: AbortSignal.timeout(30_000),
    });
    if (found.status !== 200) return false;
    const meta = await found.json();
    return (
      meta.version === version &&
      meta.targetPlatform === p &&
      !!meta.files?.download &&
      (await downloads(meta.files.download))
    );
  } catch {
    return false;
  }
}

const deadline = Date.now() + Number(timeout) * 60_000;
let missing = platforms;
for (;;) {
  const results = await Promise.all(missing.map(async (p) => [p, await available(p)]));
  missing = results.filter(([, ok]) => !ok).map(([p]) => p);
  if (missing.length === 0) {
    console.log(
      `all ${platforms.length} platforms of vern ${version} are downloadable from ${name}`,
    );
    process.exit(0);
  }
  console.log(`still not downloadable from ${name}: ${missing.join(", ")}`);
  if (Date.now() + Number(interval) * 1000 > deadline) break;
  await new Promise((r) => setTimeout(r, Number(interval) * 1000));
}
console.error(
  `::error::vern ${version} is not downloadable from ${name} for: ${missing.join(", ")}. ` +
    `Run publish again (Actions > publish > Run workflow, tag v${version}, dry_run=false, target=${target}); ` +
    `--skip-duplicate publishes only what is missing.`,
);
process.exit(1);
