// The live-preview editor page (#237): CodeMirror 6 in a custom text editor's webview. The document lives in the
// extension host; this page edits a replica and syncs through the host's DocAuthority.
import { createFwmdEditor, type HostToWeb, type WebToHost } from "@vern/fwmd-live";
import "@vern/fwmd-live/live.css";

declare function acquireVsCodeApi(): { postMessage(m: unknown): void };
const vscode = acquireVsCodeApi();
const root = document.getElementById("root");

// A webview has no console the user sees: what goes wrong in the page (an uncaught error, a rejected promise, a font
// or style the CSP blocked) goes to the host's "Vern Live Guide" log, which the tests read.
const reported = new Set<string>();
const report = (message: string) => {
  if (reported.has(message) || reported.size >= 20) return;
  reported.add(message);
  vscode.postMessage({ type: "error", message } satisfies WebToHost);
};
window.addEventListener("error", (e) => {
  const where = e.filename ? ` (${e.filename.split("/").pop()}:${e.lineno})` : "";
  report(`${e.message}${where}`);
});
window.addEventListener("unhandledrejection", (e) =>
  report(`unhandled rejection: ${e.reason instanceof Error ? e.reason.message : String(e.reason)}`),
);
document.addEventListener("securitypolicyviolation", (e) =>
  report(`CSP blocked ${e.violatedDirective}: ${e.blockedURI || "inline"}`),
);

if (root) {
  const editor = createFwmdEditor(root, (m: WebToHost) => vscode.postMessage(m), {
    // Typing becomes one undo step per pause, as in VS Code's own editor (#272).
    pushDelayMs: 400,
  });
  window.addEventListener("message", (e: MessageEvent<HostToWeb>) => editor.receive(e.data));
  // The browser harness reads and drives the editor through this; VS Code never sets the flag.
  if ((window as { __FWMD_DEBUG__?: boolean }).__FWMD_DEBUG__)
    (window as { __fwmd?: unknown }).__fwmd = editor;
}
