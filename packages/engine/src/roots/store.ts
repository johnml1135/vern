import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  parseLexiconDocument,
  serializeLexiconDocument,
  validateLexiconDocument,
} from "./document.ts";
import type { LexiconDocument, RootsResult } from "./types.ts";

/** `<workspace>/.pangloss/roots.<lang>.json` (decisions O17). */
export function rootsPath(workspaceDir: string, lang: string): RootsResult<string> {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(lang)) {
    return {
      ok: false,
      error: { code: "bad_language", message: `invalid language tag ${JSON.stringify(lang)}` },
    };
  }
  return { ok: true, value: join(workspaceDir, ".pangloss", `roots.${lang}.json`) };
}

/** realpath of `p`, or of its nearest existing ancestor with the missing tail re-appended. */
function realish(p: string): string {
  const abs = resolve(p);
  const tail: string[] = [];
  let cur = abs;
  for (;;) {
    try {
      return join(realpathSync(cur), ...tail.reverse());
    } catch {
      const up = dirname(cur);
      if (up === cur) return abs;
      tail.push(basename(cur));
      cur = up;
    }
  }
}

const isInside = (child: string, parent: string): boolean => {
  const rel = relative(parent, child);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
};

const hasFwdata = (names: string[]) => names.some((f) => f.toLowerCase().endsWith(".fwdata"));

/**
 * A `.fwdata` directly in `dir`, or `dir` inside a folder laid out as FieldWorks lays out a
 * project (`<Name>/<Name>.fwdata`). Ancestors are matched by that name only, so a stray copy
 * in a home folder does not block the workspaces below it.
 */
function findFwdata(dir: string): boolean {
  try {
    if (hasFwdata(readdirSync(dir))) return true;
  } catch {
    // missing or unreadable: nothing to refuse here
  }
  for (let up = dir, parent = dirname(up); parent !== up; up = parent, parent = dirname(up)) {
    const name = basename(parent);
    if (name && existsSync(join(parent, `${name}.fwdata`))) return true;
  }
  return false;
}

/**
 * Why `dir` must not receive a roots file, or undefined. A FieldWorks project is never written:
 * symlinks are resolved first, then refuse a folder under SIL/FieldWorks (ProgramData, Windows or
 * WSL), anywhere inside the open project's folder (`projectPath`), one holding a `.fwdata`, or one
 * inside a `<Name>/<Name>.fwdata` project folder.
 */
export function fieldWorksLocationProblem(dir: string, projectPath?: string): string | undefined {
  const real = realish(dir);
  for (const candidate of [resolve(dir), real]) {
    const norm = candidate.replace(/\\/g, "/").toLowerCase();
    if (/(^|\/)sil\/fieldworks(\/|$)/.test(norm)) {
      return "this folder is inside a FieldWorks projects location";
    }
  }
  if (projectPath) {
    const projectDir = dirname(projectPath);
    if (isInside(real, realish(projectDir)) || isInside(resolve(dir), resolve(projectDir))) {
      return "this folder is inside the open FieldWorks project's folder";
    }
  }
  if (findFwdata(real)) return "this folder holds or is inside a FieldWorks project";
  return undefined;
}

const sha = (text: string) => createHash("sha256").update(text).digest("hex");

/** A token for the file's current content ("missing" when absent), for `WriteOptions.expectedRevision`. */
export function rootsRevision(workspaceDir: string, lang: string): RootsResult<string> {
  const file = rootsPath(workspaceDir, lang);
  if (!file.ok) return file;
  try {
    return { ok: true, value: sha(readFileSync(file.value, "utf8")) };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { ok: true, value: "missing" };
    return { ok: false, error: { code: "read_failed", message: String(e) } };
  }
}

/** A missing file is `value: undefined`; a corrupt one is an error value, and the file is left alone. */
export function readRoots(
  workspaceDir: string,
  lang: string,
): RootsResult<LexiconDocument | undefined> {
  const file = rootsPath(workspaceDir, lang);
  if (!file.ok) return file;
  let text: string;
  try {
    text = readFileSync(file.value, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { ok: true, value: undefined };
    return { ok: false, error: { code: "read_failed", message: String(e) } };
  }
  return parseLexiconDocument(text);
}

export interface WriteOptions {
  /**
   * Required. From `rootsRevision` at read time (`"missing"` when no file was there). A changed file
   * is refused so another writer's edit is kept. The revision is checked again just before the
   * rename; only a write inside that last instant can still be lost (closing it needs a lock file).
   */
  expectedRevision: string;
  /** The open FieldWorks project's path, for the location guard. */
  projectPath?: string;
  /** Test seam: runs after the temp file is written, before the final revision check and rename. */
  beforeRename?: () => void;
}

/** Validate, then write via a temp file and rename, so a crash never leaves a half-written file. */
export function writeRoots(
  workspaceDir: string,
  lang: string,
  doc: LexiconDocument,
  opts: WriteOptions,
): RootsResult<string> {
  if (typeof opts?.expectedRevision !== "string") {
    return {
      ok: false,
      error: { code: "revision_required", message: "a write needs the revision it was based on" },
    };
  }
  const problem = fieldWorksLocationProblem(workspaceDir, opts.projectPath);
  if (problem) {
    return {
      ok: false,
      error: { code: "fieldworks_location", message: `${problem}; not written` },
    };
  }
  const valid = validateLexiconDocument(doc);
  if (!valid.ok) return valid;
  const path = rootsPath(workspaceDir, lang);
  if (!path.ok) return path;
  const file = path.value;
  const conflict = (): RootsResult<string> => ({
    ok: false,
    error: {
      code: "revision_conflict",
      message: `${basename(file)} changed since it was read; try again`,
    },
  });
  const current = rootsRevision(workspaceDir, lang);
  if (!current.ok) return current;
  if (current.value !== opts.expectedRevision) return conflict();
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(tmp, serializeLexiconDocument(valid.value));
    opts.beforeRename?.();
    const again = rootsRevision(workspaceDir, lang);
    if (!again.ok || again.value !== opts.expectedRevision) {
      rmSync(tmp, { force: true });
      return again.ok ? conflict() : again;
    }
    renameSync(tmp, file);
  } catch (e) {
    rmSync(tmp, { force: true });
    return { ok: false, error: { code: "write_failed", message: String(e) } };
  }
  return { ok: true, value: file };
}
