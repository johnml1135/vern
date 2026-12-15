import { createHash, randomBytes } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, stat, statfs, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import yauzl from "yauzl";
import type { ProjectEntry } from "./projects.ts";

// "Vern: Pick FieldWorks Project" > "Open a FieldWorks backup..." (#307). A `.fwbackup` is a zip holding
// `<name>.fwdata` and the project's other folders. Vern unpacks a COPY into its own storage, one folder per backup
// named by its file name and a hash of its content, so the same backup opened again is reused. The backup itself
// is only read: nothing is written next to it. The zip is streamed entry by entry (yauzl), never held in memory.
// Pure of `vscode`: the host passes the progress and cancel seams.

/** Names the manifest a finished unpack carries; a folder without it is a half-unpacked one and is ignored. */
const MANIFEST = ".vern-backup.json";

interface Manifest {
  /** The backup's file name, shown as "from backup <file>". */
  file: string;
  sha256: string;
  /** The project file inside the folder, `/`-separated. */
  fwdata: string;
}

export type BackupResult =
  | { kind: "opened"; dir: string; fwdata: string; reused: boolean }
  | { kind: "refused"; message: string }
  | { kind: "cancelled" };

export interface OpenBackupInput {
  /** The `.fwbackup` file. Read only. */
  file: string;
  /** Vern's own backups folder, e.g. `<globalStorage>/backups`. */
  root: string;
  signal?: AbortSignal;
  /** Most uncompressed bytes to unpack (a zip bomb stops here). Default `DEFAULT_MAX_UNPACKED_BYTES`. */
  maxBytes?: number;
  /** Most entries in the zip. Default `DEFAULT_MAX_ENTRIES`. */
  maxEntries?: number;
  /** Free bytes on the disk that holds `dir` (a testing seam; default `statfs`). */
  freeBytes?(dir: string): Promise<number>;
  /** Uncompressed bytes written so far, and the total, after each chunk. */
  onProgress?(done: number, total: number): void;
}

/** `vern.backup.maxUnpackedMB` default: generous (a backup with pictures and audio is a few GB at most). */
export const DEFAULT_MAX_UNPACKED_BYTES = 4 * 1024 * 1024 * 1024;
export const DEFAULT_MAX_ENTRIES = 200_000;
const MB = 1024 * 1024;
const mb = (n: number) => Math.max(1, Math.round(n / MB));

const refuse = (message: string): BackupResult => ({ kind: "refused", message });

/** Rows for the unpacked backups under `root`, marked with the backup's file name. */
export async function listBackupProjects(root: string): Promise<ProjectEntry[]> {
  let dirs: import("node:fs").Dirent[];
  try {
    dirs = await readdir(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const rows: ProjectEntry[] = [];
  for (const d of dirs) {
    if (!d.isDirectory()) continue;
    const m = await readManifest(join(root, d.name));
    if (!m) continue;
    const path = join(root, d.name, ...m.fwdata.split("/"));
    if (await isFile(path)) {
      rows.push({ name: basename(m.fwdata, ".fwdata"), path, backup: m.file });
    }
  }
  return rows.sort((a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path));
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

async function readManifest(dir: string): Promise<Manifest | undefined> {
  try {
    const m = JSON.parse(await readFile(join(dir, MANIFEST), "utf8")) as Partial<Manifest>;
    return typeof m.file === "string" &&
      typeof m.fwdata === "string" &&
      typeof m.sha256 === "string"
      ? (m as Manifest)
      : undefined;
  } catch {
    return undefined;
  }
}

async function sha256Of(file: string, signal?: AbortSignal): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) {
    signal?.throwIfAborted();
    hash.update(chunk as Buffer);
  }
  return hash.digest("hex");
}

const safeName = (s: string) => s.replace(/[^\p{L}\p{N}._ -]+/gu, "_").trim() || "backup";

/** Opens the zip's directory (all entries, nothing read yet). Rejects with yauzl's message. */
function openZip(
  file: string,
  maxEntries: number,
): Promise<{ zip: yauzl.ZipFile; entries: yauzl.Entry[] }> {
  return new Promise((ok, fail) => {
    yauzl.open(file, { lazyEntries: true, autoClose: false }, (err, zip) => {
      if (err || !zip) return fail(err ?? new Error("cannot open"));
      if (zip.entryCount > maxEntries) {
        zip.close();
        return fail(new TooBig(`has ${zip.entryCount} entries, over the limit of ${maxEntries}`));
      }
      const entries: yauzl.Entry[] = [];
      zip.on("error", (e) => {
        zip.close();
        fail(e);
      });
      zip.on("entry", (e: yauzl.Entry) => {
        entries.push(e);
        zip.readEntry();
      });
      zip.on("end", () => ok({ zip, entries }));
      zip.readEntry();
    });
  });
}

/** A cap was passed: the reason is plain words, shown after the file name. */
class TooBig extends Error {}

async function defaultFreeBytes(dir: string): Promise<number> {
  let at = dir;
  for (;;) {
    try {
      const s = await statfs(at);
      return Number(s.bavail) * Number(s.bsize);
    } catch {
      const up = dirname(at);
      if (up === at) return Number.POSITIVE_INFINITY;
      at = up;
    }
  }
}

const UNSAFE = /invalid relative path|absolute path|invalid characters in fileName/;

const isFolder = (e: yauzl.Entry) => e.fileName.endsWith("/");
/** Unix mode of a link: the high half of the external attributes when the zip was made on Unix. */
const isSymlink = (e: yauzl.Entry) => ((e.externalFileAttributes >>> 16) & 0o170000) === 0o120000;

export async function openBackup(input: OpenBackupInput): Promise<BackupResult> {
  const name = basename(input.file);
  let hash: string;
  try {
    hash = await sha256Of(input.file, input.signal);
  } catch (e) {
    if (input.signal?.aborted) return { kind: "cancelled" };
    return refuse(`Vern: cannot read "${name}": ${(e as Error).message}.`);
  }
  const folder = `${safeName(basename(name, ".fwbackup"))}-${hash.slice(0, 12)}`;
  const final = join(input.root, folder);
  const known = await readManifest(final);
  if (known && (await isFile(join(final, ...known.fwdata.split("/"))))) {
    return {
      kind: "opened",
      dir: final,
      fwdata: join(final, ...known.fwdata.split("/")),
      reused: true,
    };
  }

  let opened: Awaited<ReturnType<typeof openZip>>;
  try {
    opened = await openZip(input.file, input.maxEntries ?? DEFAULT_MAX_ENTRIES);
  } catch (e) {
    const msg = (e as Error).message;
    if (UNSAFE.test(msg)) return refuse(unsafeMessage(name, msg));
    return refuse(
      `Vern: "${name}" is not a FieldWorks backup (it is not a readable zip file: ${msg}).`,
    );
  }
  const { zip, entries } = opened;
  const partial = join(input.root, `${folder}.partial-${randomBytes(4).toString("hex")}`);
  try {
    const seen = new Set<string>();
    for (const e of entries) {
      const key = e.fileName.toLowerCase();
      if (isSymlink(e) || seen.has(key)) return refuse(unsafeMessage(name, e.fileName));
      seen.add(key);
    }
    const files = entries.filter((e) => !isFolder(e));
    const project = files
      .filter((e) => e.fileName.toLowerCase().endsWith(".fwdata"))
      .sort((a, b) => depth(a) - depth(b) || a.fileName.localeCompare(b.fileName))[0];
    if (!project) {
      return refuse(
        `Vern: "${name}" holds no .fwdata project file, so it is not a FieldWorks backup.`,
      );
    }
    const total = files.reduce((n, e) => n + e.uncompressedSize, 0);
    const cap = input.maxBytes ?? DEFAULT_MAX_UNPACKED_BYTES;
    if (total > cap) {
      return refuse(
        `Vern: "${name}" would unpack to about ${mb(total)} MB, over the limit of ${mb(cap)} MB (setting vern.backup.maxUnpackedMB); nothing was unpacked.`,
      );
    }
    await mkdir(input.root, { recursive: true });
    const free = await (input.freeBytes ?? defaultFreeBytes)(input.root);
    if (free < total + 64 * MB) {
      return refuse(
        `Vern: "${name}" needs about ${mb(total)} MB of free space in Vern's storage and only ${mb(free)} MB is free; nothing was unpacked.`,
      );
    }
    let done = 0;
    await mkdir(partial, { recursive: true });
    const base = resolve(partial) + sep;
    for (const e of entries) {
      const target = resolve(partial, e.fileName);
      // yauzl already refused `..` and absolute names; this is the check that nothing leaves the folder.
      if (!target.startsWith(base)) return refuse(unsafeMessage(name, e.fileName));
      if (isFolder(e)) {
        await mkdir(target, { recursive: true });
        continue;
      }
      await mkdir(dirname(target), { recursive: true });
      const stream = await new Promise<NodeJS.ReadableStream>((ok, fail) =>
        zip.openReadStream(e, (err, s) =>
          err || !s ? fail(err ?? new Error("cannot read")) : ok(s),
        ),
      );
      await pipeline(
        stream,
        new Transform({
          transform(chunk: Buffer, _enc, cb) {
            done += chunk.length;
            // Declared sizes are checked above and yauzl checks the real ones; this is the last stop.
            if (done > cap) return cb(new TooBig(`unpacks past the limit of ${mb(cap)} MB`));
            input.onProgress?.(done, total);
            cb(null, chunk);
          },
        }),
        createWriteStream(target),
        ...(input.signal ? [{ signal: input.signal }] : []),
      );
    }
    const manifest: Manifest = { file: name, sha256: hash, fwdata: project.fileName };
    await writeFile(join(partial, MANIFEST), JSON.stringify(manifest));
    zip.close();
    try {
      await rename(partial, final);
    } catch (e) {
      // Another unpack of the same backup finished first: use it.
      if (!(await readManifest(final))) throw e;
    }
    return {
      kind: "opened",
      dir: final,
      fwdata: join(final, ...project.fileName.split("/")),
      reused: false,
    };
  } catch (e) {
    if (input.signal?.aborted) return { kind: "cancelled" };
    const msg = (e as Error).message;
    if (e instanceof TooBig) return refuse(`Vern: "${name}" ${msg}; nothing was kept.`);
    if (UNSAFE.test(msg)) return refuse(unsafeMessage(name, msg));
    return refuse(`Vern: "${name}" could not be unpacked: ${msg}.`);
  } finally {
    zip.close();
    await rm(partial, { recursive: true, force: true });
  }
}

const depth = (e: yauzl.Entry) => e.fileName.split("/").length;

const unsafeMessage = (name: string, entry: string) =>
  `Vern: "${name}" holds an unsafe entry (${JSON.stringify(entry)}), so nothing was unpacked.`;

// STUBS (red run): the exports exist and answer wrongly, so the new tests compile and fail on behaviour.
export interface UnpackedBackup {
  name: string;
  file: string;
  bytes: number;
  lastUsed: Date;
  fwdata: string;
}
export interface RemoveResult {
  removed: string[];
  kept: { name: string; reason: string }[];
}
export const listUnpackedBackups = async (_root: string): Promise<UnpackedBackup[]> => [];
export const removeBackups = async (
  _root: string,
  _names: readonly string[],
  _inUse: readonly string[] = [],
  _platform: NodeJS.Platform = process.platform,
): Promise<RemoveResult> => ({ removed: [], kept: [] });
export const sweepPartialBackups = async (
  _root: string,
  _minAgeMs = 0,
  _now = 0,
): Promise<string[]> => [];
export const isInside = async (
  _p: string,
  _d: string,
  _platform: NodeJS.Platform = process.platform,
): Promise<boolean> => false;
