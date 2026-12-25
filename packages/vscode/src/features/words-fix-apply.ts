import type { Occurrence } from "@vern/engine";
import {
  needsWriter,
  stringSource,
  type WordWriter,
  wordWriter,
  writableOutline,
} from "@vern/extract";
import * as vscode from "vscode";
import { plural } from "../format.ts";
import {
  type FixPlan,
  fileHeaderCount,
  filesNeedingRescan,
  groupSitesByFile,
  isFieldWorksData,
  reconcilePreviewSelection,
  stillTheWord,
} from "../words-fix.ts";

/** A file header row in a multi-file preview so a whole file can be ticked or unticked at once (#561). */
interface FileHeaderItem extends vscode.QuickPickItem {
  isFileHeader: true;
  filePath: string;
}

/** A place that was offered: where, and the line it is on, for the preview. */
interface SiteItem extends vscode.QuickPickItem {
  isFileHeader?: undefined;
  filePath: string;
  uri: vscode.Uri;
  range: vscode.Range;
  doc: vscode.TextDocument;
}

export type PreviewItem = FileHeaderItem | SiteItem;

const isSiteItem = (item: PreviewItem): item is SiteItem => !item.isFileHeader;

/** Writes over words that are not their file text (#685, #686) in `doc` as it is now; undefined where the format takes none. */
function writerOf(doc: vscode.TextDocument): WordWriter | undefined {
  const text = doc.getText();
  const outline = writableOutline(doc.uri.fsPath, doc.languageId, text);
  return outline && wordWriter(stringSource(text), outline);
}

/**
 * What to write at each place of one preview: the word as planned, or for a word with a code or marker inside what its
 * file takes. A file is scanned once, and only if it has such a place.
 */
function planner(plan: FixPlan) {
  const writers = new Map<vscode.TextDocument, WordWriter | undefined>();
  return (doc: vscode.TextDocument, range: vscode.Range): string | undefined => {
    const shown = doc.getText(range);
    if (stillTheWord(shown, plan.word)) return plan.replacement;
    if (!needsWriter(shown)) return undefined;
    if (!writers.has(doc)) writers.set(doc, writerOf(doc));
    const at = [doc.offsetAt(range.start), doc.offsetAt(range.end)] as const;
    return writers.get(doc)?.write(at, plan.word, plan.replacement);
  };
}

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
const baseName = (path: string): string => {
  const i = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return i >= 0 ? path.slice(i + 1) : path;
};

export interface RescanResult {
  /** All occurrences found for the target word in the files listed in `scanned`. */
  occurrences: Occurrence[];
  /** Relative paths actually read and rescanned without omission or error. */
  scanned: ReadonlySet<string>;
}

/**
 * Opens a `QuickPick` with live parent-child selection so ticking/unticking a file header toggles all places in that
 * file at once, and toggling individual places updates the header's checkbox and count (#561).
 */
function pickWithGrouping(
  items: PreviewItem[],
  options: vscode.QuickPickOptions & { canPickMany: true },
): Promise<readonly PreviewItem[] | undefined> {
  const qp = vscode.window.createQuickPick<PreviewItem>();
  qp.canSelectMany = true;
  qp.keepScrollPosition = true;
  qp.title = options.title;
  qp.placeholder = options.placeHolder;
  qp.matchOnDescription = true;
  qp.matchOnDetail = true;
  qp.items = items;
  qp.selectedItems = items;

  const byFile = new Map<string, { header?: FileHeaderItem; children: SiteItem[] }>();
  for (const item of items) {
    let g = byFile.get(item.filePath);
    if (!g) {
      g = { children: [] };
      byFile.set(item.filePath, g);
    }
    if (item.isFileHeader) g.header = item;
    else g.children.push(item);
  }

  let prevSelected: PreviewItem[] = items;
  let updating = false;
  let accepted = false;

  return new Promise((resolve) => {
    qp.onDidChangeSelection((selected) => {
      if (updating) return;
      const synced = reconcilePreviewSelection(items, prevSelected, selected);
      prevSelected = synced;
      let descriptionsChanged = false;
      const selectedSet = new Set(synced);
      for (const g of byFile.values()) {
        if (!g.header) continue;
        const count = g.children.filter((c) => selectedSet.has(c)).length;
        const desc = fileHeaderCount(count, g.children.length);
        if (g.header.description !== desc) {
          g.header.description = desc;
          descriptionsChanged = true;
        }
      }
      const selectionChanged =
        synced.length !== selected.length || synced.some((item, i) => item !== selected[i]);
      if (descriptionsChanged || selectionChanged) {
        updating = true;
        if (descriptionsChanged) qp.items = [...items];
        qp.selectedItems = synced;
        updating = false;
      }
    });
    qp.onDidAccept(() => {
      accepted = true;
      qp.hide();
    });
    qp.onDidHide(() => {
      qp.dispose();
      resolve(accepted ? prevSelected : undefined);
    });
    qp.show();
  });
}

/**
 * Shows each place the fix would change, grouped by file so a whole file can be ticked or unticked at once (#561),
 * then changes the ticked ones in one `WorkspaceEdit`, as VS Code's own refactors do: the files are left unsaved, so Undo
 * works in every one of them and the person saves when satisfied. When a word has more occurrences than the scan's
 * 100-place cap and `rescan` is provided, the files with unlisted places are rescanned on demand so every place is
 * covered in one pass (#561). A file with unsaved edits, or whose text at the place is no longer the word, is left alone
 * and counted, both before the preview and again after it (the person may have typed while it was open).
 */
export async function applyScriptFix(
  plan: FixPlan,
  uriOf: (path: string) => vscode.Uri | undefined,
  pick: (
    items: PreviewItem[],
    options: vscode.QuickPickOptions & { canPickMany: true },
  ) => Thenable<readonly PreviewItem[] | undefined> = pickWithGrouping,
  rescan?: (paths: readonly string[]) => Promise<RescanResult | undefined>,
): Promise<FixOutcome> {
  let sites = plan.sites;
  let unlisted = plan.unlisted;
  if (unlisted > 0 && rescan) {
    const missing = filesNeedingRescan(plan);
    if (missing.length > 0) {
      const rescanned = await rescan(missing);
      if (rescanned !== undefined) {
        // Replace sites only for paths that were genuinely rescanned without omission/error; keep existing kept
        // sites and their unlisted count for any path that could not be rescanned (#561).
        const replaced = new Set(missing.filter((p) => rescanned.scanned.has(p)));
        if (replaced.size > 0) {
          const kept = plan.sites.filter((s) => !replaced.has(s.path));
          sites = [...kept, ...rescanned.occurrences.filter((s) => replaced.has(s.path))].sort(
            (a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0) || a.start - b.start,
          );
          unlisted = missing
            .filter((p) => !replaced.has(p))
            .reduce((sum, p) => {
              const expected = plan.perFile?.get(p) ?? 0;
              const keptCount = plan.sites.filter((s) => s.path === p).length;
              return sum + Math.max(0, expected - keptCount);
            }, 0);
        }
      }
    }
  }
  const offeredSites: SiteItem[] = [];
  const textFor = planner(plan);
  let skipped = 0;
  for (const s of sites) {
    const uri = uriOf(s.path);
    if (!uri || isFieldWorksData(uri.fsPath)) {
      skipped++;
      continue;
    }
    const doc = await vscode.workspace.openTextDocument(uri);
    const range = new vscode.Range(s.line, s.column, s.line, s.column + (s.end - s.start));
    if (doc.isDirty || s.line >= doc.lineCount || textFor(doc, range) === undefined) {
      skipped++;
      continue;
    }
    const base = baseName(uri.path);
    offeredSites.push({
      label: `${base}:${s.line + 1}:${s.column + 1}`,
      description: clip(lineOf(doc, s.line)),
      picked: true,
      filePath: s.path,
      uri,
      range,
      doc,
    });
  }
  if (offeredSites.length === 0) return { changed: 0, files: 0, skipped, cancelled: false };
  const grouped = groupSitesByFile(offeredSites.map((item) => ({ path: item.filePath, item })));
  const files = grouped.length;
  const previewItems: PreviewItem[] =
    files > 1
      ? grouped.flatMap((g) => {
          const base = baseName(g.path);
          const header: FileHeaderItem = {
            label: `$(file) ${base}`,
            description: fileHeaderCount(g.sites.length, g.sites.length),
            ...(g.path !== base ? { detail: g.path } : {}),
            picked: true,
            isFileHeader: true,
            filePath: g.path,
          };
          return [header, ...g.sites.map((s) => s.item)];
        })
      : offeredSites;
  const more =
    unlisted > 0
      ? ` ${plural(unlisted, "more place")} not listed: run it again after the view reads again.`
      : "";
  const chosen = await pick(previewItems, {
    canPickMany: true,
    title: `Replace \u201c${plan.word}\u201d with \u201c${plan.replacement}\u201d${plan.changesText ? `: ${plan.changesText}` : ""}`,
    placeHolder: `${plural(offeredSites.length, "place")} in ${plural(files, "file")}. ${files > 1 ? "Untick a file or place to keep it" : "Untick a place to keep it"}, Enter to change the rest.${more}`,
    matchOnDescription: true,
  });
  const chosenSites = chosen?.filter(isSiteItem) ?? [];
  if (!chosen || chosenSites.length === 0)
    return { changed: 0, files: 0, skipped, cancelled: true };
  // Typing or a change on disk while the preview was open: only a place still clean and still the word is changed.
  const nowFor = planner(plan);
  const live = chosenSites.flatMap((c) => {
    const to =
      !c.doc.isDirty && c.range.end.line < c.doc.lineCount ? nowFor(c.doc, c.range) : undefined;
    return to === undefined ? [] : [{ ...c, to }];
  });
  skipped += chosenSites.length - live.length;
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
    files: new Set(live.map((c) => c.uri.toString())).size,
    skipped,
    cancelled: false,
  };
}
