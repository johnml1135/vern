import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as vscode from "vscode";
import { parsePin, resolvePangloss } from "./pangloss-resolve.ts";

/** Prepares the pangloss binary behind a progress notification; a failure is shown here and returns undefined. */
export async function resolveBinary(context: vscode.ExtensionContext): Promise<string | undefined> {
  const cfg = vscode.workspace.getConfiguration("vern");
  const resolved = await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: "Vern: preparing PanGloss",
      cancellable: true,
    },
    (progress, token) => {
      let shown = 0;
      const abort = new AbortController();
      token.onCancellationRequested(() => abort.abort(new Error("cancelled")));
      return resolvePangloss({
        pin: parsePin(
          readFileSync(join(context.extensionPath, "dist", "pangloss.pin.json"), "utf8"),
        ),
        platform: process.platform,
        arch: process.arch,
        storageDir: context.globalStorageUri.fsPath,
        bundledDir: join(context.extensionPath, "dist", "bin"),
        override: cfg.get<string>("pangloss.path"),
        signal: abort.signal,
        onProgress: (got, total) => {
          const pct = total > 0 ? Math.floor((got / total) * 100) : 0;
          progress.report({ increment: pct - shown, message: `${pct}%` });
          shown = pct;
        },
      });
    },
  );
  if (resolved.kind !== "ready") {
    void vscode.window.showErrorMessage(`Vern: ${resolved.message}`);
    return undefined;
  }
  return resolved.path;
}
