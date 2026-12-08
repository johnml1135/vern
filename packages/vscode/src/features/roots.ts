// "Add a root" (issue #18, O4, O17): a stem, a gloss and a class from the project's parts of speech,
// written to `<workspace>/.pangloss/roots.<lang>.json`. Never touches FieldWorks or the grammar.
import { basename } from "node:path";
import {
  addRoot,
  type ClassChoice,
  classPickerFromIndex,
  emptyDocument,
  readRoots,
  writeRoots,
} from "@vern/engine";
import type { ProjectIndex } from "@vern/fieldworks";
import * as vscode from "vscode";

export interface RootsDeps {
  index(): ProjectIndex | undefined;
  projectPath(): string | undefined;
}

/** Arguments that skip the prompts (tests); `classId` is a part-of-speech id from the picker. */
export interface AddRootArgs {
  stem?: string;
  gloss?: string;
  classId?: string;
}

export function register(context: vscode.ExtensionContext, deps: RootsDeps): void {
  context.subscriptions.push(
    vscode.commands.registerCommand("vern.addRoot", async (arg?: AddRootArgs) => {
      const ix = deps.index();
      const project = deps.projectPath();
      const ws = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
      if (!ix || !project) {
        void vscode.window.showWarningMessage("Vern: open a project first (Pick Project).");
        return undefined;
      }
      if (!ws) {
        void vscode.window.showWarningMessage("Vern: open a workspace folder to keep added roots.");
        return undefined;
      }
      const vern = ix.ws().find((w) => w.kind === "vern" && w.isDefault)?.id;
      const analysis = ix.ws().find((w) => w.kind === "analysis" && w.isDefault)?.id ?? "en";
      if (!vern) {
        void vscode.window.showWarningMessage(
          "Vern: the project has no default vernacular language.",
        );
        return undefined;
      }
      const choices = classPickerFromIndex(ix, analysis);
      const stem = arg?.stem ?? (await vscode.window.showInputBox({ prompt: "Root (stem)" }));
      if (!stem) return undefined;
      const gloss =
        arg?.gloss ?? (await vscode.window.showInputBox({ prompt: "Gloss (optional)" })) ?? "";
      const choice = arg?.classId
        ? choices.find((c) => c.signature.pos?.id === arg.classId)
        : await pickClass(choices);
      if (!choice) return undefined;

      const read = readRoots(ws, vern);
      if (!read.ok) {
        void vscode.window.showErrorMessage(`Vern: ${read.error.message}`);
        return undefined;
      }
      // No grammarId from PanGloss yet (#909/#910): the project name stands in, the fingerprint is empty.
      const base =
        read.value ?? emptyDocument(basename(project).replace(/\.fwdata$/i, ""), "", analysis);
      const added = addRoot(base, { stem, gloss, signatures: [choice.signature] });
      if (!added.ok) {
        void vscode.window.showErrorMessage(`Vern: ${added.error.message}`);
        return undefined;
      }
      const written = writeRoots(ws, vern, added.value.document);
      if (!written.ok) {
        void vscode.window.showErrorMessage(`Vern: ${written.error.message}`);
        return undefined;
      }
      void vscode.window.showInformationMessage(`Vern: added "${stem}" to ${written.value}`);
      return added.value.entry;
    }),
  );
}

async function pickClass(choices: ClassChoice[]): Promise<ClassChoice | undefined> {
  const pick = await vscode.window.showQuickPick(
    choices.map((c) => ({ label: c.label, description: `${c.entryCount} entries`, choice: c })),
    { placeHolder: "Class of the root" },
  );
  return pick?.choice;
}
