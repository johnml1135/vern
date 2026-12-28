import { join } from "node:path";
import * as vscode from "vscode";
import { defaultProjectsFolder } from "../projects.ts";
import { installSample, readSamplePin, SAMPLE_ROOTS_KEY } from "../sample-grammar.ts";
import { offerSample, type SampleUi } from "../sample-onboarding.ts";

const DOWNLOAD = "vern.sample.download";

const sampleUi: SampleUi = {
  offer: (message, ...buttons) =>
    Promise.resolve(vscode.window.showInformationMessage(message, ...buttons)),
  // `{ path }` skips the QuickPick; a refused project has already said why.
  pickProject: async (path) =>
    (await vscode.commands.executeCommand<string | undefined>("vern.pickProject", { path })) ??
    undefined,
  openFile: async (path) => {
    await vscode.window.showTextDocument(vscode.Uri.file(path), { preview: false });
  },
  openUntitled: async (content) => {
    // plaintext is in the default `vern.analysis.documentSelector`, so the text gets Vern's checks.
    const doc = await vscode.workspace.openTextDocument({ content, language: "plaintext" });
    await vscode.window.showTextDocument(doc, { preview: false });
  },
  revealFolder: async (path) => {
    await vscode.commands.executeCommand("revealFileInOS", vscode.Uri.file(path));
  },
};

/**
 * "Vern: Download sample grammar...": fetches the pinned sample from johnml1135/pangloss-public-grammars into
 * extension storage or a folder the person picks (never a FieldWorks projects folder), checks its sha256, then
 * opens its LICENSE and SOURCES.yaml so the licence and provenance are seen, then offers to use the sample's
 * project and open a text to try (`offerSample`). Offered from the Getting started walkthrough. Nothing is
 * bundled in the vsix.
 */
export function register(
  context: vscode.ExtensionContext,
  deps: { log(line: string): void },
): void {
  async function download(): Promise<void> {
    const read = readSamplePin(join(context.extensionPath, "dist"));
    if (read.kind === "error") {
      deps.log(`Vern sample: ${read.message}`);
      void vscode.window.showErrorMessage(`Vern: sample grammar unavailable: ${read.message}`);
      return;
    }
    const pin = read.pin;
    if (pin.status !== "pinned") {
      void vscode.window.showInformationMessage(`Vern: ${pin.reason}.`);
      return;
    }
    const storage = join(context.globalStorageUri.fsPath, "samples");
    const here = "Extension storage";
    const choose = "Choose a folder…";
    const where = await vscode.window.showQuickPick([here, choose], {
      title: `Download the ${pin.lang} sample grammar (${pin.tag})`,
      placeHolder: "Where to put it (never your FieldWorks projects folder)",
    });
    if (!where) return;
    let destDir = storage;
    if (where === choose) {
      const picked = await vscode.window.showOpenDialog({
        canSelectFiles: false,
        canSelectFolders: true,
        canSelectMany: false,
        openLabel: "Download here",
      });
      if (!picked?.[0]) return;
      destDir = picked[0].fsPath;
    }
    const cfg = vscode.workspace.getConfiguration("vern");
    const result = await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: `Vern: downloading the ${pin.lang} sample grammar`,
        cancellable: true,
      },
      (progress, token) => {
        const abort = new AbortController();
        token.onCancellationRequested(() => abort.abort(new Error("cancelled")));
        let shown = 0;
        return installSample({
          pin,
          destDir,
          fieldWorksFolders: [
            cfg.get<string>("projectsFolder") ?? "",
            defaultProjectsFolder(process.platform, process.env),
          ],
          signal: abort.signal,
          onProgress: (got, total) => {
            const pct = total > 0 ? Math.floor((got / total) * 100) : 0;
            progress.report({ increment: pct - shown, message: `${pct}%` });
            shown = pct;
          },
        });
      },
    );
    if (result.kind !== "installed") {
      deps.log(`Vern sample: not installed: ${result.message}`);
      void vscode.window.showErrorMessage(`Vern: sample grammar not installed: ${result.message}`);
      return;
    }
    if (destDir !== storage) {
      // Extension state: a sample put in a folder of the person's choice stays in Pick FieldWorks Project (#296).
      const known = context.globalState.get<string[]>(SAMPLE_ROOTS_KEY) ?? [];
      if (!known.includes(destDir))
        await context.globalState.update(SAMPLE_ROOTS_KEY, [...known, destDir]);
    }
    deps.log(`Vern sample: installed ${pin.tag} at ${result.dir}.`);
    // The licence and where the material came from are shown after the download, in tabs the person can read.
    for (const path of [result.licencePath, result.sourcesPath]) {
      await vscode.window.showTextDocument(vscode.Uri.file(path), {
        preview: false,
        preserveFocus: true,
      });
    }
    await offerSample({ dir: result.dir, lang: pin.lang, tag: pin.tag }, sampleUi, deps.log);
  }

  // The walkthrough shows the download step only when this build pins a sample.
  const pinned = readSamplePin(join(context.extensionPath, "dist"));
  void vscode.commands.executeCommand(
    "setContext",
    "vern.samplePinned",
    pinned.kind === "ok" && pinned.pin.status === "pinned",
  );
  context.subscriptions.push(vscode.commands.registerCommand(DOWNLOAD, download));
}
