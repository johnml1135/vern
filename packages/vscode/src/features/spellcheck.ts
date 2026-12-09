import { type PanGlossEngine, SpellCache, SpellEngine } from "@vern/engine";
import * as vscode from "vscode";
import { messageOf, type SpellFinding } from "../spell-checker.ts";
import { SpellController, type SpellDoc } from "../spell-controller.ts";
import type { AnalysisFeature } from "./analysis.ts";

export interface SpellDeps {
  analysis(): AnalysisFeature | undefined;
  /** A project's engine for work nobody asked for: failures are logged, never shown. */
  quietEngine(project?: string): Promise<PanGlossEngine | undefined>;
  /** A project is open (spell checking waits for one). */
  hasProject(): boolean;
  /** The open project or the engine changed. */
  onEngineChange: vscode.Event<void>;
  log(line: string): void;
}

export interface SpellFeature {
  /** Findings of the last run per document uri. */
  findings(uri: vscode.Uri): readonly SpellFinding[];
  /** Recheck every open vernacular document now (through the debounce-free runner, so an edit replaces it). */
  refreshAll(): Promise<void>;
}

const SOURCE = "Vern spell";
const CODE = "misspelled";

const settings = () => {
  const c = vscode.workspace.getConfiguration("vern.spell");
  return {
    enabled: c.get<boolean>("enabled") !== false,
    incomplete: (c.get<string>("incomplete") === "hint" ? "hint" : "off") as "hint" | "off",
    debounceMs: Math.max(0, c.get<number>("debounceMs") ?? 500),
    maxWords: Math.max(1, c.get<number>("maxWords") ?? 5000),
  };
};

const asDoc = (d: vscode.TextDocument): vscode.TextDocument & SpellDoc =>
  Object.create(d, { key: { get: () => d.uri.toString() } });

/**
 * Squiggles on vernacular words the grammar does not accept (PanGloss `check`) and a quick fix per suggestion
 * (PanGloss `suggest`, asked only when the lightbulb is). Severity: `misspelled` is a Warning (the grammar being
 * incomplete is the usual cause); `incomplete` is a Hint, or off (`vern.spell.incomplete`). The logic is in
 * `SpellController`; this file is the vscode wiring.
 */
export function register(context: vscode.ExtensionContext, deps: SpellDeps): SpellFeature {
  const collection = vscode.languages.createDiagnosticCollection("vern-spell");
  const caches = new Map<string, SpellCache>();
  const docs = new Map<string, vscode.TextDocument>();

  const controller = new SpellController<vscode.TextDocument & SpellDoc>({
    settings,
    eligible: (doc) =>
      deps.hasProject() &&
      (doc.uri.scheme === "file" || doc.uri.scheme === "untitled") &&
      deps.analysis()?.isVernDocument(doc) === true,
    words: async (doc, signal) => (await deps.analysis()?.quietWords(doc, signal)) ?? [],
    async spellOf(project) {
      const engine = await deps.quietEngine(project);
      if (!engine) return undefined;
      const cache = caches.get(project) ?? new SpellCache();
      caches.set(project, cache);
      return new SpellEngine(engine, { cache });
    },
    publish: (doc, findings) =>
      collection.set(
        doc.uri,
        findings.map((f) => {
          const d = new vscode.Diagnostic(
            new vscode.Range(doc.positionAt(f.start), doc.positionAt(f.end)),
            messageOf(f),
            f.status === "misspelled"
              ? vscode.DiagnosticSeverity.Warning
              : vscode.DiagnosticSeverity.Hint,
          );
          d.source = SOURCE;
          d.code = f.status === "misspelled" ? CODE : "incomplete";
          return d;
        }),
      ),
    clear: (doc) => collection.delete(doc.uri),
    log: deps.log,
  });

  const track = (d: vscode.TextDocument) => {
    docs.set(d.uri.toString(), d);
    return asDoc(d);
  };
  const scheduleDoc = (d: vscode.TextDocument, delay?: number) =>
    controller.schedule(track(d), delay);

  async function refreshAll(): Promise<void> {
    controller.refresh([...vscode.workspace.textDocuments].map(track));
  }

  const provider: vscode.CodeActionProvider = {
    async provideCodeActions(doc, _range, ctx, token) {
      const abort = new AbortController();
      token.onCancellationRequested(() => abort.abort());
      const actions: vscode.CodeAction[] = [];
      for (const d of ctx.diagnostics.filter((x) => x.source === SOURCE && x.code === CODE)) {
        const fixes = await controller.fixesFor(
          asDoc(doc),
          doc.offsetAt(d.range.start),
          doc.getText(d.range),
          abort.signal,
        );
        for (const fix of fixes ?? []) {
          const a = new vscode.CodeAction(fix.title, vscode.CodeActionKind.QuickFix);
          a.diagnostics = [d];
          a.edit = new vscode.WorkspaceEdit();
          a.edit.replace(doc.uri, d.range, fix.replacement);
          actions.push(a);
        }
      }
      return actions;
    },
  };

  const selector = () =>
    vscode.workspace
      .getConfiguration("vern")
      .get<vscode.DocumentFilter[]>("analysis.documentSelector") ?? [];
  let registration: vscode.Disposable | undefined;
  const registerActions = () => {
    registration?.dispose();
    registration = vscode.languages.registerCodeActionsProvider(selector(), provider, {
      providedCodeActionKinds: [vscode.CodeActionKind.QuickFix],
    });
  };
  registerActions();

  context.subscriptions.push(
    collection,
    { dispose: () => registration?.dispose() },
    { dispose: () => controller.dispose() },
    vscode.workspace.onDidOpenTextDocument((d) => scheduleDoc(d)),
    vscode.workspace.onDidChangeTextDocument((e) => {
      if (e.contentChanges.length > 0) scheduleDoc(e.document);
    }),
    vscode.workspace.onDidCloseTextDocument((d) => {
      controller.close(track(d));
      docs.delete(d.uri.toString());
      collection.delete(d.uri);
    }),
    deps.onEngineChange(() => void refreshAll()),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("vern.analysis.documentSelector")) registerActions();
      if (e.affectsConfiguration("vern.spell.debounceMs")) controller.resetRunners();
      if (
        e.affectsConfiguration("vern.spell") ||
        e.affectsConfiguration("vern.analysis.documentSelector")
      )
        void refreshAll();
    }),
  );
  void refreshAll();

  return { findings: (uri) => controller.findings(uri.toString()), refreshAll };
}
