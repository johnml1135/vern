import { type PanGlossEngine, SpellCache, SpellEngine } from "@vern/engine";
import * as vscode from "vscode";
import { LatestOnly } from "../latest-only.ts";
import {
  findMisspellings,
  type IncompleteSeverity,
  messageOf,
  quickFixes,
  type SpellFinding,
} from "../spell-checker.ts";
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
  /** Recheck every open vernacular document now (no debounce). */
  refreshAll(): Promise<void>;
}

const SOURCE = "Vern spell";
const CODE = "misspelled";

const settings = () => {
  const c = vscode.workspace.getConfiguration("vern.spell");
  return {
    enabled: c.get<boolean>("enabled") !== false,
    incomplete: (c.get<string>("incomplete") === "off" ? "off" : "hint") as IncompleteSeverity,
    debounceMs: Math.max(0, c.get<number>("debounceMs") ?? 500),
  };
};

/**
 * Squiggles on vernacular words the grammar does not accept (PanGloss `check`) and a quick fix per suggestion
 * (PanGloss `suggest`, asked only when the lightbulb is). Severity: `misspelled` is a Warning (the grammar being
 * incomplete is the usual cause); `incomplete` is a Hint, or off (`vern.spell.incomplete`).
 */
export function register(context: vscode.ExtensionContext, deps: SpellDeps): SpellFeature {
  const collection = vscode.languages.createDiagnosticCollection("vern-spell");
  const found = new Map<string, SpellFinding[]>();
  const runners = new Map<string, LatestOnly>();
  // Engines come and go with the pool; the cache is per project and drops itself when the grammar changes.
  const caches = new Map<string, SpellCache>();
  const spells = new Map<string, SpellEngine>();
  // The quiet state of a PanGloss without `check`: a status bar note, no popup, no diagnostics, no error.
  const notice = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 48);
  notice.text = "$(circle-slash) Vern spell";
  notice.tooltip =
    "Spell checking is not available with this PanGloss (its serve lacks the check op). Update the PanGloss pin.";

  async function spellOf(project: string): Promise<SpellEngine | undefined> {
    const engine = await deps.quietEngine(project);
    if (!engine) return undefined;
    const cache = caches.get(project) ?? new SpellCache();
    caches.set(project, cache);
    const spell = new SpellEngine(engine, { cache });
    spells.set(project, spell);
    return spell;
  }

  const eligible = (doc: vscode.TextDocument) =>
    settings().enabled &&
    deps.hasProject() &&
    (doc.uri.scheme === "file" || doc.uri.scheme === "untitled") &&
    deps.analysis()?.isVernDocument(doc) === true;

  async function check(doc: vscode.TextDocument, signal: AbortSignal): Promise<void> {
    const key = doc.uri.toString();
    if (!eligible(doc)) {
      clear(doc.uri);
      return;
    }
    const version = doc.version;
    const words = (await deps.analysis()?.quietWords(doc, signal)) ?? [];
    if (signal.aborted) return;
    const engines = new Map<string, SpellEngine>();
    const unavailable = new Set<string>();
    for (const p of new Set(words.map((w) => w.project))) {
      const s = await spellOf(p);
      if (s) engines.set(p, s);
    }
    const result = await findMisspellings(words, (p) => engines.get(p), {
      signal,
      incomplete: settings().incomplete,
      log: deps.log,
      onUnavailable: (p) => unavailable.add(p),
    });
    if (unavailable.size > 0) notice.show();
    else notice.hide();
    // A cancelled run, or a document that changed meanwhile, leaves the old diagnostics for the newer run to replace.
    if (!result || signal.aborted || doc.version !== version) return;
    found.set(key, result);
    collection.set(
      doc.uri,
      result.map((f) => {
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
    );
  }

  function clear(uri: vscode.Uri): void {
    runners.get(uri.toString())?.cancel();
    found.delete(uri.toString());
    collection.delete(uri);
  }

  function schedule(doc: vscode.TextDocument): void {
    const key = doc.uri.toString();
    const r = runners.get(key) ?? new LatestOnly(settings().debounceMs);
    runners.set(key, r);
    r.run((signal) => check(doc, signal));
  }

  async function refreshAll(): Promise<void> {
    for (const doc of vscode.workspace.textDocuments) {
      if (eligible(doc)) {
        const ac = new AbortController();
        await check(doc, ac.signal);
      } else clear(doc.uri);
    }
  }

  const provider: vscode.CodeActionProvider = {
    async provideCodeActions(doc, _range, ctx, token) {
      const mine = ctx.diagnostics.filter((d) => d.source === SOURCE && d.code === CODE);
      const actions: vscode.CodeAction[] = [];
      const abort = new AbortController();
      token.onCancellationRequested(() => abort.abort());
      for (const d of mine) {
        const word = doc.getText(d.range);
        const project = found
          .get(doc.uri.toString())
          ?.find((f) => doc.offsetAt(d.range.start) === f.start)?.project;
        if (project === undefined) continue;
        const spell = spells.get(project) ?? (await spellOf(project));
        if (!spell) continue;
        // Lazy: this is the only place `suggest` is asked.
        for (const fix of quickFixes(await spell.suggestions(word, abort.signal), word)) {
          const a = new vscode.CodeAction(fix.title, vscode.CodeActionKind.QuickFix);
          a.diagnostics = [d];
          if (fix.replacement !== undefined) {
            a.edit = new vscode.WorkspaceEdit();
            a.edit.replace(doc.uri, d.range, fix.replacement);
          }
          if (fix.disabled) a.disabled = { reason: fix.disabled };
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
    notice,
    { dispose: () => registration?.dispose() },
    {
      dispose: () => {
        for (const r of runners.values()) r.cancel();
      },
    },
    vscode.workspace.onDidOpenTextDocument((d) => schedule(d)),
    vscode.workspace.onDidChangeTextDocument((e) => {
      if (e.contentChanges.length > 0) schedule(e.document);
    }),
    vscode.workspace.onDidCloseTextDocument((d) => {
      clear(d.uri);
      runners.delete(d.uri.toString());
    }),
    deps.onEngineChange(() => void refreshAll()),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("vern.analysis.documentSelector")) registerActions();
      if (e.affectsConfiguration("vern.spell.debounceMs")) {
        for (const r of runners.values()) r.cancel();
        runners.clear();
      }
      if (
        e.affectsConfiguration("vern.spell") ||
        e.affectsConfiguration("vern.analysis.documentSelector")
      )
        void refreshAll();
    }),
  );
  for (const d of vscode.workspace.textDocuments) schedule(d);

  return { findings: (uri) => found.get(uri.toString()) ?? [], refreshAll };
}
