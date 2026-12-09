// "Add a root" (issue #18, O4, O17): a stem, a gloss and a class from the project's parts of speech,
// written to `<workspace>/.pangloss/roots.<lang>.json`. Never touches FieldWorks or the grammar.
import { basename } from "node:path";
import {
  addRoot,
  type ClassChoice,
  checkAgainstProject,
  checkSemanticFingerprint,
  classPickerFromIndex,
  emptyDocument,
  readRoots,
  rootsRevision,
  UNCHECKED_NOTE,
  writeRoots,
} from "@vern/engine";
import type { ProjectIndex } from "@vern/fieldworks";
import * as vscode from "vscode";

export interface RootsDeps {
  index(): ProjectIndex | undefined;
  projectPath(): string | undefined;
  /** The semantic part of the grammarId of the project's engine while it is ready; undefined otherwise (nothing is started to find out). */
  semantic(): string | undefined;
}

/** Arguments that skip the prompts (tests); `classId` is a part-of-speech id from the picker. */
export interface AddRootArgs {
  stem?: string;
  gloss?: string;
  classId?: string;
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
      const grammar = checkSemanticFingerprint(read.value, deps.semantic());
      report.clear();
      if (grammar.kind === "changed") {
        report.appendLine(
          `Grammar changed: these roots were saved under grammar ${grammar.saved}, not the loaded one. All ${read.value.entries.length} entries need a re-check.`,
        );
      } else if (grammar.kind === "unchecked") {
        report.appendLine(
          "These roots recorded no grammar (saved with no engine loaded), so they have not been checked against any grammar. They need a check.",
        );
      } else if (grammar.kind === "not-loaded") {
        report.appendLine(
          "The grammar is not loaded, so whether it changed since these roots were saved is not known. Run an analysis to load it, then check again.",
        );
      }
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
      // grammarName is PanGloss's lineage key (the grammar's Language.Name). `ready` does not carry it
      // and vern has no other source, so the project name stands in until PanGloss exposes it.
      // The fingerprint is the engine's semantic hash; with no engine loaded it is left empty ("needs
      // check"), and no serve is started to find one. An existing document keeps its own fingerprint,
      // so a changed grammar stays visible.
      const base =
        read.value ??
        emptyDocument(basename(project).replace(/\.fwdata$/i, ""), deps.semantic() ?? "", analysis);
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
