import { type Rewrite, rewriterOf } from "@vern/extract";
import * as vscode from "vscode";
import { plural } from "../format.ts";
import { type FixPlan, isFieldWorksData, stillTheWord } from "../words-fix.ts";

/** A place that was offered: where, and the line it is on, for the preview. */
interface SiteItem extends vscode.QuickPickItem {
  uri: vscode.Uri;
  range: vscode.Range;
  doc: vscode.TextDocument;
  /** A letter there is saved as a code (#685): what to write is worked out in the file. */
  coded: boolean;
}

/** A new `Rewrite` of `doc` as it is now; undefined where the format takes none. */
const rewriteOf = (doc: vscode.TextDocument): Rewrite | undefined =>
  rewriterOf({ path: doc.uri.fsPath, text: doc.getText(), languageId: doc.languageId })?.();

const rangeOf = (doc: vscode.TextDocument, r: vscode.Range) =>
  [doc.offsetAt(r.start), doc.offsetAt(r.end)] as const;

export interface FixOutcome {
  /** Places changed, and the files they are in. */
  changed: number;
  files: number;
  /** Places left alone: the text there is no longer the word, the file has unsaved edits, or it is FieldWorks data. */
  skipped: number;
  /** The person closed the preview, or unticked every place. */
  cancelled: boolean;
}

const lineOf = (doc: vscode.TextDocument, line: number): string => doc.lineAt(line).text.trim();
const clip = (s: string, n = 90): string => (s.length > n ? `${s.slice(0, n - 1)}\u2026` : s);

/**
 * Shows each place the fix would change (file, line and column, and the line, ticked), then changes the ticked ones in one
 * `WorkspaceEdit`, as VS Code's own refactors do: the files are left unsaved, so Undo works in every one of them and the
 * person saves when satisfied. A file with unsaved edits, or whose text at the place is no longer the word, is left alone and
 * counted, both before the preview and again after it (the person may have typed while it was open). `pick` is the preview
 * (tests replace it).
 */
export async function applyScriptFix(
  plan: FixPlan,
  uriOf: (path: string) => vscode.Uri | undefined,
  pick: (
    items: SiteItem[],
    options: vscode.QuickPickOptions & { canPickMany: true },
  ) => Thenable<readonly SiteItem[] | undefined> = (items, options) =>
    vscode.window.showQuickPick(items, options),
): Promise<FixOutcome> {
  const offered: SiteItem[] = [];
  let skipped = 0;
  for (const s of plan.sites) {
    const uri = uriOf(s.path);
    if (!uri || isFieldWorksData(uri.fsPath)) {
      skipped++;
      continue;
    }
    const doc = await vscode.workspace.openTextDocument(uri);
    const range = new vscode.Range(s.line, s.column, s.line, s.column + (s.end - s.start));
    if (doc.isDirty || s.line >= doc.lineCount) {
      skipped++;
      continue;
    }
    const coded = !stillTheWord(doc.getText(range), plan.word);
    if (coded && rewriteOf(doc)?.(rangeOf(doc, range), plan.word, plan.replacement) === undefined) {
      skipped++;
      continue;
    }
    const base = uri.path.slice(uri.path.lastIndexOf("/") + 1);
    offered.push({
      label: `${base}:${s.line + 1}:${s.column + 1}`,
      description: clip(lineOf(doc, s.line)),
      picked: true,
      uri,
      range,
      doc,
      coded,
    });
  }
  if (offered.length === 0) return { changed: 0, files: 0, skipped, cancelled: false };
  const files = new Set(offered.map((o) => o.uri.toString())).size;
  const more =
    plan.unlisted > 0
      ? ` ${plural(plan.unlisted, "more place")} not listed: run it again after the view reads again.`
      : "";
  const chosen = await pick(offered, {
    canPickMany: true,
    title: `Replace \u201c${plan.word}\u201d with \u201c${plan.replacement}\u201d${plan.changesText ? `: ${plan.changesText}` : ""}`,
    placeHolder: `${plural(offered.length, "place")} in ${plural(files, "file")}. Untick a place to keep it, Enter to change the rest.${more}`,
    matchOnDescription: true,
  });
  if (!chosen || chosen.length === 0) return { changed: 0, files: 0, skipped, cancelled: true };
  // Typing or a change on disk while the preview was open: only a place still clean and still the word is changed.
  // The places of one file are written in file order, each read back with those before it.
  const rewrites = new Map<vscode.TextDocument, Rewrite | undefined>();
  const live: { uri: vscode.Uri; range: vscode.Range; doc: vscode.TextDocument; to: string }[] = [];
  for (const c of chosen) {
    let to: string | undefined;
    if (!c.doc.isDirty && c.range.end.line < c.doc.lineCount) {
      if (!rewrites.has(c.doc))
        rewrites.set(
          c.doc,
          chosen.some((o) => o.doc === c.doc && o.coded) ? rewriteOf(c.doc) : undefined,
        );
      const write = rewrites.get(c.doc);
      to =
        write?.(rangeOf(c.doc, c.range), plan.word, plan.replacement) ??
        (stillTheWord(c.doc.getText(c.range), plan.word) ? plan.replacement : undefined);
    }
    if (to === undefined) skipped++;
    else live.push({ uri: c.uri, range: c.range, doc: c.doc, to });
  }
  if (live.length === 0) return { changed: 0, files: 0, skipped, cancelled: false };
  const edit = new vscode.WorkspaceEdit();
  for (const c of live)
    edit.replace(c.uri, c.range, c.to, {
      label: `Fix ${plan.word}`,
      needsConfirmation: false,
    });
  const ok = await vscode.workspace.applyEdit(edit);
  if (!ok) return { changed: 0, files: 0, skipped: skipped + live.length, cancelled: false };
  return {
    changed: live.length,
    files: new Set(live.map((c) => c.doc)).size,
    skipped,
    cancelled: false,
  };
}
