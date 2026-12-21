// Unpacks the pinned FieldWorks Markdown vsix (fwmd.pin.json, sha256 checked) for the integration suite, which loads
// it beside vern (#548). Test use only: vern ships and depends on none of it.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

// A short GitHub release outage must not fail the integration job, which every PR runs.
async function download(url, attempts = 3) {
  for (let n = 1; ; n++) {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`${url} answered HTTP ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    } catch (e) {
      if (n === attempts) throw e;
      console.warn(`download attempt ${n} of ${attempts} failed: ${e.message}`);
      await new Promise((r) => setTimeout(r, n * 2000));
    }
  }
}

/** Downloads into the new folder `dir` and returns the unpacked extension's folder. */
export async function fetchFwmd(dir) {
  const pin = JSON.parse(readFileSync(resolve(import.meta.dirname, "../fwmd.pin.json"), "utf8"));
  const url = `https://github.com/${pin.repo}/releases/download/${pin.tag}/${pin.asset}`;
  const bytes = await download(url);
  const got = createHash("sha256").update(bytes).digest("hex");
  if (got !== pin.sha256)
    throw new Error(`${pin.asset}: sha256 ${got}, the pin expects ${pin.sha256}`);
  mkdirSync(dir, { recursive: true });
  const vsix = join(dir, pin.asset);
  writeFileSync(vsix, bytes);
  const out = join(dir, "unpacked");
  const r = spawnSync("unzip", ["-q", "-o", vsix, "extension/*", "-d", out], { stdio: "inherit" });
  if (r.status !== 0) throw new Error(`unzip of ${pin.asset} failed`);
  return join(out, "extension");
}
