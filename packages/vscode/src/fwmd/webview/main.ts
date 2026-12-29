import "@fwmd/editor/style.css";
import "./webview.css";

import type { HostToWebview, WebviewToHost } from "../webview-protocol.js";
import { mountWebviewClient } from "./client.js";

declare function acquireVsCodeApi(): { postMessage(message: WebviewToHost): void };

const vscode = acquireVsCodeApi();
const app = document.getElementById("app");
if (!app) {
  throw new Error("FWMD webview root #app not found");
}

mountWebviewClient(app, {
  postMessage: (message) => vscode.postMessage(message),
  onMessage(handler) {
    const listener = (event: MessageEvent<HostToWebview>) => handler(event.data);
    window.addEventListener("message", listener);
    return () => window.removeEventListener("message", listener);
  },
});
