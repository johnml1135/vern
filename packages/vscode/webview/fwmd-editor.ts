// The live-preview editor page (spike #237): CodeMirror 6 in a custom text editor's webview. The document lives in
// the extension host; this page edits a replica and syncs through the host's DocAuthority.
import { createFwmdEditor, type HostToWeb, type WebToHost } from "@vern/fwmd-live";
import "@vern/fwmd-live/live.css";

declare function acquireVsCodeApi(): { postMessage(m: unknown): void };
const vscode = acquireVsCodeApi();
const root = document.getElementById("root");
if (root) {
  const editor = createFwmdEditor(root, (m: WebToHost) => vscode.postMessage(m));
  window.addEventListener("message", (e: MessageEvent<HostToWeb>) => editor.receive(e.data));
  // The browser harness reads and drives the editor through this; VS Code never sets the flag.
  if ((window as { __FWMD_DEBUG__?: boolean }).__FWMD_DEBUG__)
    (window as { __fwmd?: unknown }).__fwmd = editor;
}
