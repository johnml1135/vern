import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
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

/**
 * Why `dir` must not receive a roots file, or undefined. A FieldWorks project is never written:
 * refuse a folder under SIL/FieldWorks (ProgramData, Windows or WSL), one holding a `.fwdata`,
 * or the folder of the open project (`projectPath`).
 */
export function fieldWorksLocationProblem(dir: string, projectPath?: string): string | undefined {
  const norm = resolve(dir).replace(/\\/g, "/").toLowerCase();
  if (/(^|\/)sil\/fieldworks(\/|$)/.test(norm)) {
    return "this folder is inside a FieldWorks projects location";
  }
  if (projectPath && resolve(dirname(projectPath)) === resolve(dir)) {
    return "this folder is the open FieldWorks project's folder";
  }
  try {
    if (readdirSync(dir).some((f) => f.toLowerCase().endsWith(".fwdata"))) {
      return "this folder holds a FieldWorks project";
    }
  } catch {
    // A missing folder is created later; nothing to refuse yet.
  }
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
  /** From `rootsRevision` at read time; a changed file is refused so another writer's edit is kept. */
  expectedRevision?: string;
  /** The open FieldWorks project's path, for the location guard. */
  projectPath?: string;
}

/** Validate, then write via a temp file and rename, so a crash never leaves a half-written file. */
export function writeRoots(
  workspaceDir: string,
  lang: string,
  doc: LexiconDocument,
  opts: WriteOptions = {},
): RootsResult<string> {
  const problem = fieldWorksLocationProblem(workspaceDir, opts.projectPath);
  if (problem) {
    return {
      ok: false,
      error: { code: "fieldworks_location", message: `${problem}; not written` },
    };
  }
  const valid = validateLexiconDocument(doc);
  if (!valid.ok) return valid;
  if (
    opts.expectedRevision !== undefined &&
    rootsRevision(workspaceDir, lang) !== opts.expectedRevision
  ) {
    return {
      ok: false,
      error: {
        code: "revision_conflict",
        message: `${basename(rootsPath(workspaceDir, lang))} changed since it was read; try again`,
      },
    };
  }
  const file = rootsPath(workspaceDir, lang);
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(tmp, serializeLexiconDocument(valid.value));
    renameSync(tmp, file);
  } catch (e) {
    rmSync(tmp, { force: true });
    return { ok: false, error: { code: "write_failed", message: String(e) } };
  }
  return { ok: true, value: file };
}
