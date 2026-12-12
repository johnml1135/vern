// The public tam sample grammar for integration tests and walkthrough pictures: the release pinned in
// vern-sample.pin.json, downloaded once, sha256-checked against the pin's PUBLISHED hash, unzipped into a cache and
// reused. The one place tests get it (CI's live job, `scripts/fetch-sample.mjs`, local runs); never a FieldWorks
// projects folder. Node only; no vscode import, so a vitest file may use it too.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

interface SamplePin {
  repo: string;
  lang: string;
  status: string;
  tag: string;
  asset: string;
  sha256: string;
}

const root = resolve(import.meta.dirname, "..", "..", "..", "..");

export function readSamplePin(): SamplePin {
  const pin = JSON.parse(readFileSync(join(root, "vern-sample.pin.json"), "utf8")) as SamplePin;
  if (pin.status !== "pinned") throw new Error(`vern-sample.pin.json is ${pin.status}, not pinned`);
  return pin;
}

/**
 * The path of the sample's project `.fwdata` (a file inside the cache: copy it before a test writes anything).
 * `cacheDir` defaults to `$VERN_SAMPLE_CACHE`, else `~/.cache/vern/sample`; the archive is fetched only when the
 * unzipped copy for the pinned tag is missing.
 */
export async function ensureTamSample(cacheDir?: string): Promise<string> {
  const pin = readSamplePin();
  const base =
    cacheDir ?? process.env.VERN_SAMPLE_CACHE ?? join(homedir(), ".cache", "vern", "sample");
  const dir = join(base, pin.tag);
  const fwdata = join(dir, pin.lang, "project", `${pin.lang}.fwdata`);
  if (existsSync(fwdata)) return fwdata;
  const url = `https://github.com/${pin.repo}/releases/download/${pin.tag}/${pin.asset}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} answered HTTP ${res.status}`);
  const body = Buffer.from(await res.arrayBuffer());
  const actual = createHash("sha256").update(body).digest("hex");
  if (actual !== pin.sha256)
    throw new Error(`${pin.asset}: sha256 ${actual}, the pin expects ${pin.sha256}`);
  const part = `${dir}.part`;
  rmSync(part, { recursive: true, force: true });
  mkdirSync(part, { recursive: true });
  const zip = join(part, pin.asset);
  writeFileSync(zip, body);
  execFileSync("unzip", ["-q", "-o", zip, "-d", part]);
  rmSync(zip);
  rmSync(dir, { recursive: true, force: true });
  renameSync(part, dir);
  if (!existsSync(fwdata))
    throw new Error(`${pin.asset} has no ${pin.lang}/project/${pin.lang}.fwdata`);
  return fwdata;
}
