import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import {
  type NonWordRuleKey,
  type PanGlossEngine,
  setNonWordRule,
  type TextPolicyRequest,
  textPolicyPath,
} from "@vern/engine";

/**
 * Brings one engine's text policy to what the workspace's files say, the same state a serve has when it starts: the
 * files' `set`s (default language last), or a `clear` when no file is left or none was taken. PanGloss answers `changed: false` for what it
 * already holds, so a call after Vern's own write, or a repeated file event, costs nothing. A refusal (a file for another
 * language than the session's, a document PanGloss will not read) is logged and skipped, and the next file is sent.
 * Returns false when the engine has no `textPolicy` (an older PanGloss).
 */
export async function syncTextPolicy(
  engine: PanGlossEngine,
  requests: readonly TextPolicyRequest[],
  log: (line: string) => void,
  project = "the project",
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
 * Sends the files to every engine that is up or still starting (a serve that is starting reads the files at `#load`, so
 * an edit made meanwhile would otherwise be lost; `textPolicy` waits for the load). Each project has one sync at a time:
 * a call that arrives while one runs makes it run once more after it, so an older read is never sent after a newer one.
 */
export function createPolicySync(deps: {
  engines(): readonly PolicyEngineRef[];
  requestsFor(vernacular: readonly string[], defaultTag: string | undefined): TextPolicyRequest[];
  log(line: string): void;
}): () => Promise<void> {
  const running = new Map<string, { again: boolean; done: Promise<void> }>();

  function start(ref: PolicyEngineRef): Promise<void> {
    const held = running.get(ref.project);
    if (held) {
      held.again = true;
      return held.done;
    }
    const slot = { again: false, done: Promise.resolve() };
    slot.done = (async () => {
      try {
        do {
          slot.again = false;
          try {
            await syncTextPolicy(
              ref.engine,
              deps.requestsFor(ref.vernacular, ref.defaultTag),
              deps.log,
              ref.project,
            );
          } catch (e) {
            deps.log(
              `Vern text policy: could not send the text policy for ${ref.project}: ${(e as Error).message}`,
            );
          }
        } while (slot.again);
      } finally {
        running.delete(ref.project);
      }
    })();
    running.set(ref.project, slot);
    return slot.done;
  }

  return async () => {
    await Promise.all(deps.engines().map(start));
  };
}

/**
 * Sets (or, for `undefined`, drops) one `[non_word_rules]` switch in `<root>/.pangloss/text-policy.<tag>.toml`, writing
 * only that key: a sparse delta. The file is made when it is missing and removed when nothing but the format and the
 * language would be left. Throws `TextPolicyError` for a file it cannot rewrite safely; nothing is written then.
 */
export async function writeNonWordRule(
  root: string,
  tag: string,
  key: NonWordRuleKey,
  value: boolean | undefined,
): Promise<"written" | "removed" | "unchanged"> {
  const path = textPolicyPath(root, tag);
  let before: string | undefined;
  try {
    before = await readFile(path, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  const after = setNonWordRule(before, tag, key, value);
  if (after === before) return "unchanged";
  if (after === undefined) {
    await rm(path, { force: true });
    return "removed";
  }
  await mkdir(dirname(path), { recursive: true });
  // Temp file then rename: a crash never leaves a hand-edited policy truncated.
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  try {
    await writeFile(tmp, after, "utf8");
    await rename(tmp, path);
  } catch (e) {
    await rm(tmp, { force: true });
    throw e;
  }
  return "written";
}
