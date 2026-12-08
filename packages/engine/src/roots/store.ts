import { createHash } from "node:crypto";
import {
  type Dirent,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import {
  parseLexiconDocument,
  serializeLexiconDocument,
  validateLexiconDocument,
} from "./document.ts";
import type { LexiconDocument, RootsResult } from "./types.ts";

/** `<workspace>/.pangloss/roots.<lang>.json` (decisions O17). */
export function rootsPath(workspaceDir: string, lang: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(lang))
    throw new Error(`invalid language tag ${JSON.stringify(lang)}`);
  return join(workspaceDir, ".pangloss", `roots.${lang}.json`);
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
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
};

const FW_SCAN_DEPTH = 4;
const FW_SCAN_MAX_DIRS = 500;
const FW_ANCESTORS = 5;
const SKIP_DIRS = new Set(["node_modules", ".git"]);

const hasFwdata = (names: string[]) => names.some((f) => f.toLowerCase().endsWith(".fwdata"));

/** A `.fwdata` within `FW_SCAN_DEPTH` levels below `dir` (bounded breadth), or directly in a near ancestor. */
function findFwdata(dir: string): boolean {
  let budget = FW_SCAN_MAX_DIRS;
  let level = [dir];
  for (let depth = 0; depth <= FW_SCAN_DEPTH && level.length > 0 && budget > 0; depth++) {
    const next: string[] = [];
    for (const d of level) {
      if (budget-- <= 0) break;
      let entries: Dirent[];
      try {
        entries = readdirSync(d, { withFileTypes: true });
      } catch {
        continue; // missing or unreadable: nothing to refuse here
      }
      if (hasFwdata(entries.map((e) => e.name))) return true;
      for (const e of entries) {
        if (e.isDirectory() && !SKIP_DIRS.has(e.name)) next.push(join(d, e.name));
      }
    }
    level = next;
  }
  let up = dir;
  for (let i = 0; i < FW_ANCESTORS; i++) {
    const parent = dirname(up);
    if (parent === up) break;
    up = parent;
    try {
      if (hasFwdata(readdirSync(up))) return true;
    } catch {
      // unreadable ancestor
    }
  }
  return false;
}

/**
 * Why `dir` must not receive a roots file, or undefined. A FieldWorks project is never written:
 * symlinks are resolved first, then refuse a folder under SIL/FieldWorks (ProgramData, Windows or
 * WSL), anywhere inside the open project's folder (`projectPath`), or near a `.fwdata` (a bounded
 * scan below it, and its nearest ancestors).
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
  if (findFwdata(real)) return "this folder holds or sits beside a FieldWorks project";
  return undefined;
}

const sha = (text: string) => createHash("sha256").update(text).digest("hex");

/** A token for the file's current content ("missing" when absent), for `WriteOptions.expectedRevision`. */
export function rootsRevision(workspaceDir: string, lang: string): string {
  const file = rootsPath(workspaceDir, lang);
  return existsSync(file) ? sha(readFileSync(file, "utf8")) : "missing";
}

/** A missing file is `value: undefined`; a corrupt one is an error value, and the file is left alone. */
export function readRoots(
  workspaceDir: string,
  lang: string,
): RootsResult<LexiconDocument | undefined> {
  let text: string;
  try {
    text = readFileSync(rootsPath(workspaceDir, lang), "utf8");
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
  const file = rootsPath(workspaceDir, lang);
  const conflict = (): RootsResult<string> => ({
    ok: false,
    error: {
      code: "revision_conflict",
      message: `${basename(file)} changed since it was read; try again`,
    },
  });
  if (rootsRevision(workspaceDir, lang) !== opts.expectedRevision) return conflict();
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(tmp, serializeLexiconDocument(valid.value));
    opts.beforeRename?.();
    if (rootsRevision(workspaceDir, lang) !== opts.expectedRevision) {
      rmSync(tmp, { force: true });
      return conflict();
    }
    renameSync(tmp, file);
  } catch (e) {
    rmSync(tmp, { force: true });
    return { ok: false, error: { code: "write_failed", message: String(e) } };
  }
  return { ok: true, value: file };
}
