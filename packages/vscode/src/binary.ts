import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as vscode from "vscode";
import type { Located } from "./pangloss-locator.ts";
import { detectLibc, parsePin, resolvePangloss } from "./pangloss-resolve.ts";

/** Prepares the pangloss binary behind a progress notification and says how it went; shows nothing on failure. */
export async function locateBinary(context: vscode.ExtensionContext): Promise<Located> {
  const cfg = vscode.workspace.getConfiguration("vern");
  const override = cfg.get<string>("pangloss.path");
  const resolved = await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: "Vern: preparing PanGloss",
      cancellable: true,
    },
    async (progress, token): Promise<Located> => {
      let shown = 0;
      const abort = new AbortController();
      token.onCancellationRequested(() => abort.abort(new Error("cancelled")));
      const r = await resolvePangloss({
        pin: parsePin(
          readFileSync(join(context.extensionPath, "dist", "pangloss.pin.json"), "utf8"),
        ),
        platform: process.platform,
        arch: process.arch,
        // The diagnostic report that tells musl from glibc costs ~100 ms of host time; a named binary needs no answer (#402).
        libc: process.platform === "linux" && !override ? detectLibc() : undefined,
        storageDir: context.globalStorageUri.fsPath,
        bundledDir: join(context.extensionPath, "dist", "bin"),
        override,
        signal: abort.signal,
        onProgress: (got, total) => {
          const pct = total > 0 ? Math.floor((got / total) * 100) : 0;
          progress.report({ increment: pct - shown, message: `${pct}%` });
          shown = pct;
        },
      });
      // A dismissed notification surfaces as a failed download; say what it was.
      return abort.signal.aborted && r.kind === "failed"
        ? { kind: "cancelled", message: "PanGloss preparation was cancelled." }
        : r;
    },
  );
  return resolved;
}

/** `locateBinary` for the engine: a failure is shown here and returns undefined. */
export async function resolveBinary(locate: () => Promise<Located>): Promise<string | undefined> {
  const resolved = await locate();
  if (resolved.kind !== "ready") {
    void vscode.window.showErrorMessage(`Vern: ${resolved.message}`);
    return undefined;
  }
  return resolved.path;
}

/** The PanGloss version this Vern ships (the pin's tag without the `v`), the oldest it works with. */
export function pinnedVersion(context: vscode.ExtensionContext): string {
  const pin = parsePin(
    readFileSync(join(context.extensionPath, "dist", "pangloss.pin.json"), "utf8"),
  );
  return pin.tag.replace(/^v/, "");
}
