import type { FwmdApi } from "@fwmd/editor/vscode-api";
import { FWMD_EXTENSIONS, isFwmdFile } from "@vern/extract";
import type { WsInfo } from "@vern/fieldworks/types";
import * as vscode from "vscode";
import { type PickerHost, type PickerItem, registerPickers } from "../fwmd-pickers.ts";
import { FwmdWritingSystems } from "../fwmd-writing-systems.ts";
import { type FwmdWsNearMiss, fwmdNearMissesSteps } from "../fwmd-ws-diagnostics.ts";
import { LatestOnly } from "../latest-only.ts";
import type { OpenDocuments } from "../open-documents.ts";
import { headForFormat } from "../open-documents-adapter.ts";
import type { Editors } from "./editors.ts";

const DIAGNOSTIC_SOURCE = "Vern";
const NEAR_MISS_DEBOUNCE_MS = 250;

function isFwmdCandidate(doc: Pick<vscode.TextDocument, "uri" | "languageId">): boolean {
  if (doc.uri.scheme !== "file") return false;
  if (doc.languageId === "markdown" || doc.languageId === "fwmd") return true;
  const lower = doc.uri.fsPath.toLowerCase();
  return (
    FWMD_EXTENSIONS.some((e) => lower.endsWith(e)) ||
    lower.endsWith(".md") ||
    lower.endsWith(".markdown")
  );
}

function toVsCodeDiagnostic(d: FwmdWsNearMiss): vscode.Diagnostic {
  const range = new vscode.Range(d.line, d.startColumn, d.line, d.endColumn);
  const diag = new vscode.Diagnostic(range, d.message, vscode.DiagnosticSeverity.Warning);
  diag.code = d.code;
  diag.source = DIAGNOSTIC_SOURCE;
  return diag;
}

/**
 * Connects Vern's in-process FieldWorks Markdown editor/preview layer to the open projects' writing systems
 * (#548, #567), gloss and morpheme pickers (#549), Rich editor tracking (#569), and `.fw.md` writing-system
 * near-miss diagnostics (#568).
 */
export function register(
  context: vscode.ExtensionContext,
  deps: {
    fwmd: FwmdApi;
    projectChosen(): boolean;
    writingSystems(): readonly WsInfo[];
    otherWritingSystems(): readonly (readonly WsInfo[])[];
    /** The chosen project's name, then the others' in the same order. */
    projectNames(): readonly (string | undefined)[];
    /** A grammar project was added or removed. */
    onGrammarsChanged: vscode.Event<void>;
    editors: Editors;
    openDocs: OpenDocuments<vscode.TextDocument>;
    pickers: Omit<
      PickerHost,
      "createQuickPick" | "projectChosen" | "pickProject" | "addProject" | "addIcon" | "info"
    >;
    onProjectChanged: vscode.Event<void>;
    /** The last project being opened again at start-up, which fires no project change. */
    restored: PromiseLike<unknown>;
    log(line: string): void;
  },
): void {
  const pickerHost: PickerHost = {
    ...deps.pickers,
    projectChosen: deps.projectChosen,
    createQuickPick: () => vscode.window.createQuickPick<PickerItem>(),
    pickProject: () => void vscode.commands.executeCommand("vern.pickProject"),
    addProject: () => void vscode.commands.executeCommand("vern.addProject"),
    addIcon: new vscode.ThemeIcon("add"),
    info: (text) => void vscode.window.showInformationMessage(text),
  };
  deps.editors.attach(deps.fwmd);
  const pickers = registerPickers(deps.fwmd, pickerHost);
  const link = new FwmdWritingSystems({
    api: deps.fwmd,
    projectChosen: deps.projectChosen,
    writingSystems: deps.writingSystems,
    otherWritingSystems: deps.otherWritingSystems,
    projectNames: deps.projectNames,
    log: deps.log,
  });

  const collection = vscode.languages.createDiagnosticCollection("vern-fwmd-ws");
  const runners = new Map<string, LatestOnly>();

  const cancelAll = () => {
    for (const r of runners.values()) r.cancel();
    runners.clear();
  };

  const forgetDoc = (uri: vscode.Uri) => {
    const key = uri.toString();
    runners.get(key)?.cancel();
    runners.delete(key);
    collection.delete(uri);
  };

  const scheduleCheck = (doc: vscode.TextDocument, delayMs: number) => {
    if (!isFwmdCandidate(doc)) return;
    if (!deps.projectChosen()) {
      forgetDoc(doc.uri);
      return;
    }
    const vernIds = link.writingSystemIds();
    if (vernIds.length === 0) {
      forgetDoc(doc.uri);
      return;
    }
    const wsKey = vernIds.join("\0");
    const key = doc.uri.toString();
    let runner = runners.get(key);
    if (!runner) {
      runner = new LatestOnly(NEAR_MISS_DEBOUNCE_MS);
      runners.set(key, runner);
    }
    runner.run(async (signal) => {
      // Only check documents tracked by connectOpenDocuments; calling ensure() on an untracked
      // document (e.g. excluded by vern.analysis.documentSelector or isVernData) would pin rec.version
      // and freeze diagnostics on subsequent edits.
      const rec = deps.openDocs.of(doc);
      if (!rec) {
        collection.delete(doc.uri);
        return;
      }
      if (signal.aborted) return;
      const startVersion = doc.version;
      const scope = rec.scope(signal);
      try {
        const source = rec.source();
        const head = headForFormat(source);
        if (!isFwmdFile(doc.uri.fsPath, head)) {
          rec.publish(startVersion, () => collection.delete(doc.uri));
          return;
        }
        const outline = await rec.outline({ kind: "fwmd" }, scope.signal, "background");
        if (!outline || !rec.isCurrent(startVersion) || scope.signal.aborted) return;
        const headText = rec.headText(outline, head);
        const found = await deps.openDocs.scheduler.run(
          fwmdNearMissesSteps(source, outline, headText, vernIds, scope.signal),
          { priority: "background", signal: scope.signal },
        );
        if (!found || !rec.isCurrent(startVersion) || scope.signal.aborted) return;
        // Re-check project/writing-system state in case it switched while scanning.
        if (!deps.projectChosen() || link.writingSystemIds().join("\0") !== wsKey) return;
        rec.publish(startVersion, () => collection.set(doc.uri, found.map(toVsCodeDiagnostic)));
      } finally {
        scope.dispose();
      }
    }, delayMs);
  };

  const recheckAll = () => {
    if (!deps.projectChosen() || link.writingSystemIds().length === 0) {
      cancelAll();
      collection.clear();
      return;
    }
    for (const d of vscode.workspace.textDocuments) {
      if (isFwmdCandidate(d)) scheduleCheck(d, 0);
    }
  };

  const update = () => {
    link.update();
    recheckAll();
  };

  context.subscriptions.push(
    link,
    collection,
    { dispose: cancelAll },
    {
      dispose: () => {
        deps.editors.detach();
        pickers?.dispose();
      },
    },
    deps.onProjectChanged(update),
    deps.onGrammarsChanged(update),
    deps.openDocs.onClose((rec) => forgetDoc(rec.view.uri)),
    vscode.workspace.onDidOpenTextDocument((d) => scheduleCheck(d, 0)),
    vscode.workspace.onDidChangeTextDocument((e) => {
      if (e.contentChanges.length > 0) scheduleCheck(e.document, NEAR_MISS_DEBOUNCE_MS);
    }),
    vscode.workspace.onDidCloseTextDocument((d) => forgetDoc(d.uri)),
  );
  void deps.restored.then(update);
}
