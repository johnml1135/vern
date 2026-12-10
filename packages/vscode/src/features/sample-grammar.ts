import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as vscode from "vscode";
import { defaultProjectsFolder } from "../projects.ts";
import { installSample, parseSamplePin } from "../sample-grammar.ts";

const DOWNLOAD = "vern.sample.download";

/**
 * "Vern: Download sample grammar...": fetches the pinned sample from johnml1135/motif-sample-grammars into
 * extension storage or a folder the person picks (never a FieldWorks projects folder), checks its sha256, then
 * opens its LICENSE and SOURCES.yaml so the licence and provenance are seen. Offered from the Getting started
 * walkthrough. Nothing is bundled in the vsix.
 */
export function register(
  context: vscode.ExtensionContext,
  deps: { log(line: string): void },
): void {
  async function download(): Promise<void> {
    const pin = parseSamplePin(
      readFileSync(join(context.extensionPath, "dist", "vern-sample.pin.json"), "utf8"),
    );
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
    deps.log(`Vern sample: installed ${pin.tag} at ${result.dir}.`);
    // The licence and where the material came from are shown after the download, in tabs the person can read.
    for (const path of [result.licencePath, result.sourcesPath]) {
      await vscode.window.showTextDocument(vscode.Uri.file(path), {
        preview: false,
        preserveFocus: true,
      });
    }
    const open = "Open folder";
    const answer = await vscode.window.showInformationMessage(
      `Vern: installed the ${pin.lang} sample grammar (${pin.tag}) at ${result.dir}. Its LICENSE and SOURCES.yaml are open.`,
      open,
    );
    if (answer === open) {
      void vscode.commands.executeCommand("revealFileInOS", vscode.Uri.file(result.dir));
    }
  }

  context.subscriptions.push(vscode.commands.registerCommand(DOWNLOAD, download));
}
