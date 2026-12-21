// "Add a root" (issue #18, O4, O17): a stem, a gloss and a class from the project's parts of speech,
// written to `<workspace>/.pangloss/roots.<lang>.json`. Never touches FieldWorks or the grammar.
import { basename } from "node:path";
import {
  addRoot,
  type ClassChoice,
  checkAgainstProject,
  classPickerFromIndex,
  emptyDocument,
  readRoots,
  rootsRevision,
  UNCHECKED_NOTE,
  writeRoots,
} from "@vern/engine";
import type { ProjectIndex } from "@vern/fieldworks";
import * as vscode from "vscode";
import { samePath } from "../spell-ignore.ts";

export interface RootsDeps {
  index(): ProjectIndex | undefined;
  projectPath(): string | undefined;
  /** The cached copy of the chosen project, which is how the Words view names a row's project. */
  cachedPath(): string | undefined;
}

/** Arguments that skip the prompts (tests); `classId` is a part-of-speech id from the picker. */
export interface AddRootArgs {
  stem?: string;
  gloss?: string;
  classId?: string;
  /** The project the stem belongs to (a Words row of another project): roots are kept for the chosen project only. */
  project?: string;
}

export function register(context: vscode.ExtensionContext, deps: RootsDeps): void {
  const report = vscode.window.createOutputChannel("Vern Roots");
  context.subscriptions.push(
    report,
    // Compares the workspace roots with the project's parts of speech only. The grammar's own
    // catalog is not available yet (PanGloss #915), so this never says "usable" or "valid".
    vscode.commands.registerCommand("vern.checkRoots", () => {
      const ix = deps.index();
      const ws = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
      const vern = ix?.ws().find((w) => w.kind === "vern" && w.isDefault)?.id;
      if (!ix || !ws || !vern) {
        void vscode.window.showWarningMessage("Vern: open a project and a workspace folder first.");
        return undefined;
      }
      const read = readRoots(ws, vern);
      if (!read.ok) {
        void vscode.window.showErrorMessage(`Vern: ${read.error.message}`);
        return undefined;
      }
      if (!read.value) {
        void vscode.window.showInformationMessage("Vern: no added roots in this workspace.");
        return undefined;
      }
      const analysis = ix.ws().find((w) => w.kind === "analysis" && w.isDefault)?.id ?? "en";
      const result = checkAgainstProject(
        read.value,
        classPickerFromIndex(ix, analysis).map((c) => c.signature),
      );
      report.clear();
      report.appendLine(
        `Roots: ${read.value.entries.length} entries. ${result.inProject} use only parts of speech the project has, ${result.notInProject.length} use a part of speech it lacks, ${result.unchecked} use a feature or MPR class that cannot be checked here.`,
      );
      report.appendLine(
        "Not checked: whether the grammar has these classes, and so whether any root is usable or inactive. That needs the grammar's class catalog (PanGloss #915).",
      );
      for (const r of result.notInProject) {
        report.appendLine(
          `  ${r.stem}: part of speech not in the project: ${r.missingSignatures.map((m) => m.label).join(", ")}`,
        );
      }
      report.show(true);
      return result;
    }),
    vscode.commands.registerCommand("vern.addRoot", async (arg?: AddRootArgs) => {
      const ix = deps.index();
      const project = deps.projectPath();
      const ws = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
      if (!ix || !project) {
        void vscode.window.showWarningMessage("Vern: open a project first (Pick Project).");
        return undefined;
      }
      const cached = deps.cachedPath();
      if (
        arg?.project !== undefined &&
        ![project, cached].some(
          (p) => p !== undefined && samePath(p) === samePath(arg.project ?? ""),
        )
      ) {
        void vscode.window.showWarningMessage(
          `Vern: Add Root keeps roots for the chosen project (${basename(project, ".fwdata")}). Choose ${basename(arg.project, ".fwdata")} first (Pick Project), then add the root.`,
        );
        return undefined;
      }
      if (!ws) {
        void vscode.window.showWarningMessage(
          "Vern: open a workspace folder to keep added roots (File > Open Folder), then add the root again.",
        );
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
        // With arguments (tests) the gloss is optional and never prompted for.
        (arg ? arg.gloss : await vscode.window.showInputBox({ prompt: "Gloss (optional)" })) ?? "";
      const choice = arg?.classId
        ? choices.find((c) => c.signature.pos?.id === arg.classId)
        : await pickClass(choices);
      if (!choice) return undefined;

      const revision = rootsRevision(ws, vern);
      if (!revision.ok) {
        void vscode.window.showErrorMessage(`Vern: ${revision.error.message}`);
        return undefined;
      }
      const read = readRoots(ws, vern);
      if (!read.ok) {
        void vscode.window.showErrorMessage(`Vern: ${read.error.message}`);
        return undefined;
      }
      // PanGloss names a FieldWorks grammar by the .fwdata base name (checked on v0.39.28: another name is
      // lexicon_grammar_mismatch). This command never asks PanGloss, so a new file keeps the empty fingerprint; the
      // Root finder and the spell menu record the grammar's own (`lexicon` answer) when they save.
      const base =
        read.value ?? emptyDocument(basename(project).replace(/\.fwdata$/i, ""), "", analysis);
      const added = addRoot(base, { stem, gloss, signatures: [choice.signature] });
      if (!added.ok) {
        void vscode.window.showErrorMessage(`Vern: ${added.error.message}`);
        return undefined;
      }
      const written = writeRoots(ws, vern, added.value.document, {
        expectedRevision: revision.value,
        projectPath: project,
      });
      if (!written.ok) {
        void vscode.window.showErrorMessage(`Vern: ${written.error.message}`);
        return undefined;
      }
      void vscode.window.showInformationMessage(
        `Vern: saved "${stem}" to ${written.value}. Its class is ${UNCHECKED_NOTE}; it may be inactive until the grammar has that class.`,
      );
      return added.value.entry;
    }),
  );
}

async function pickClass(choices: ClassChoice[]): Promise<ClassChoice | undefined> {
  const pick = await vscode.window.showQuickPick(
    choices.map((c) => ({
      label: c.label,
      description: `${c.entryCount} entries, ${UNCHECKED_NOTE}`,
      choice: c,
    })),
    { placeHolder: `Class of the root (${UNCHECKED_NOTE})` },
  );
  return pick?.choice;
}
