import * as assert from "node:assert";
import type { WorkspaceHit } from "@vern/engine";
import * as vscode from "vscode";
import type { VernApi } from "../../src/extension.ts";

/**
 * A search settles its hits untraced; the Search page asks the host to trace the rows it shows (#284). Opens the
 * page and waits until `wordform`'s hit has its morph line, then returns that hit.
 */
export async function tracedHit(
  api: VernApi,
  wordform: string,
  ms = 60_000,
): Promise<WorkspaceHit> {
  await vscode.commands.executeCommand("vern.searchView.focus");
  const find = () => api.searchState().outcome?.hits.find((h) => h.wordform === wordform);
  const deadline = Date.now() + ms;
  while ((!find() || find()?.untraced) && Date.now() < deadline)
    await new Promise((r) => setTimeout(r, 100));
  const hit = find();
  assert.ok(hit && !hit.untraced, `${wordform} was traced for its row`);
  return hit;
}
