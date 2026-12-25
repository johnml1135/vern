import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import {
  type PanGlossEngine,
  type Result,
  type TextPolicyEdit,
  TextPolicyError,
  type TextPolicyOutcome,
  type TextPolicyPatchRequest,
  type TextPolicyRequest,
  textPolicyPath,
} from "@vern/engine";
import { refusalLocation } from "./refusal-location.ts";
import { dispatchReady, SerialCoalescer } from "./workspace-inputs.ts";

/** One refusal by PanGloss: its message, and the document that was sent (to tell which file it was). */
export interface Refusal {
  message: string;
  document?: string | undefined;
  reason?: string | undefined;
  /** 1-based line number of the refused TOML file (`PanGloss #1586`). */
  line?: number | undefined;
  /** 1-based Unicode scalar column of the refused TOML file (`PanGloss #1586`). */
  column?: number | undefined;
  /**
   * A file of another vernacular language than the default one, refused only because the session holds another
   * language: it waits for a session of its own, so nobody's edit is at fault.
   */
  otherLanguage?: boolean;
}

/**
 * Brings one engine's text policy to what the workspace's files say, the same state a serve has when it starts: the
 * files' `set`s (default language last), or a `clear` when no file is left or none was taken. PanGloss answers `changed: false` for what it
 * already holds, so a call after Vern's own write, or a repeated file event, costs nothing. A refusal (a file for another
 * language than the session's, a document PanGloss will not read) is logged and skipped, and the next file is sent; so
 * is a send that failed.
 * Returns false when the engine has no `textPolicy` (an older PanGloss). Each refusal by PanGloss (its
 * message and the document sent; not a failed send) is also added to `refused`, so a caller that just wrote a file can show PanGloss's own words.
 */
export async function syncTextPolicy(
  engine: PanGlossEngine,
  requests: readonly TextPolicyRequest[],
  log: (line: string) => void,
  project = "the project",
  refused: Refusal[] = [],
): Promise<boolean> {
  if (!engine.textPolicy) return false;
  let accepted = false;
  for (const request of requests) {
    const r = await engine.textPolicy(request);
    if (r.ok) {
      accepted = true;
      if (r.value.changed) log(`Vern text policy: ${project} now holds the workspace text policy.`);
      continue;
    }
    if (r.error.code === "unsupported_op") return false;
    // PanGloss's answer about the document is `bad_request`. Anything else (serve down or restarting, a grammar that
    // did not load) says nothing about the file.
    if (r.error.code === "bad_request" && engine.state.kind !== "error") {
      const loc = refusalLocation(r.error);
      refused.push({
        message: r.error.message,
        document: (request as { document?: string }).document,
        reason: r.error.reason,
        ...(loc
          ? { line: loc.line, ...(loc.column !== undefined ? { column: loc.column } : {}) }
          : {}),
      });
    }
    log(
      `Vern text policy: PanGloss did not take the text policy for ${project}${r.error.reason ? ` (${r.error.reason})` : ""}: ${r.error.message}`,
    );
  }
  // No file was taken (none exists, or each was refused): a workspace layer sent earlier, from a file now deleted, must
  // not stay in force.
  if (!accepted) {
    const r = await engine.textPolicy({ mode: "clear" });
    if (!r.ok && r.error.code === "unsupported_op") return false;
    if (r.ok && r.value.changed)
      log(`Vern text policy: ${project} no longer has a workspace text policy.`);
  }
  return true;
}

export interface PolicyEngineRef {
  project: string;
  engine: PanGlossEngine;
  /** The project's own vernacular tags, and its own default one (the file that goes last). */
  vernacular: readonly string[];
  defaultTag: string | undefined;
}

/**
 * Sends the files to every engine that is up or still starting. A serve that is starting reads the files during its
 * load, but it may already have read them when the edit is made, so it is sent them again (`textPolicy` waits for the
 * load, and PanGloss answers `changed: false` when it already holds them). Each project has one sync at a time:
 * a call that arrives while one runs makes it run once more after it, so an older read is never sent after a newer one.
 */
export function createPolicySync(deps: {
  engines(): readonly PolicyEngineRef[];
  requestsFor(vernacular: readonly string[], defaultTag: string | undefined): TextPolicyRequest[];
  /** Called with the requests read for a send (never for `markOtherLanguages` checks), so callers can track `lastSent` per project. */
  onSent?(
    project: string,
    vernacular: readonly string[],
    defaultTag: string | undefined,
    requests: readonly TextPolicyRequest[],
  ): void;
  log(line: string): void;
}): (late?: (refused: Refusal[], last: boolean) => unknown) => Promise<Refusal[]> {
  const coalescer = new SerialCoalescer<Refusal[]>();

  function markOtherLanguages(ref: PolicyEngineRef, refused: Refusal[]): void {
    const language = refused.filter((r) => r.reason === "language");
    if (language.length === 0 || ref.defaultTag === undefined) return;
    const own = deps.requestsFor([ref.defaultTag], ref.defaultTag)[0] as
      | { document?: string }
      | undefined;
    for (const r of language) r.otherLanguage = r.document !== own?.document;
  }

  function start(ref: PolicyEngineRef): Promise<Refusal[]> {
    return coalescer.run(ref.project, async () => {
      // What PanGloss refused in the last pass: an older read's refusal is not the file's now.
      const refused: Refusal[] = [];
      try {
        const requests = deps.requestsFor(ref.vernacular, ref.defaultTag);
        deps.onSent?.(ref.project, ref.vernacular, ref.defaultTag, requests);
        await syncTextPolicy(ref.engine, requests, deps.log, ref.project, refused);
      } catch (e) {
        deps.log(
          `Vern text policy: could not send the text policy for ${ref.project}: ${(e as Error).message}`,
        );
      }
      markOtherLanguages(ref, refused);
      return refused;
    });
  }

  /**
   * Resolves with what PanGloss refused, over every ready engine (empty when it took everything). An engine still
   * loading is not waited for: what it refuses is handed to `late` once it has answered, with `last` true for the
   * last one to answer.
   */
  return async (late = () => {}) => {
    const engines = deps.engines();
    const answers = await dispatchReady(engines, start, late);
    return answers.flat();
  };
}

/** Writes `after` to the file (undefined: removes it), through a temp file and a rename so a crash never leaves a truncated policy. */
async function put(path: string, after: string | undefined): Promise<void> {
  if (after === undefined) {
    await rm(path, { force: true });
    return;
  }
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  try {
    await writeFile(tmp, after, "utf8");
    await rename(tmp, path);
  } catch (e) {
    await rm(tmp, { force: true });
    throw e;
  }
}

/** Delegates lossless TOML patching of `pangloss-text-policy/v1` to PanGloss (`mode: "patch"`, `#1746`). */
export type PolicyPatcher = (request: TextPolicyPatchRequest) => Promise<Result<TextPolicyOutcome>>;

/**
 * Applies `edits` to `<root>/.pangloss/text-policy.<tag>.toml` via PanGloss `textPolicy` `mode: "patch"` (`#1746`).
 * When a file exists and is non-blank, sends `document` (omitting `language` so PanGloss keeps the document's own
 * language); otherwise omits `document` and sends `language: tag`. Removes the file when PanGloss answers
 * `removed: true`. Throws `TextPolicyError` on `bad_request` (with structured location) and `Error` on other failures;
 * nothing is written on error.
 */
export async function writePolicyPatch(
  root: string,
  tag: string,
  edits: readonly TextPolicyEdit[],
  patch: PolicyPatcher,
): Promise<{
  result: "written" | "removed" | "unchanged";
  before: string | undefined;
  after: string | undefined;
}> {
  const path = textPolicyPath(root, tag);
  let before: string | undefined;
  try {
    before = await readFile(path, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  const hasDoc = before !== undefined && before.trim() !== "";
  const r = await patch({
    ...(hasDoc ? { document: before } : { language: tag }),
    edits: [...edits],
  });
  if (!r.ok) {
    const loc = refusalLocation(r.error);
    if (r.error.code === "bad_request") throw new TextPolicyError(r.error.message, loc);
    throw new Error(r.error.message);
  }
  if (!r.value.removed && r.value.patchedDocument === undefined) {
    throw new Error("PanGloss returned no patchedDocument for a non-removed text policy patch.");
  }
  const after = r.value.removed ? undefined : r.value.patchedDocument;
  if (
    after === before ||
    (!r.value.documentChanged && (after === before || (!hasDoc && r.value.removed)))
  ) {
    return { result: "unchanged", before, after: before };
  }
  await put(path, after);
  return { result: after === undefined ? "removed" : "written", before, after };
}

/**
 * Puts the file back as it was before a write (`before` undefined: no file), but only while it still holds exactly what
 * Vern wrote (`wrote`): a hand edit, a pull or another save in the meantime is never overwritten. Answers whether it
 * restored.
 */
export async function restorePolicyFile(
  root: string,
  tag: string,
  before: string | undefined,
  wrote: string | undefined,
): Promise<boolean> {
  const path = textPolicyPath(root, tag);
  let now: string | undefined;
  try {
    now = await readFile(path, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  if (now !== wrote) return false;
  await put(path, before);
  return true;
}
