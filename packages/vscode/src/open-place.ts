import * as vscode from "vscode";
import type { Editors } from "./features/editors.ts";
import {
  type RefusalLocation,
  refusalLocation,
  scalarColumnToUtf16Offset,
} from "./refusal-location.ts";

/**
 * Shows a place of a file with the range selected: in a Rich editor that already shows the file, unless a text editor
 * of it is on screen and the Rich editor is not the active one; else it opens in a text editor.
 */
export async function openPlace(
  editors: Editors,
  uri: vscode.Uri,
  range?: vscode.Range,
): Promise<void> {
  const key = uri.toString();
  const active = editors.active();
  const inRich =
    (active?.live && active.document.uri.toString() === key) ||
    !vscode.window.visibleTextEditors.some((e) => e.document.uri.toString() === key);
  if (range && inRich && (await editors.reveal(uri, range))) return;
  await vscode.window.showTextDocument(uri, {
    ...(range ? { selection: range } : {}),
    viewColumn: vscode.ViewColumn.One,
  });
}

/**
 * Opens a refused `.pangloss/*` file in a text editor. When a structured 1-based `location`
 * (`PanGloss #1586`) is present, places the cursor at the clamped line and UTF-16 offset converted
 * from the 1-based Unicode scalar column and reveals it.
 */
export async function openRefusedFile(path: string, location?: RefusalLocation): Promise<void> {
  const uri = vscode.Uri.file(path);
  const doc = await vscode.workspace.openTextDocument(uri);
  const loc = refusalLocation(location);
  if (!loc || doc.lineCount === 0) {
    await vscode.window.showTextDocument(doc);
    return;
  }
  const lineIndex = Math.min(Math.max(0, loc.line - 1), doc.lineCount - 1);
  const lineText = doc.lineAt(lineIndex).text;
  const character = scalarColumnToUtf16Offset(lineText, loc.column);
  const pos = new vscode.Position(lineIndex, character);
  const range = new vscode.Range(pos, pos);
  const editor = await vscode.window.showTextDocument(doc, { selection: range });
  editor?.revealRange?.(range, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
}
