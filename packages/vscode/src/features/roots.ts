// "Add a root" (issue #18, O4, O17): a stem, a gloss and a class from the project's parts of speech,
// written to `<workspace>/.pangloss/roots.<lang>.json`. Never touches FieldWorks or the grammar.
import {
  type Accepted,
  type AcceptTarget,
  type ClassChoice,
  type ClassSignature,
  checkAgainstProject,
  classPickerFromIndex,
  readRoots,
  UNCHECKED_NOTE,
} from "@vern/engine";
import type { ProjectIndex } from "@vern/fieldworks";
import * as vscode from "vscode";
import { type StemStoreDeps, saveStems, storeTarget } from "../added-stems.ts";
import { plural } from "../format.ts";
import { samePath } from "../spell-ignore.ts";
import {
  type AddEachOptions,
  type AddManyOutcome,
  addEach,
  addManySummary,
  addOneMessage,
  entryOf,
  executeUndoBatch,
  leftOutNotes,
  lineOfFirstAddedEntry,
  shouldPromptGloss,
  stopReason,
  type UnknownRow,
  wordsOfProject,
} from "../words-add-roots.ts";

const OPEN_ROOTS_BUTTON = "Open roots file";
const UNDO_BUTTON = "Undo";

export interface RootsDeps {
  index(): ProjectIndex | undefined;
  projectPath(): string | undefined;
  /** What to call a project, by its copy or its own file (`ProjectNames`). */
  label(project: string): string;
  /** The cached copy of the chosen project, which is how the Words view names a row's project. */
  cachedPath(): string | undefined;
  /** What saving the chosen project's roots and handing them to PanGloss needs. */
  stems: StemStoreDeps;
  /** PanGloss took the chosen project's lexicon: an earlier refusal no longer holds. */
  lexiconTaken(cachedPath: string): void;
  /** Roots were saved: what was remembered about words is stale, and the views read it again. */
  accepted(): Promise<void>;
}

export interface RootsFeature {
  /**
   * Add Root for several Words rows at once (vern#541): one class for all, a list to untick, one save per stem.
   * Undefined when nothing was written.
   */
  addMany(rows: readonly UnknownRow[], leftOut: number): Promise<AddManyOutcome | undefined>;
}

/** Arguments that skip the prompts (tests); `classId` is a part-of-speech id from the picker. */
export interface AddRootArgs {
  stem?: string;
  gloss?: string;
  classId?: string;
  /** The project the stem belongs to (a Words row of another project): roots are kept for the chosen project only. */
  project?: string;
  /** Other rows were selected in the Words view with this one: how many are not unknown words. */
  leftOut?: number;
}

export function register(context: vscode.ExtensionContext, deps: RootsDeps): RootsFeature {
  const report = vscode.window.createOutputChannel("Vern Roots");
  const isChosen = (rowProject: string, project: string): boolean => {
    const cached = deps.cachedPath();
    return (
      samePath(rowProject) === samePath(project) ||
      (cached !== undefined && samePath(rowProject) === samePath(cached))
    );
  };
  const otherProject = (project: string, other: string) =>
    `Vern: Add Root keeps roots for the chosen project (${deps.label(project)}). Choose ${deps.label(other)} first (Pick Project), then add the root.`;

  /** What any Add Root needs; says what is missing and answers undefined. `rowProject` is another row's project, if any. */
  const ready = (rowProject?: string) => {
    const ix = deps.index();
    const project = deps.projectPath();
    const ws = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (!ix || !project) {
      void vscode.window.showWarningMessage("Vern: open a project first (Pick Project).");
      return undefined;
    }
    if (rowProject !== undefined && !isChosen(rowProject, project)) {
      void vscode.window.showWarningMessage(otherProject(project, rowProject));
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
    return { ix, project, ws, vern, analysis, choices: classPickerFromIndex(ix, analysis) };
  };

  /**
   * Saves each word as a root (`saveStems`: the roots file, then PanGloss's `lexicon`) against the
   * target captured at the start of the run so a mid-batch project switch can never write to the new
   * project's roots file (#572).
   */
  async function save(
    target: AcceptTarget,
    cached: string,
    words: readonly string[],
    cls: ClassSignature,
    gloss: string,
    opts?: AddEachOptions,
  ) {
    let taken = false;
    let last: Accepted | undefined;
    let rootsFilePath = "";
    const outcome = await addEach(
      words,
      cls,
      async (item) => {
        const saved = await saveStems(
          { engineFor: deps.stems.engineFor, store: () => ({ ok: true, value: target }) },
          cached,
          [{ ...item, gloss }],
        );
        if (saved.ok) {
          last = saved.value.written;
          if (saved.value.written.path) rootsFilePath = saved.value.written.path;
          taken ||= saved.value.applied.ok;
        }
        return saved;
      },
      opts,
    );
    const stillSame =
      deps.cachedPath() !== undefined && samePath(deps.cachedPath() ?? "") === samePath(cached);
    if (taken && stillSame) deps.lexiconTaken(cached);
    return { outcome, last, rootsFilePath, stillSame };
  }

  async function openRootsFile(filePath: string, ids: readonly string[]): Promise<void> {
    try {
      const uri = vscode.Uri.file(filePath);
      const doc = await vscode.workspace.openTextDocument(uri);
      const line = lineOfFirstAddedEntry(doc.getText(), ids);
      const pos = new vscode.Position(line, 0);
      const range = new vscode.Range(pos, pos);
      const editor = await vscode.window.showTextDocument(doc, { selection: range });
      editor.revealRange(range, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
    } catch (e) {
      const message = `Vern: could not open roots file: ${e instanceof Error ? e.message : String(e)}`;
      report.appendLine(message);
      void vscode.window.showWarningMessage(message);
    }
  }

  async function undoBatch(
    cached: string,
    target: AcceptTarget,
    addedIds: readonly string[],
    classLabel: string,
  ): Promise<void> {
    const result = await executeUndoBatch(cached, target, addedIds, classLabel, {
      currentProject: () => deps.cachedPath(),
      engineFor: (p) => deps.stems.engineFor(p),
      lexiconTaken: (p) => deps.lexiconTaken(p),
      accepted: () => deps.accepted(),
    });
    report.appendLine(result.message);
    void (result.warn ? vscode.window.showWarningMessage : vscode.window.showInformationMessage)(
      result.message,
    );
  }

  const show = (outcome: AddManyOutcome, message: string) => {
    report.appendLine(message);
    void (
      outcome.refused.length > 0 || outcome.stopped !== undefined
        ? vscode.window.showWarningMessage
        : vscode.window.showInformationMessage
    )(message);
  };

  async function addMany(
    rows: readonly UnknownRow[],
    leftOut: number,
  ): Promise<AddManyOutcome | undefined> {
    const chosen = deps.projectPath();
    const { words, elsewhere } = wordsOfProject(
      rows,
      (p) => chosen !== undefined && isChosen(p, chosen),
    );
    // With no row of the chosen project, the first row's project is named in the warning.
    const at = ready(words.length === 0 ? rows[0]?.project : undefined);
    if (!at) return undefined;
    const cached = deps.cachedPath();
    if (!cached) return undefined;
    const choice = await pickClass(at.choices);
    if (!choice) return undefined;
    const ticked = await confirmWords(words, choice.label, leftOutNotes(elsewhere, leftOut));
    if (!ticked || ticked.length === 0) return undefined;
    const preStop = stopReason(false, cached, deps.cachedPath());
    if (preStop) {
      const message =
        preStop === "project-closed"
          ? "Vern: nothing was added because the active project was closed."
          : "Vern: nothing was added because the active project was switched.";
      report.appendLine(message);
      void vscode.window.showWarningMessage(message);
      return undefined;
    }
    const capturedTarget = storeTarget(deps.stems, cached);
    if (!capturedTarget.ok) {
      void vscode.window.showErrorMessage(
        `Vern: nothing was added: ${capturedTarget.error.message}`,
      );
      return undefined;
    }
    // Asked before anything is written: with no engine no stem could be checked.
    const engine = await deps.stems.engineFor(cached);
    if (!engine.ok) {
      void vscode.window.showErrorMessage(`Vern: nothing was added: ${engine.error.message}`);
      return undefined;
    }
    const { outcome, rootsFilePath, stillSame } = await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: "Vern: adding roots",
        cancellable: true,
      },
      (progress, token) =>
        save(capturedTarget.value, cached, ticked, choice.signature, "", {
          onWord: (done) => progress.report({ message: `${done + 1} of ${ticked.length}` }),
          shouldStop: () => stopReason(token.isCancellationRequested, cached, deps.cachedPath()),
        }),
    );
    const message = addManySummary(outcome, ticked.length, choice.label);
    report.appendLine(message);
    const buttons: string[] = [
      ...(rootsFilePath ? [OPEN_ROOTS_BUTTON] : []),
      ...(outcome.addedIds.length > 0 ? [UNDO_BUTTON] : []),
    ];
    const notify =
      outcome.refused.length > 0 || outcome.stopped !== undefined
        ? vscode.window.showWarningMessage
        : vscode.window.showInformationMessage;
    void notify(message, ...buttons).then(
      (picked) => {
        if (picked === OPEN_ROOTS_BUTTON && rootsFilePath) {
          void openRootsFile(rootsFilePath, outcome.addedIds);
        } else if (picked === UNDO_BUTTON) {
          void undoBatch(cached, capturedTarget.value, outcome.addedIds, choice.label);
        }
      },
      (e) => {
        const err = `Vern: could not run notification action: ${e instanceof Error ? e.message : String(e)}`;
        report.appendLine(err);
        void vscode.window.showWarningMessage(err);
      },
    );
    if (stillSame) await deps.accepted();
    return outcome;
  }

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
      const at = ready(arg?.project);
      if (!at) return undefined;
      const { choices } = at;
      const cached = deps.cachedPath();
      if (!cached) return undefined;
      const stem = arg?.stem ?? (await vscode.window.showInputBox({ prompt: "Root (stem)" }));
      if (!stem?.trim()) return undefined;
      const choice = arg?.classId
        ? choices.find((c) => c.signature.pos?.id === arg.classId)
        : await pickClass(choices, leftOutNotes(0, arg?.leftOut ?? 0).join("; "));
      if (!choice) return undefined;
      const glossInput = shouldPromptGloss(arg)
        ? await vscode.window.showInputBox({
            prompt: "Gloss (optional)",
            placeHolder: "Meaning of the root, or press Enter to leave blank",
          })
        : (arg?.gloss ?? "");
      if (glossInput === undefined) return undefined;
      const gloss = glossInput.trim();
      const preStop = stopReason(false, cached, deps.cachedPath());
      if (preStop) {
        const message =
          preStop === "project-closed"
            ? "Vern: nothing was added because the active project was closed."
            : "Vern: nothing was added because the active project was switched.";
        report.appendLine(message);
        void vscode.window.showWarningMessage(message);
        return undefined;
      }
      const target = storeTarget(deps.stems, cached);
      if (!target.ok) {
        void vscode.window.showErrorMessage(`Vern: nothing was added: ${target.error.message}`);
        return undefined;
      }

      const { outcome, last, stillSame } = await save(
        target.value,
        cached,
        [stem],
        choice.signature,
        gloss,
      );
      show(outcome, addOneMessage(outcome, stem, choice.label, last?.path ?? ""));
      if (!last) return undefined;
      if (stillSame) await deps.accepted();
      return last.added[0] ?? entryOf(last.document, stem, choice.signature);
    }),
  );
  return { addMany };
}

/** The words about to be added, all ticked; Enter adds the ticked ones, Escape adds nothing. */
function confirmWords(
  words: readonly string[],
  classLabel: string,
  notes: readonly string[],
): Promise<string[] | undefined> {
  return new Promise((resolve) => {
    const pick = vscode.window.createQuickPick();
    // What was left out goes in the title: the placeholder is one short line and is cut off past it.
    const title = (n: number) =>
      [`Vern: add ${plural(n, "word")} as roots, class ${classLabel}`, ...notes].join("; ");
    pick.title = title(words.length);
    pick.placeholder = "Untick to leave out. Enter adds, Escape cancels.";
    pick.canSelectMany = true;
    pick.ignoreFocusOut = true;
    pick.items = words.map((label) => ({ label }));
    pick.selectedItems = pick.items;
    let done = false;
    const finish = (v: string[] | undefined) => {
      if (done) return;
      done = true;
      pick.dispose();
      resolve(v);
    };
    pick.onDidChangeSelection((s) => {
      pick.title = title(s.length);
    });
    pick.onDidAccept(() => finish(pick.selectedItems.map((i) => i.label)));
    pick.onDidHide(() => finish(undefined));
    pick.show();
  });
}

async function pickClass(choices: ClassChoice[], title?: string): Promise<ClassChoice | undefined> {
  const pick = await vscode.window.showQuickPick(
    choices.map((c) => ({
      label: c.label,
      description: `${c.entryCount} entries, ${UNCHECKED_NOTE}`,
      choice: c,
    })),
    { placeHolder: `Class of the root (${UNCHECKED_NOTE})`, ...(title ? { title } : {}) },
  );
  return pick?.choice;
}
