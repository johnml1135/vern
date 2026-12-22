import * as vscode from "vscode";
import type { Editors } from "./features/editors.ts";

/**
 * Shows a place of a file with the range selected: in a Rich editor that already shows the file, unless a text editor
 * of it is the active one; else it opens in a text editor.
 */
export async function openPlace(
  editors: Editors,
  uri: vscode.Uri,
  range?: vscode.Range,
): Promise<void> {
  const inText = vscode.window.activeTextEditor?.document.uri.toString() === uri.toString();
  if (range && !inText && (await editors.reveal(uri, range))) return;
  await vscode.window.showTextDocument(uri, {
    ...(range ? { selection: range } : {}),
    viewColumn: vscode.ViewColumn.One,
  });
}
