import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, readdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, posix, resolve, sep } from "node:path";
import { KeyboardImportError, openZip, type ZipEntry, type ZipLimits } from "@vern/engine";

// The sample grammar: one pinned release asset of johnml1135/pangloss-public-grammars. Release scheme (fixed by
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
      /** Bytes of the published zip. Not in the rig's release scheme, so optional; checked when present. */
      size?: number;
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
  if (
    p.size !== undefined &&
    (typeof p.size !== "number" || !Number.isInteger(p.size) || p.size <= 0)
  )
    bad("size must be a positive integer when present");
  return {
    ...base,
    status: "pinned",
    tag: tag as string,
    asset: p.asset as string,
    sha256: p.sha256 as string,
    ...(p.size === undefined ? {} : { size: p.size as number }),
  };
}

export function sampleUrl(pin: PinnedSample): string {
  return `https://github.com/${pin.repo}/releases/download/${pin.tag}/${pin.asset}`;
}

/** Reads and checks the pin file shipped next to the extension; a missing or malformed file is a value, not a throw. */
export function readSamplePin(
  dir: string,
): { kind: "ok"; pin: SamplePin } | { kind: "error"; message: string } {
  const file = join(dir, "vern-sample.pin.json");
  try {
    return { kind: "ok", pin: parseSamplePin(readFileSync(file, "utf8")) };
  } catch (e) {
    return { kind: "error", message: `cannot use ${file}: ${msg(e)}` };
  }
}

const norm = (p: string, fold: boolean) => {
  const n = posix.normalize(p.replace(/\\/g, "/")).replace(/\/+$/, "");
  return fold ? n.toLowerCase() : n;
};

/** `path` with symlinks resolved on its nearest existing ancestor; the not-yet-existing tail is kept as is. */
async function realish(path: string): Promise<string> {
  let cur = resolve(path);
  const tail: string[] = [];
  for (;;) {
    try {
      return join(await realpath(cur), ...tail);
    } catch {
      const up = dirname(cur);
      if (up === cur) return resolve(path);
      tail.unshift(cur.slice(up.length).replace(/^[\\/]+/, ""));
      cur = up;
    }
  }
}

/**
 * True for FieldWorks' own projects folder (either platform's spelling) or any folder in `extra`, or below them.
 * The path is resolved (`..`, symlinks and junctions on its nearest existing ancestor) and both forms are checked.
 * Case-insensitive on Windows (`caseInsensitive`, default `process.platform === "win32"`); the default FieldWorks
 * folder is always matched case-insensitively since WSL reaches it through a Windows drive.
 */
export async function isFieldWorksFolder(
  path: string,
  extra: readonly string[],
  caseInsensitive = process.platform === "win32",
): Promise<boolean> {
  const forms = [path, await realish(path)].map((p) => norm(p, false));
  if (forms.some((n) => /(^|\/)programdata\/sil\/fieldworks\/projects(\/|$)/i.test(n))) return true;
  for (const f of extra.filter((x) => x.trim() !== "")) {
    const roots = [resolve(f), await realish(f)].map((r) => norm(r, caseInsensitive));
    for (const form of forms) {
      const here = caseInsensitive ? form.toLowerCase() : form;
      if (roots.some((e) => here === e || here.startsWith(`${e}/`))) return true;
    }
  }
  return false;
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

/**
 * What a sample may hold: a real FLEx project (.fwdata up to ~128 MiB, plus LDML files) and any text the sample ships.
 * Checked on declared sizes before anything is inflated.
 */
export const SAMPLE_ZIP_LIMITS: ZipLimits = {
  maxEntries: 5000,
  maxEntryBytes: 128 * 1024 * 1024,
  maxTotalBytes: 512 * 1024 * 1024,
  maxArchiveBytes: 256 * 1024 * 1024,
};

export interface InstallInput {
  pin: SamplePin;
  /** Extension global storage or a folder the person chose. The sample lands in `<destDir>/<tag>/<lang>/`. */
  destDir: string;
  /** The network seam; defaults to the global `fetch`. */
  fetch?: typeof fetch;
  /** `vern.projectsFolder` and any other FieldWorks folder to keep out of. */
  fieldWorksFolders?: readonly string[];
  /** Testing seam; defaults to `SAMPLE_ZIP_LIMITS`. */
  limits?: ZipLimits;
  signal?: AbortSignal;
  onProgress?: (receivedBytes: number, totalBytes: number) => void;
}

const TIMEOUT_MS = 120_000;

const refuse = (
  reason: Extract<SampleResult, { kind: "refused" }>["reason"],
  message: string,
): Extract<SampleResult, { kind: "refused" }> => ({ kind: "refused", reason, message });
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

export async function installSample(input: InstallInput): Promise<SampleResult> {
  const { pin } = input;
  const limits = input.limits ?? SAMPLE_ZIP_LIMITS;
  if (pin.status !== "pinned") return { kind: "unpinned", message: pin.reason };
  if (await isFieldWorksFolder(input.destDir, input.fieldWorksFolders ?? [])) {
    return refuse(
      "inside-fieldworks",
      `${input.destDir} is a FieldWorks projects folder. Vern never writes there; choose another folder.`,
    );
  }
  const url = sampleUrl(pin);
  const got = await download(input, pin, url, limits);
  if (!(got instanceof Uint8Array)) return got;
  const actual = createHash("sha256").update(got).digest("hex");
  if (actual !== pin.sha256) {
    return refuse(
      "hash-mismatch",
      `${pin.asset} from ${url} has sha256 ${actual}, but the pin expects ${pin.sha256}; not installed.`,
    );
  }
  let entries: ZipEntry[];
  try {
    // Entry count and declared sizes, duplicate and case-colliding names are refused here, before inflating.
    entries = openZip(Buffer.from(got), limits);
  } catch (e) {
    const unsafe = /unsafe entry name/.test(msg(e));
    return refuse(unsafe ? "unsafe-entry" : "bad-zip", `${pin.asset} was refused: ${msg(e)}`);
  }
  const checked = checkEntries(entries, pin.lang);
  if (checked.kind === "refused") return checked;
  const final = join(input.destDir, pin.tag);
  const partial = `${final}.${process.pid}-${Date.now()}.partial`;
  try {
    for (const entry of checked.files) {
      const data = entry.read();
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
    // An entry that inflates to more than it declares (a bomb) is the archive's fault, not the disk's.
    if (e instanceof KeyboardImportError)
      return refuse("bad-zip", `${pin.asset} was refused: ${msg(e)}`);
    return refuse("write", `could not install ${final}: ${msg(e)}`);
  } finally {
    await rm(partial, { recursive: true, force: true }).catch(() => {});
  }
}

async function download(
  input: InstallInput,
  pin: PinnedSample,
  url: string,
  limits: ZipLimits,
): Promise<Uint8Array | SampleResult> {
  const doFetch = input.fetch ?? fetch;
  const signal = input.signal
    ? AbortSignal.any([input.signal, AbortSignal.timeout(TIMEOUT_MS)])
    : AbortSignal.timeout(TIMEOUT_MS);
  // The pinned size when there is one, else the archive limit: either way the body is bounded.
  const cap = Math.min(pin.size ?? limits.maxArchiveBytes, limits.maxArchiveBytes);
  try {
    const res = await doFetch(url, { signal });
    if (res.status === 404) {
      // GitHub answers 404, not 401/403, for a private repository, so this is also what a person sees while the
      // sample repository is private. Say so instead of leaving them with a bare status.
      return refuse(
        "download",
        `${url} answered HTTP 404: the sample grammar release ${pin.tag} was not found. It may not be published yet, or its repository (${pin.repo}) may not be public yet. Nothing was installed.`,
      );
    }
    if (!res.ok || !res.body) return refuse("download", `${url} answered HTTP ${res.status}`);
    const total = Number(res.headers.get("content-length")) || cap;
    const chunks: Uint8Array[] = [];
    let received = 0;
    for await (const c of res.body as unknown as AsyncIterable<Uint8Array>) {
      received += c.length;
      if (received > cap) {
        return refuse("download", `more than the allowed ${cap} bytes arrived from ${url}`);
      }
      input.onProgress?.(received, total);
      chunks.push(c);
    }
    return Buffer.concat(chunks);
  } catch (e) {
    return refuse("download", `could not download ${url}: ${msg(e)}`);
  }
}

type Checked = { kind: "ok"; files: ZipEntry[] } | Extract<SampleResult, { kind: "refused" }>;

/** Every entry must stay inside `<lang>/`, the only top level; LICENSE and SOURCES.yaml must be there. */
function checkEntries(entries: ZipEntry[], lang: string): Checked {
  const tops = new Set<string>();
  for (const e of entries) {
    const parts = e.name.split("/");
    // openZip already refused `..`, backslash, absolute, drive and NUL names.
    const unsafe =
      e.symlink || parts.includes(".") || parts.some((p, i) => p === "" && i < parts.length - 1);
    if (unsafe) {
      return refuse("unsafe-entry", `the zip has an unsafe entry: ${JSON.stringify(e.name)}`);
    }
    tops.add(parts[0] ?? "");
  }
  const topsList = [...tops];
  if (
    topsList.length !== 1 ||
    topsList[0] !== lang ||
    !entries.some((e) => e.name.startsWith(`${lang}/`))
  ) {
    return refuse(
      "wrong-top-level",
      `the zip's top level is ${topsList.map((t) => `${t}/`).join(", ") || "empty"}, not exactly ${lang}/; not installed.`,
    );
  }
  const files = entries.filter((e) => !e.name.endsWith("/"));
  for (const need of ["LICENSE", "SOURCES.yaml"]) {
    if (!files.some((f) => f.name === `${lang}/${need}`)) {
      return refuse("missing-provenance", `the zip has no ${lang}/${need}; not installed.`);
    }
  }
  return { kind: "ok", files };
}

/** Extension state holding the folders a person chose for a download (the default one is always looked in). */
export const SAMPLE_ROOTS_KEY = "vern.sampleRoots";

/**
 * The `project/` folders of the samples installed under `roots`: each sample lands in `<root>/<tag>/<lang>/`, so
 * the project folder is `<root>/*` + `/*` + `/project`. Unreadable and missing roots count as empty (#296).
 */
export async function installedSampleProjects(roots: readonly string[]): Promise<string[]> {
  const newest = new Map<string, { version: number[]; path: string }>();
  for (const root of new Set(roots)) {
    let tags: string[];
    try {
      tags = (await readdir(root, { withFileTypes: true }))
        .filter((e) => e.isDirectory())
        .map((e) => e.name);
    } catch {
      continue;
    }
    for (const tag of tags.sort()) {
      let langs: string[] = [];
      try {
        langs = (await readdir(join(root, tag), { withFileTypes: true }))
          .filter((e) => e.isDirectory())
          .map((e) => e.name);
      } catch {
        // Unreadable folder: skip it.
      }
      // A pin bump leaves the old tag's folder behind: only the newest tag of each language is listed.
      const m = /^[a-z]{2,3}(?:-[A-Za-z0-9]+)*-v(\d+)\.(\d+)\.(\d+)/.exec(tag);
      if (!m) continue; // not a `<lang>-v<semver>` folder: not one of ours
      const version = m.slice(1).map(Number);
      for (const lang of langs.sort()) {
        const have = newest.get(lang);
        if (!have || newerThan(version, have.version))
          newest.set(lang, { version, path: join(root, tag, lang, "project") });
      }
    }
  }
  return [...newest.values()].map((v) => v.path);
}

function newerThan(a: number[], b: number[]): boolean {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  }
  return false;
}
