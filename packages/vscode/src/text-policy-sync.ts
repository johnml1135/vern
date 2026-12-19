import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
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
 * files' `set`s (default language last), or a `clear` when no file is left. PanGloss answers `changed: false` for what it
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
  for (const request of requests.length > 0 ? requests : [{ mode: "clear" } as const]) {
    const r = await engine.textPolicy(request);
    if (!r.ok) {
      if (r.error.code === "unsupported_op") return false;
      log(
        `Vern text policy: PanGloss did not take the text policy for ${project}${r.error.reason ? ` (${r.error.reason})` : ""}: ${r.error.message}`,
      );
    }
  }
  return true;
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
  await writeFile(path, after, "utf8");
  return "written";
}
