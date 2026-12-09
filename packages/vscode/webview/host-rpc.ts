import { createRpcClient } from "@vern/ui";

declare function acquireVsCodeApi(): { postMessage(m: unknown): void };
const vscode = acquireVsCodeApi();

const listeners = new Set<(message: unknown) => void>();
window.addEventListener("message", (e: MessageEvent) => {
  for (const l of listeners) l(e.data);
});

/** Hears every message the extension host posts (rpc replies and pushes like `vern.changed`); returns the unsubscribe. */
export function onHostMessage(cb: (message: unknown) => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/** The one rpc client of a webview page. */
export const rpc = createRpcClient((m) => vscode.postMessage(m), onHostMessage);
