import * as vscode from "vscode";
import {
  generateWordReport,
  type MorphemeSection,
  type ReportScope,
  scopeLabel,
} from "../word-report.ts";
import type { SearchFeature } from "./search.ts";
import type { WordsFeature } from "./words.ts";

export const WORD_REPORT_COMMAND = "vern.wordReport";

export interface WordReportDeps {
  words: WordsFeature;
  search: SearchFeature;
  log(line: string): void;
}

/**
 * What the command takes from a caller (tests, other commands): a scope and a morpheme (an empty one skips the
 * section), or a Uri from the Explorer menu. Anything missing is asked.
 */
export type WordReportArgs = vscode.Uri | { scope?: ReportScope; morpheme?: string } | undefined;

const isUri = (a: unknown): a is vscode.Uri => a instanceof vscode.Uri;

async function scopeOfUri(uri: vscode.Uri): Promise<ReportScope> {
  const stat = await vscode.workspace.fs.stat(uri);
  return stat.type & vscode.FileType.Directory
    ? { kind: "folder", fsPath: uri.fsPath }
    : { kind: "file", fsPath: uri.fsPath };
}

/** Asks for a scope: the whole workspace, the active file or a folder. Undefined when dismissed. */
async function askScope(): Promise<ReportScope | undefined> {
  const active = vscode.window.activeTextEditor?.document.uri;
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
  context.subscriptions.push(
    vscode.commands.registerCommand(
      WORD_REPORT_COMMAND,
      async (arg?: WordReportArgs): Promise<string | undefined> => {
        const given = arg && !isUri(arg) ? arg : undefined;
        const scope = given?.scope ?? (isUri(arg) ? await scopeOfUri(arg) : await askScope());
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
            token.onCancellationRequested(() => abort.abort());
            const read = await deps.words.readScope(scope, abort.signal);
            if (!read)
              return {
                ok: false as const,
                error: { code: "no_project", message: "pick a FieldWorks project first" },
              };
            let last = 0;
            const section: MorphemeSection | undefined =
              morpheme.trim() === ""
                ? undefined
                : {
                    query: morpheme.trim(),
                    async run(signal) {
                      progress.report({ message: "Searching for the morpheme..." });
                      const r = await deps.search.morphemeWords(
                        morpheme,
                        read.files,
                        read.uris,
                        signal,
                      );
                      if (!r.ok) return r;
                      return {
                        ok: true,
                        value: {
                          confirmed: r.value.hits
                            .filter((h) => h.answer === "confirmed")
                            .map((h) => ({ word: h.wordform, count: h.occurrenceCount })),
                          maybe: r.value.hits.filter((h) => h.answer === "maybe").length,
                        },
                      };
                    },
                  };
            return generateWordReport({
              scope: scopeLabel(scope, (p) => vscode.workspace.asRelativePath(p)),
              signal: abort.signal,
              generated: new Date().toISOString(),
              controllerFor: (changed) => deps.words.controllerFor(read, changed),
              ...(section ? { morpheme: section } : {}),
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
        const doc = await vscode.workspace.openTextDocument({
          language: "markdown",
          content: result.value,
        });
        await vscode.window.showTextDocument(doc, { preview: false });
        return result.value;
      },
    ),
  );
}
