import { randomBytes } from "node:crypto";
import { createRpcServer, type Handlers } from "@vern/ui/host";
import * as vscode from "vscode";
import { webviewHtml } from "./html.ts";

/** A built page and the rpc methods it may call; shared by panels and sidebar views. */
export interface WebviewPageSpec {
  /** The built page: `dist/<dir>/<script>.js` and `.css`. */
  dir: string;
  script: string;
  /** The rpc methods the page may call. */
  handlers: Handlers;
  /** Receives the name of every call that reaches a handler (the integration tests read it). */
  onCall(method: string): void;
}

export interface WebviewPanelSpec extends WebviewPageSpec {
  viewType: string;
  title: string;
  onDispose(): void;
}

/** The directory a page's assets are served from; a webview's `localResourceRoots` must include it. */
export const pageRoot = (context: vscode.ExtensionContext, spec: Pick<WebviewPageSpec, "dir">) =>
  vscode.Uri.joinPath(context.extensionUri, "dist", spec.dir);

/** Sets the page html and serves the typed rpc on a webview, panel or view alike. */
export function wirePage(
  context: vscode.ExtensionContext,
  webview: vscode.Webview,
  spec: WebviewPageSpec,
): void {
  const dist = pageRoot(context, spec);
  const serve = createRpcServer(spec.handlers, (m) => void webview.postMessage(m), spec.onCall);
  webview.onDidReceiveMessage(serve, undefined, context.subscriptions);
  const asset = (ext: string) =>
    webview.asWebviewUri(vscode.Uri.joinPath(dist, `${spec.script}.${ext}`)).toString();
  webview.html = webviewHtml({
    nonce: randomBytes(16).toString("base64"),
    cspSource: webview.cspSource,
    scriptUri: asset("js"),
    styleUri: asset("css"),
  });
}

/**
 * Opens one webview panel beside the editor and wires it: page html, the typed rpc server and disposal.
 * Every panel is built here so none drifts (the Guide once lacked `retainContextWhenHidden`).
 */
export function openWebviewPanel(
  context: vscode.ExtensionContext,
  spec: WebviewPanelSpec,
): vscode.WebviewPanel {
  const p = vscode.window.createWebviewPanel(
    spec.viewType,
    spec.title,
    { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
    {
      enableScripts: true,
      localResourceRoots: [pageRoot(context, spec)],
      retainContextWhenHidden: true,
    },
  );
  wirePage(context, p.webview, spec);
  p.onDidDispose(spec.onDispose, undefined, context.subscriptions);
  return p;
}
