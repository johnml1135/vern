import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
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

/** Validate, then write via a temp file and rename, so a crash never leaves a half-written file. */
export function writeRoots(
  workspaceDir: string,
  lang: string,
  doc: LexiconDocument,
): RootsResult<string> {
  const valid = validateLexiconDocument(doc);
  if (!valid.ok) return valid;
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
