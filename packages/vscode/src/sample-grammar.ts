import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import JSZip from "jszip";

// The sample grammar: one pinned release asset of johnml1135/motif-sample-grammars. Release scheme (fixed by
// the grammars rig): tag `<lang>-v<semver>`, assets `<tag>.zip` and `<tag>.zip.sha256`, and the zip has one
// top-level `<lang>/` folder (project/, guide/, SOURCES.yaml, README.md, LICENSE). The pin holds the PUBLISHED
// sha256, never a hash of a rebuilt zip. Vern ships none of this material: it is downloaded on request into
// extension storage or a folder the person picks, and never into a FieldWorks projects folder.

export type SamplePin =
  | { schema: 1; repo: string; lang: string; status: "unpinned"; reason: string }
  | {
      schema: 1;
      repo: string;
      lang: string;
      status: "pinned";
      tag: string;
      asset: string;
      sha256: string;
      size: number;
    };
export type PinnedSample = Extract<SamplePin, { status: "pinned" }>;

const LANG = /^[a-z]{2,3}(-[A-Za-z0-9]+)*$/;
const SEMVER = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;

export function parseSamplePin(json: string): SamplePin {
  const p = JSON.parse(json) as Record<string, unknown>;
  const bad = (why: string): never => {
    throw new Error(`vern-sample.pin.json: ${why}`);
  };
  if (p.schema !== 1) bad("unsupported schema");
  if (typeof p.repo !== "string" || !/^[\w.-]+\/[\w.-]+$/.test(p.repo))
    bad("repo must be owner/name");
  if (typeof p.lang !== "string" || !LANG.test(p.lang)) bad("lang is not a language code");
  const base = { schema: 1 as const, repo: p.repo as string, lang: p.lang as string };
  if (p.status === "unpinned") {
    if (typeof p.reason !== "string" || !p.reason) bad("an unpinned pin needs a reason");
    return { ...base, status: "unpinned", reason: p.reason as string };
  }
  if (p.status !== "pinned") return bad('status must be "pinned" or "unpinned"');
  const tag = p.tag;
  if (
    typeof tag !== "string" ||
    !tag.startsWith(`${base.lang}-v`) ||
    !SEMVER.test(tag.slice(base.lang.length + 2))
  )
    bad("tag must be <lang>-v<semver>");
  if (p.asset !== `${tag}.zip`) bad("asset must be <tag>.zip");
  if (typeof p.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(p.sha256))
    bad("sha256 must be 64 lowercase hex digits");
  if (typeof p.size !== "number" || !Number.isInteger(p.size) || p.size <= 0)
    bad("size must be a positive integer");
  return {
    ...base,
    status: "pinned",
    tag: tag as string,
    asset: p.asset as string,
    sha256: p.sha256 as string,
    size: p.size as number,
  };
}

export function sampleUrl(pin: PinnedSample): string {
  return `https://github.com/${pin.repo}/releases/download/${pin.tag}/${pin.asset}`;
}

const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();

/** True for FieldWorks' own projects folder (either platform's spelling) or any folder in `extra`, and below them. */
export function isFieldWorksFolder(path: string, extra: readonly string[]): boolean {
  const n = norm(path);
  if (/(^|\/)programdata\/sil\/fieldworks\/projects(\/|$)/.test(n)) return true;
  return extra
    .filter((f) => f.trim() !== "")
    .some((f) => {
      const e = norm(resolve(f));
      const here = norm(resolve(path));
      return here === e || here.startsWith(`${e}/`);
    });
}

export type SampleResult =
  | {
      kind: "installed";
      /** The `<lang>/` folder. */
      dir: string;
      licencePath: string;
      sourcesPath: string;
      licence: string;
      sources: string;
    }
  | { kind: "unpinned"; message: string }
  | {
      kind: "refused";
      reason:
        | "inside-fieldworks"
        | "download"
        | "hash-mismatch"
        | "bad-zip"
        | "unsafe-entry"
        | "wrong-top-level"
        | "missing-provenance"
        | "write";
      message: string;
    };

export interface InstallInput {
  pin: SamplePin;
  /** Extension global storage or a folder the person chose. The sample lands in `<destDir>/<tag>/<lang>/`. */
  destDir: string;
  /** The network seam; defaults to the global `fetch`. */
  fetch?: typeof fetch;
  /** `vern.projectsFolder` and any other FieldWorks folder to keep out of. */
  fieldWorksFolders?: readonly string[];
  signal?: AbortSignal;
  onProgress?: (receivedBytes: number, totalBytes: number) => void;
}

const MAX_UNCOMPRESSED = 256 * 1024 * 1024;
const MAX_ENTRIES = 20_000;
const TIMEOUT_MS = 120_000;

const refuse = (
  reason: Extract<SampleResult, { kind: "refused" }>["reason"],
  message: string,
): SampleResult => ({
  kind: "refused",
  reason,
  message,
});
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

export async function installSample(input: InstallInput): Promise<SampleResult> {
  const { pin } = input;
  if (pin.status !== "pinned") return { kind: "unpinned", message: pin.reason };
  if (isFieldWorksFolder(input.destDir, input.fieldWorksFolders ?? [])) {
    return refuse(
      "inside-fieldworks",
      `${input.destDir} is a FieldWorks projects folder. Vern never writes there; choose another folder.`,
    );
  }
  const url = sampleUrl(pin);
  const got = await download(input, pin, url);
  if (!(got instanceof Uint8Array)) return got;
  const actual = createHash("sha256").update(got).digest("hex");
  if (actual !== pin.sha256) {
    return refuse(
      "hash-mismatch",
      `${pin.asset} from ${url} has sha256 ${actual}, but the pin expects ${pin.sha256}; not installed.`,
    );
  }
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(got);
  } catch (e) {
    return refuse("bad-zip", `${pin.asset} is not a readable zip: ${msg(e)}`);
  }
  const checked = checkEntries(zip, pin.lang);
  if (checked.kind === "refused") return checked;
  const final = join(input.destDir, pin.tag);
  const partial = `${final}.${process.pid}-${Date.now()}.partial`;
  try {
    let total = 0;
    for (const entry of checked.files) {
      const data = await entry.async("nodebuffer");
      total += data.length;
      if (total > MAX_UNCOMPRESSED)
        return refuse("bad-zip", `${pin.asset} unpacks to more than ${MAX_UNCOMPRESSED} bytes`);
      const target = resolve(partial, entry.name);
      // Defence in depth after checkEntries: the write must stay inside the `<lang>/` folder.
      if (!target.startsWith(resolve(partial, pin.lang) + sep)) {
        return refuse(
          "unsafe-entry",
          `${pin.asset} has an entry outside ${pin.lang}/: ${entry.name}`,
        );
      }
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, data);
    }
    const dir = join(final, pin.lang);
    await rm(final, { recursive: true, force: true });
    await rename(partial, final);
    const licencePath = join(dir, "LICENSE");
    const sourcesPath = join(dir, "SOURCES.yaml");
    return {
      kind: "installed",
      dir,
      licencePath,
      sourcesPath,
      licence: await readFile(licencePath, "utf8"),
      sources: await readFile(sourcesPath, "utf8"),
    };
  } catch (e) {
    return refuse("write", `could not install ${final}: ${msg(e)}`);
  } finally {
    await rm(partial, { recursive: true, force: true }).catch(() => {});
  }
}

async function download(
  input: InstallInput,
  pin: PinnedSample,
  url: string,
): Promise<Uint8Array | SampleResult> {
  const doFetch = input.fetch ?? fetch;
  const signal = input.signal
    ? AbortSignal.any([input.signal, AbortSignal.timeout(TIMEOUT_MS)])
    : AbortSignal.timeout(TIMEOUT_MS);
  try {
    const res = await doFetch(url, { signal });
    if (!res.ok || !res.body) return refuse("download", `${url} answered HTTP ${res.status}`);
    const total = Number(res.headers.get("content-length")) || pin.size;
    const chunks: Uint8Array[] = [];
    let received = 0;
    for await (const c of res.body as unknown as AsyncIterable<Uint8Array>) {
      received += c.length;
      // The pin knows the size; a longer body is wrong, so stop before holding more.
      if (received > pin.size)
        return refuse("download", `more than the pinned ${pin.size} bytes arrived from ${url}`);
      input.onProgress?.(received, total);
      chunks.push(c);
    }
    return Buffer.concat(chunks);
  } catch (e) {
    return refuse("download", `could not download ${url}: ${msg(e)}`);
  }
}

type Checked =
  | { kind: "ok"; files: JSZip.JSZipObject[] }
  | Extract<SampleResult, { kind: "refused" }>;

/** Every entry must stay inside `<lang>/`, the only top level; LICENSE and SOURCES.yaml must be there. */
function checkEntries(zip: JSZip, lang: string): Checked {
  const entries = Object.values(zip.files);
  if (entries.length > MAX_ENTRIES)
    return refuse("bad-zip", `the zip has more than ${MAX_ENTRIES} entries`) as Checked & {
      kind: "refused";
    };
  const tops = new Set<string>();
  for (const e of entries) {
    const name = e.name;
    const parts = name.split("/");
    const unsafe =
      name.includes("\\") ||
      name.includes("\0") ||
      name.startsWith("/") ||
      /^[A-Za-z]:/.test(name) ||
      parts.some((p, i) => p === ".." || p === "." || (p === "" && i < parts.length - 1)) ||
      (((e.unixPermissions as number | null) ?? 0) & 0o170000) === 0o120000;
    if (unsafe)
      return refuse(
        "unsafe-entry",
        `the zip has an unsafe entry name: ${JSON.stringify(name)}`,
      ) as Checked & { kind: "refused" };
    tops.add(parts[0] ?? "");
  }
  const topsList = [...tops];
  const isFolderOnly = (t: string) => entries.some((e) => e.name.startsWith(`${t}/`));
  if (topsList.length !== 1 || topsList[0] !== lang || !isFolderOnly(lang)) {
    return refuse(
      "wrong-top-level",
      `the zip's top level is ${topsList.map((t) => `${t}/`).join(", ") || "empty"}, not exactly ${lang}/; not installed.`,
    ) as Checked & { kind: "refused" };
  }
  const files = entries.filter((e) => !e.dir);
  for (const need of ["LICENSE", "SOURCES.yaml"]) {
    if (!files.some((f) => f.name === `${lang}/${need}`)) {
      return refuse(
        "missing-provenance",
        `the zip has no ${lang}/${need}; not installed.`,
      ) as Checked & { kind: "refused" };
    }
  }
  return { kind: "ok", files };
}
