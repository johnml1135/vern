import * as vscode from "vscode";
import {
  generateWordReport,
  honouredTarget,
  type MorphemeSection,
  morphemeProgressText,
  morphemeSectionOf,
  type ReportScope,
  type ScanStamp,
  scopeLabel,
} from "../word-report.ts";
import type { Editors } from "./editors.ts";
import type { SearchFeature } from "./search.ts";
import type { WordsFeature } from "./words.ts";

export const WORD_REPORT_COMMAND = "vern.wordReport";

export interface WordReportDeps {
  editors: Editors;
  words: WordsFeature;
  search: SearchFeature;
  log(line: string): void;
}

/**
 * What the command takes from a caller (tests, other commands): a scope and a morpheme (an empty one skips the
 * section), or a Uri from the Explorer menu. Anything missing is asked.
 */
export type WordReportArgs =
  | vscode.Uri
  | {
      scope?: ReportScope;
      morpheme?: string;
    }
  | undefined;

export const SAVE_COUNTS_COMMAND = "vern.wordReport.saveCounts";

/** The saved counts start with a byte-order mark: Excel on Windows reads a TSV without one as ANSI and garbles Tamil. */
const withBom = (text: string): string => `\uFEFF${text}`;

const isUri = (a: unknown): a is vscode.Uri => a instanceof vscode.Uri;

async function scopeOfUri(uri: vscode.Uri): Promise<ReportScope> {
  const stat = await vscode.workspace.fs.stat(uri);
  return stat.type & vscode.FileType.Directory
    ? { kind: "folder", fsPath: uri.fsPath }
    : { kind: "file", fsPath: uri.fsPath };
}

/** Asks for a scope: the whole workspace, the active file or a folder. Undefined when dismissed. */
async function askScope(editors: Editors): Promise<ReportScope | undefined> {
  const active = editors.active()?.document.uri;
  const items: (vscode.QuickPickItem & { pick: "workspace" | "file" | "folder" })[] = [
    { label: "Workspace", description: "every text file", pick: "workspace" },
    ...(active?.scheme === "file"
      ? [
          {
            label: "Active file",
            description: vscode.workspace.asRelativePath(active),
            pick: "file" as const,
          },
        ]
      : []),
    { label: "Folder...", pick: "folder" },
  ];
  const chosen = await vscode.window.showQuickPick(items, { title: "Vern: Word Report, scope" });
  if (!chosen) return undefined;
  if (chosen.pick === "workspace") return { kind: "workspace" };
  if (chosen.pick === "file" && active) return { kind: "file", fsPath: active.fsPath };
  const picked = await vscode.window.showOpenDialog({
    canSelectFolders: true,
    canSelectFiles: false,
    canSelectMany: false,
    title: "Vern: Word Report, folder",
  });
  return picked?.[0] ? { kind: "folder", fsPath: picked[0].fsPath } : undefined;
}

/** `vern.wordReport` (#25): the Words pipeline over a scope, written as an untitled Markdown document. */
export function register(context: vscode.ExtensionContext, deps: WordReportDeps): void {
  /** The full counts of the last report, for the Save command. */
  let lastCounts: string | undefined;

  /** Asks where to save the counts and writes them; undefined when dismissed. */
  async function saveCounts(counts: string, given?: vscode.Uri): Promise<vscode.Uri | undefined> {
    const folder = vscode.workspace.workspaceFolders?.[0]?.uri;
    const target =
      given ??
      (await vscode.window.showSaveDialog({
        title: "Vern: save the word report's full counts as TSV",
        filters: { TSV: ["tsv"] },
        ...(folder ? { defaultUri: vscode.Uri.joinPath(folder, "vern-word-counts.tsv") } : {}),
      }));
    if (!target) return undefined;
    await vscode.workspace.fs.writeFile(target, new TextEncoder().encode(withBom(counts)));
    return target;
  }

  context.subscriptions.push(
    vscode.commands.registerCommand(SAVE_COUNTS_COMMAND, async (arg?: { target?: vscode.Uri }) => {
      if (lastCounts === undefined) {
        void vscode.window.showInformationMessage("Vern: make a word report first.");
        return undefined;
      }
      return saveCounts(
        lastCounts,
        honouredTarget(context.extensionMode === vscode.ExtensionMode.Test, arg?.target),
      );
    }),
    vscode.commands.registerCommand(
      WORD_REPORT_COMMAND,
      async (arg?: WordReportArgs): Promise<string | undefined> => {
        const given = arg && !isUri(arg) ? arg : undefined;
        const scope =
          given?.scope ?? (isUri(arg) ? await scopeOfUri(arg) : await askScope(deps.editors));
        if (!scope) return undefined;
        const morpheme =
          given?.morpheme ??
          (await vscode.window.showInputBox({
            title: "Vern: Word Report, morpheme (optional)",
            prompt:
              "A morpheme, gloss or category for a 'words with this morpheme' section (the Search view's query). Leave empty to skip it.",
          }));
        if (morpheme === undefined) return undefined;

        const result = await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: `Vern: word report, ${scopeLabel(scope, (p) => vscode.workspace.asRelativePath(p))}`,
            cancellable: true,
          },
          async (progress, token) => {
            const abort = new AbortController();
            const stamp: ScanStamp = {};
            token.onCancellationRequested(() => abort.abort());
            let last = 0;
            const section: MorphemeSection | undefined =
              morpheme.trim() === ""
                ? undefined
                : {
                    query: morpheme.trim(),
                    async run(signal, onProgress) {
                      progress.report({ message: "Searching for the morpheme..." });
                      const scoped = await deps.words.filesIn(scope, signal);
                      if (!scoped)
                        return {
                          ok: false,
                          error: { code: "no_project", message: "pick a FieldWorks project first" },
                        };
                      const r = await deps.search.morphemeWords(
                        morpheme,
                        scoped.files,
                        scoped.uris,
                        signal,
                        onProgress,
                      );
                      return r.ok ? { ok: true, value: morphemeSectionOf(r.value) } : r;
                    },
                  };
            return generateWordReport({
              scope: scopeLabel(scope, (p) => vscode.workspace.asRelativePath(p)),
              signal: abort.signal,
              generated: new Date().toISOString(),
              stamp,
              stale: (st) => deps.words.scanStale(st),
              controllerFor: (changed) => deps.words.reportController(scope, changed, stamp),
              provenance: () => deps.words.provenance(),
              ...(section ? { morpheme: section } : {}),
              onMorphemeProgress: (p) => progress.report({ message: morphemeProgressText(p) }),
              onProgress(view) {
                if (view.status === "scanning") {
                  progress.report({ message: "Reading files..." });
                  return;
                }
                if (view.toCheck === 0) return;
                const pct = Math.floor((view.checked / view.toCheck) * 100);
                progress.report({
                  message: `Checking words, ${view.checked} of ${view.toCheck}`,
                  increment: pct - last,
                });
                last = pct;
              },
            });
          },
        );
        if (!result.ok) {
          if (result.error.code === "cancelled") return undefined;
          deps.log(`Vern word report: ${result.error.message}`);
          void vscode.window.showErrorMessage(`Vern word report: ${result.error.message}`);
          return undefined;
        }
        const { markdown, countsTsv } = result.value;
        lastCounts = countsTsv;
        const doc = await vscode.workspace.openTextDocument({
          language: "markdown",
          content: markdown,
        });
        await vscode.window.showTextDocument(doc, { preview: false });
        // Offered, never awaited: the report is already open and the command is done.
        void vscode.window
          .showInformationMessage(
            "Vern word report: the report lists the first words of its long lists; the full counts of every word can be saved as TSV.",
            "Save counts as TSV",
          )
          .then((choice) => (choice ? saveCounts(countsTsv) : undefined));
        return markdown;
      },
    ),
  );
}
