import * as vscode from "vscode";

/** Shows a place of a file: it opens in the editor with the range selected. */
export async function openPlace(uri: vscode.Uri, range?: vscode.Range): Promise<void> {
  await vscode.window.showTextDocument(uri, {
    ...(range ? { selection: range } : {}),
    viewColumn: vscode.ViewColumn.One,
  });
}
