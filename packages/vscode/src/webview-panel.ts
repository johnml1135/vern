import { randomBytes } from "node:crypto";
import { createRpcServer, type Handlers } from "@vern/ui/host";
import * as vscode from "vscode";
import { webviewHtml } from "./html.ts";

export interface WebviewPanelSpec {
  viewType: string;
  title: string;
  /** The built page: `dist/<dir>/<script>.js` and `.css`. */
  dir: string;
  script: string;
  /** The rpc methods the page may call. */
  handlers: Handlers;
  /** Receives the name of every call that reaches a handler (the integration tests read it). */
  onCall(method: string): void;
  onDispose(): void;
}

/**
 * Opens one webview panel beside the editor and wires it: page html, the typed rpc server and disposal.
 * Every panel is built here so none drifts (the Guide once lacked `retainContextWhenHidden`).
 */
export function openWebviewPanel(
  context: vscode.ExtensionContext,
  spec: WebviewPanelSpec,
): vscode.WebviewPanel {
  const dist = vscode.Uri.joinPath(context.extensionUri, "dist", spec.dir);
  const p = vscode.window.createWebviewPanel(
    spec.viewType,
    spec.title,
    { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
    { enableScripts: true, localResourceRoots: [dist], retainContextWhenHidden: true },
  );
  const serve = createRpcServer(spec.handlers, (m) => void p.webview.postMessage(m), spec.onCall);
  p.webview.onDidReceiveMessage(serve, undefined, context.subscriptions);
  p.onDidDispose(spec.onDispose, undefined, context.subscriptions);
  const asset = (ext: string) =>
    p.webview.asWebviewUri(vscode.Uri.joinPath(dist, `${spec.script}.${ext}`)).toString();
  p.webview.html = webviewHtml({
    nonce: randomBytes(16).toString("base64"),
    cspSource: p.webview.cspSource,
    scriptUri: asset("js"),
    styleUri: asset("css"),
  });
  return p;
}
