import { OfficeRefused, readSource } from "@vern/extract";
import * as vscode from "vscode";
import { DRAFT_SCHEME, DraftReads, ignoredText, isDraftView } from "../draft-view.ts";

export const SHOW_DRAFT_COMMAND = "vern.draft.show";
export const OPEN_DRAFT_EXTERNAL_COMMAND = "vern.draft.openExternal";
export const COPY_SUGGESTION_COMMAND = "vern.draft.copySuggestion";

/** How long the draft must rest after a change on disk before the view is read again (Word saves in bursts). */
const REREAD_MS = 250;

export interface DraftsFeature {
  reads: DraftReads;
  /** The status bar line about ignored languages, for the integration test; empty when hidden. */
  ignoredStatus(): string;
}

/** The view uri of a draft file, and the file of a view. */
export const viewOf = (file: vscode.Uri): vscode.Uri => file.with({ scheme: DRAFT_SCHEME });
export const fileOf = (view: vscode.Uri): vscode.Uri => view.with({ scheme: "file" });

const baseName = (uri: vscode.Uri) => uri.path.slice(uri.path.lastIndexOf("/") + 1);

/**
 * Word and LibreOffice drafts as read-only text in the editor (#405, #407, #408). The provider reads the file's
 * bytes (never writes them) and gives its paragraphs as lines; a watcher on the file asks for a new read when it
 * changes on disk. Spell check, hover and the analysis panel see the view as a text document.
 */
export function register(
  context: vscode.ExtensionContext,
  deps: { log(line: string): void },
): DraftsFeature {
  const reads = new DraftReads();
  const changed = new vscode.EventEmitter<vscode.Uri>();
  context.subscriptions.push(changed);
  const watching = new Map<string, { watcher: vscode.FileSystemWatcher; timer?: NodeJS.Timeout }>();

  function watch(view: vscode.Uri): void {
    const key = view.toString();
    if (watching.has(key)) return;
    const file = fileOf(view);
    const watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(vscode.Uri.joinPath(file, ".."), baseName(file)),
    );
    const entry: { watcher: vscode.FileSystemWatcher; timer?: NodeJS.Timeout } = { watcher };
    const later = () => {
      if (entry.timer) clearTimeout(entry.timer);
      entry.timer = setTimeout(() => changed.fire(view), REREAD_MS);
    };
    watcher.onDidChange(later);
    watcher.onDidCreate(later);
    watcher.onDidDelete(later);
    watching.set(key, entry);
  }

  // The runs whose declared language was not followed (it contradicts their script) are said on the status bar while
  // the draft's view is the active editor.
  const ignoredItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 90);
  ignoredItem.name = "Vern draft languages";
  let shownText = "";
  function showIgnored(): void {
    const uri = vscode.window.activeTextEditor?.document.uri;
    const text =
      uri && isDraftView(uri) ? ignoredText(reads.get(uri.toString())?.ignored) : undefined;
    shownText = text ?? "";
    if (text) {
      ignoredItem.text = `$(info) ${text}`;
      ignoredItem.tooltip =
        "The draft marks this text with a language its letters are not written in (Word's default proofing language is often English). Vern checks it as your project's language instead. Set the proofing language in Word to change that.";
      ignoredItem.show();
    } else ignoredItem.hide();
  }
  context.subscriptions.push(ignoredItem, vscode.window.onDidChangeActiveTextEditor(showIgnored));

  const provider: vscode.TextDocumentContentProvider = {
    onDidChange: changed.event,
    async provideTextDocumentContent(view) {
      watch(view);
      const key = view.toString();
      try {
        const read = await readSource(
          fileOf(view).fsPath,
          await vscode.workspace.fs.readFile(fileOf(view)),
        );
        reads.set(key, {
          text: read.text,
          languageRuns: read.languageRuns ?? [],
          ...(read.languagesIgnored ? { ignored: read.languagesIgnored } : {}),
        });
        showIgnored();
        return read.text;
      } catch (e) {
        const reason =
          e instanceof OfficeRefused ? e.message : "the file is gone or cannot be read";
        deps.log(`Vern: ${baseName(view)} is not shown: ${reason}`);
        const text = `Vern cannot show ${baseName(view)}: ${reason}.`;
        reads.set(key, { text, languageRuns: [], refused: true });
        return text;
      }
    },
  };
  context.subscriptions.push(
    vscode.workspace.registerTextDocumentContentProvider(DRAFT_SCHEME, provider),
    vscode.workspace.onDidCloseTextDocument((doc) => {
      if (!isDraftView(doc.uri)) return;
      const key = doc.uri.toString();
      const w = watching.get(key);
      if (w?.timer) clearTimeout(w.timer);
      w?.watcher.dispose();
      watching.delete(key);
      reads.delete(key);
      showIgnored();
    }),
    {
      dispose() {
        for (const w of watching.values()) {
          if (w.timer) clearTimeout(w.timer);
          w.watcher.dispose();
        }
        watching.clear();
      },
    },
  );

  /** The draft file a command was given: its uri, a view's uri, or the active editor's draft. */
  const target = (arg: unknown): vscode.Uri | undefined => {
    const uri = arg instanceof vscode.Uri ? arg : vscode.window.activeTextEditor?.document.uri;
    return uri ? (isDraftView(uri) ? fileOf(uri) : uri) : undefined;
  };

  context.subscriptions.push(
    vscode.commands.registerCommand(SHOW_DRAFT_COMMAND, async (arg?: unknown) => {
      const file = target(arg);
      if (file) await vscode.window.showTextDocument(viewOf(file), { preview: false });
    }),
    vscode.commands.registerCommand(OPEN_DRAFT_EXTERNAL_COMMAND, async (arg?: unknown) => {
      const file = target(arg);
      if (!file) return;
      // The program the system uses for the file: it cannot be told a paragraph, so the cursor is not moved there.
      void vscode.window.showInformationMessage(
        `Vern: opening ${baseName(file)} in your word processor. It opens at the top: Vern cannot move your cursor there.`,
      );
      await vscode.env.openExternal(file);
    }),
    vscode.commands.registerCommand(COPY_SUGGESTION_COMMAND, async (text: string) => {
      await vscode.env.clipboard.writeText(text);
      void vscode.window.setStatusBarMessage(
        `Vern: copied "${text}". Paste it in your draft.`,
        4000,
      );
    }),
  );
  return { reads, ignoredStatus: () => shownText };
}
