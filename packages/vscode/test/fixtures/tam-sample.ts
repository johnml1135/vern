import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { installSample, type PinnedSample, parseSamplePin } from "../../src/sample-grammar.ts";

// The public tam sample grammar for tests (pinned in vern-sample.pin.json): the one helper the integration suite
// (#218) and the search tests share. The zip is downloaded once, sha256 and size checked against the pin, cached,
// and installed with the extension's own installer (`installSample`: zip checks, the `<lang>/` rule), so a test
// reads the same files a person gets from "Vern: Download Sample Grammar". Runs under Node (scripts) and in the
// extension host (bundled by esbuild); it never writes inside a FieldWorks projects folder or the cache copy.

const repoRoot = resolve(import.meta.dirname ?? __dirname, "../../../..");

export interface TamSample {
  pin: PinnedSample;
  /** The installed `<lang>/` folder. */
  dir: string;
  /** `<dir>/project/<lang>.fwdata`: read only, tests open a copy through the extension. */
  project: string;
  /** `<dir>/guide/guide-<lang>.fwmd`. */
  guide: string;
  /** Where the zip came from on this call. */
  zipFrom: "cache" | "download";
}

export interface TamSampleOptions {
  /** Zip cache; default `$VERN_SAMPLE_CACHE`, else `~/.cache/vern-sample` (CI caches this folder). */
  cacheDir?: string;
  /** The network seam. */
  fetch?: typeof fetch;
}

export const defaultSampleCache = (): string =>
  process.env.VERN_SAMPLE_CACHE ?? join(homedir(), ".cache", "vern-sample");

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** The pin file of the repo this helper lives in. */
export function readPin(): PinnedSample {
  const pin = parseSamplePin(readFileSync(join(repoRoot, "vern-sample.pin.json"), "utf8"));
  if (pin.status !== "pinned") throw new Error(`the sample is not pinned: ${pin.reason}`);
  return pin;
}

/** The pinned zip's bytes: the cached file when its sha256 is right, else downloaded, checked and cached. */
export async function sampleZip(
  pin: PinnedSample,
  options: TamSampleOptions = {},
): Promise<{ bytes: Uint8Array; from: "cache" | "download" }> {
  const cacheDir = options.cacheDir ?? defaultSampleCache();
  const cached = join(cacheDir, pin.asset);
  if (existsSync(cached)) {
    const bytes = readFileSync(cached);
    if (sha256(bytes) === pin.sha256) return { bytes, from: "cache" };
    rmSync(cached);
  }
  const url = `https://github.com/${pin.repo}/releases/download/${pin.tag}/${pin.asset}`;
  const res = await (options.fetch ?? fetch)(url);
  if (!res.ok) throw new Error(`${url} answered HTTP ${res.status}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  const got = sha256(bytes);
  if (got !== pin.sha256) {
    throw new Error(`${pin.asset}: sha256 ${got}, the pin expects ${pin.sha256}`);
  }
  if (pin.size !== undefined && bytes.length !== pin.size) {
    throw new Error(`${pin.asset}: ${bytes.length} bytes, the pin expects ${pin.size}`);
  }
  mkdirSync(cacheDir, { recursive: true });
  writeFileSync(cached, bytes);
  return { bytes, from: "download" };
}

/** Installs the pinned sample under `<destDir>/<tag>/<lang>/` (replacing a previous install) and says where its files are. */
export async function ensureTamSample(
  destDir: string,
  options: TamSampleOptions = {},
): Promise<TamSample> {
  const pin = readPin();
  const { bytes, from } = await sampleZip(pin, options);
  const installed = await installSample({
    pin,
    destDir,
    fetch: async () => new Response(bytes as BodyInit),
  });
  if (installed.kind !== "installed") {
    throw new Error(`sample not installed: ${installed.message}`);
  }
  return {
    pin,
    dir: installed.dir,
    project: join(installed.dir, "project", `${pin.lang}.fwdata`),
    guide: join(installed.dir, "guide", `guide-${pin.lang}.fwmd`),
    zipFrom: from,
  };
}
