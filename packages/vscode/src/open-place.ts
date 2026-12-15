import { isOfficeFile } from "@vern/extract";
import * as vscode from "vscode";
import { DRAFT_SCHEME } from "./draft-view.ts";

/**
 * Shows a place of a file. A text file opens in the editor with the range selected. A Word or OpenDocument draft opens
 * as Vern's read-only view of its paragraphs (#408): a "line" of such a file is its paragraph number (from 1), so the
 * range selects the paragraph, and the column when the place knows one. The file is never written; the command
 * "Open in Word/LibreOffice" hands it to the program the system uses.
 */
export async function openPlace(uri: vscode.Uri, range?: vscode.Range): Promise<void> {
  await vscode.window.showTextDocument(
    isOfficeFile(uri.fsPath) ? uri.with({ scheme: DRAFT_SCHEME }) : uri,
    {
      ...(range ? { selection: range } : {}),
      viewColumn: vscode.ViewColumn.One,
    },
  );
}
