import {
  extractFiles,
  type LensSpan,
  languageBreakdown,
  lensSpans,
  sourceLabel,
} from "@vern/engine";
import * as vscode from "vscode";
import { loadCodeExtractors } from "../code-extractors.ts";
import type { LanguageHost } from "../language-host.ts";
import {
  LARGE_DOCUMENT_CHARS,
  LanguageLensController,
  type LensDoc,
  type LensState,
  lensPickItems,
  spansInRanges,
  type VernacularStyle,
  vernacularPlan,
  vernacularStyleOf,
  type WritingSystemKinds,
} from "../language-lens.ts";
import type { AcceptedShare } from "../spell-controller.ts";
import { languageStatus } from "../status.ts";
import type { AnalysisFeature } from "./analysis.ts";

export interface LanguageLensDeps {
  analysis(): AnalysisFeature | undefined;
  languages: LanguageHost;
  hasProject(): boolean;
  /** The open project's writing systems: which are vernacular and which analysis. */
  writingSystems(): readonly WritingSystemKinds[];
  /** The project or its language settings changed (the host already dropped its cached sources). */
  onChange: vscode.Event<void>;
  /** The accepted words of each finished spell check (features/spellcheck.ts), the data of the share (O30). */
  onAccepted: vscode.Event<{
    document: vscode.TextDocument;
    share: AcceptedShare | undefined;
  }>;
}

export const TOGGLE = "vern.languageLens.toggle";
export const BREAKDOWN = "vern.languageLens.breakdown";
const SECTION = "vern.languageLens";

// Theme chart colours, so no hard-coded colour: one per language, in breakdown order.
// The contributed colour of vernacular text (package.json "colors"); a user overrides it in workbench.colorCustomizations.
export const VERNACULAR_COLOR = "vern.vernacularForeground";
const PALETTE = ["charts.blue", "charts.orange", "charts.green", "charts.purple", "charts.red"];

type Doc = vscode.TextDocument & LensDoc;
const asDoc = (d: vscode.TextDocument): Doc =>
  Object.create(d, { key: { get: () => d.uri.toString() } });

/** Lines drawn beyond the screen each way in a large document, so a short scroll finds them drawn. */
const VISIBLE_MARGIN_LINES = 40;

const settings = () => {
  const c = vscode.workspace.getConfiguration(SECTION);
  return {
    enabled: c.get<boolean>("enabled") === true,
    codeLens: c.get<boolean>("codeLens") === true,
    vernacular: vernacularStyleOf(
      vscode.workspace.getConfiguration("vern.vernacular").get<string>("style"),
    ),
    debounceMs: Math.max(
      0,
      vscode.workspace.getConfiguration("vern.spell").get<number>("debounceMs") ?? 500,
    ),
  };
};

/**
 * Which language each span is in: a status bar item (the primary language, or "multilingual"; click for the
 * breakdown), an off-by-default lens (a dotted underline per language, hover with the language and where it
 * came from) and an off-by-default CodeLens per span. The share is that of the words PanGloss accepted per deciding language
 * (O30; the spell check's results, so it recomputes when a check finishes, after the spell-check debounce), and
 * until a check has answered the declared word characters per language. Sentence detection waits for PanGloss #916, so a span's language is its
 * declared one, or "(assumed) primary" where nothing is declared. Logic is in `LanguageLensController`.
 */
export function register(context: vscode.ExtensionContext, deps: LanguageLensDeps): void {
  const code = loadCodeExtractors(context.extensionPath);
  const item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 49);
  item.command = BREAKDOWN;
  const types = new Map<string, vscode.TextEditorDecorationType>();
  const codeLensChanged = new vscode.EventEmitter<void>();
  const docs = new Map<string, vscode.TextDocument>();

  // One decoration type per style, made on first use; the types not in force are emptied, so a setting change needs no reload.
  // Decorations cannot set a font family, so the front-matter `font` is not applied here.
  const vernTypes = new Map<VernacularStyle, vscode.TextEditorDecorationType>();
  const vernTypeOf = (style: Exclude<VernacularStyle, "off">) => {
    let t = vernTypes.get(style);
    if (!t) {
      t = vscode.window.createTextEditorDecorationType({
        ...(style !== "bold" ? { color: new vscode.ThemeColor(VERNACULAR_COLOR) } : {}),
        ...(style !== "color" ? { fontWeight: "bold" } : {}),
      });
      vernTypes.set(style, t);
    }
    return t;
  };

  const typeOf = (language: string, order: number) => {
    let t = types.get(language);
    if (!t) {
      t = vscode.window.createTextEditorDecorationType({
        borderStyle: "none none dotted none",
        borderWidth: "0 0 1px 0",
        borderColor: new vscode.ThemeColor(PALETTE[order % PALETTE.length] as string),
      });
      types.set(language, t);
    }
    return t;
  };

  const controller = new LanguageLensController<Doc>({
    debounceMs: () => settings().debounceMs,
    eligible: (doc) =>
      deps.hasProject() &&
      (doc.uri.scheme === "file" || doc.uri.scheme === "untitled") &&
      deps.analysis()?.isVernDocument(doc) === true,
    async spans(doc, signal) {
      const read = await deps.languages.sourcesResolver();
      if (!read) return undefined;
      const file = { path: doc.uri.fsPath, text: doc.getText(), languageId: doc.languageId };
      const [e] = await extractFiles([file], { code, signal });
      if (!e || !("extraction" in e)) return undefined;
      return lensSpans(e.extraction, read({ path: file.path, text: file.text }));
    },
    breakdown: languageBreakdown,
    publish: (doc, state) => {
      docs.set(doc.key, doc);
      draw(doc, state);
      refreshStatus();
      codeLensChanged.fire();
    },
    clear: (doc) => {
      draw(doc, undefined);
      docs.delete(doc.key);
      refreshStatus();
      codeLensChanged.fire();
    },
  });

  const rangeOf = (doc: vscode.TextDocument, s: LensSpan) =>
    new vscode.Range(doc.positionAt(s.start), doc.positionAt(s.end));

  /** The offsets an editor shows with a margin: the whole document unless it is large. */
  function drawnRanges(
    doc: vscode.TextDocument,
    editor: vscode.TextEditor,
  ): [number, number][] | undefined {
    if (doc.offsetAt(doc.lineAt(Math.max(0, doc.lineCount - 1)).range.end) <= LARGE_DOCUMENT_CHARS)
      return undefined;
    return editor.visibleRanges.map((r) => [
      doc.offsetAt(new vscode.Position(Math.max(0, r.start.line - VISIBLE_MARGIN_LINES), 0)),
      doc.offsetAt(
        doc.lineAt(Math.min(doc.lineCount - 1, r.end.line + VISIBLE_MARGIN_LINES)).range.end,
      ),
    ]);
  }

  /**
   * The vernacular decoration, from the spans the lens already read (no second extraction): empty for style `off`,
   * for a document the lens does not read, and outside the visible range of a large document.
   */
  function drawVernacular(
    doc: vscode.TextDocument,
    editor: vscode.TextEditor,
    state: LensState | undefined,
  ): void {
    const ranges = drawnRanges(doc, editor);
    const plan = vernacularPlan(state?.spans, settings().vernacular, deps.writingSystems(), ranges);
    for (const s of ["color", "bold", "colorBold"] as const)
      editor.setDecorations(
        vernTypeOf(s),
        plan[s].map((x) => rangeOf(doc, x)),
      );
  }

  /** The lens: a decoration type per language; a type with no spans (or the lens off) gets an empty list, which clears it. */
  function draw(doc: vscode.TextDocument, state: LensState | undefined): void {
    const shown = settings().enabled ? state : undefined;
    for (const [i, share] of (shown?.breakdown.shares ?? []).entries()) typeOf(share.language, i);
    for (const editor of vscode.window.visibleTextEditors) {
      if (editor.document.uri.toString() !== doc.uri.toString()) continue;
      drawVernacular(doc, editor, state);
      for (const [language, type] of types) {
        const spans = (shown?.spans ?? []).filter((s) => s.language === language);
        editor.setDecorations(
          type,
          spans.map((s) => rangeOf(doc, s)),
        );
      }
    }
  }

  const activeState = (): { doc: vscode.TextDocument; state: LensState } | undefined => {
    const doc = vscode.window.activeTextEditor?.document;
    const state = doc && controller.state(doc.uri.toString());
    return doc && state ? { doc, state } : undefined;
  };

  function refreshStatus(): void {
    const s = activeState();
    const v =
      s &&
      languageStatus(s.state.breakdown, {
        basis: s.state.basis,
        ...(s.state.assumed ? { assumed: s.state.assumed } : {}),
      });
    if (!v) {
      item.hide();
      return;
    }
    item.text = v.text;
    item.tooltip = v.tooltip;
    item.show();
  }

  const schedule = (d: vscode.TextDocument, delay?: number) => controller.schedule(asDoc(d), delay);
  const refreshAll = () => {
    for (const d of vscode.workspace.textDocuments) if (!d.isClosed) schedule(d, 0);
  };

  async function breakdown(): Promise<void> {
    const s = activeState();
    if (!s) {
      void vscode.window.showInformationMessage("Vern: no language breakdown for this document.");
      return;
    }
    await vscode.window.showQuickPick(lensPickItems(s.state.breakdown, s.state.basis), {
      title: "Languages in this document",
    });
  }

  async function toggle(): Promise<void> {
    const c = vscode.workspace.getConfiguration(SECTION);
    await c.update("enabled", !settings().enabled, vscode.ConfigurationTarget.Global);
  }

  const selector = (): vscode.DocumentSelector =>
    vscode.workspace
      .getConfiguration("vern")
      .get<vscode.DocumentFilter[]>("analysis.documentSelector") ?? [];
  const spanAt = (doc: vscode.TextDocument, pos: vscode.Position) => {
    const offset = doc.offsetAt(pos);
    return controller
      .state(doc.uri.toString())
      ?.spans.find((s) => s.start <= offset && offset < s.end);
  };

  let hover: vscode.Disposable | undefined;
  let lenses: vscode.Disposable | undefined;
  const registerProviders = () => {
    hover?.dispose();
    lenses?.dispose();
    hover = vscode.languages.registerHoverProvider(selector(), {
      provideHover(doc, pos) {
        if (!settings().enabled) return undefined;
        const s = spanAt(doc, pos);
        if (!s) return undefined;
        return new vscode.Hover(`**${s.language}** (${sourceLabel(s.source)})`, rangeOf(doc, s));
      },
    });
    lenses = vscode.languages.registerCodeLensProvider(selector(), {
      onDidChangeCodeLenses: codeLensChanged.event,
      provideCodeLenses(doc) {
        if (!settings().codeLens) return [];
        return (controller.state(doc.uri.toString())?.spans ?? []).map(
          (s) =>
            new vscode.CodeLens(rangeOf(doc, s), {
              title: `${s.language} (${sourceLabel(s.source)})`,
              command: BREAKDOWN,
            }),
        );
      },
    });
  };
  registerProviders();

  context.subscriptions.push(
    item,
    codeLensChanged,
    { dispose: () => controller.dispose() },
    { dispose: () => hover?.dispose() },
    { dispose: () => lenses?.dispose() },
    {
      dispose: () => {
        for (const t of [...types.values(), ...vernTypes.values()]) t.dispose();
      },
    },
    vscode.commands.registerCommand(TOGGLE, toggle),
    vscode.commands.registerCommand(BREAKDOWN, breakdown),
    deps.onChange(refreshAll),
    deps.onAccepted((e) => controller.setAccepted(asDoc(e.document), e.share)),
    vscode.workspace.onDidOpenTextDocument((d) => schedule(d)),
    vscode.workspace.onDidChangeTextDocument((e) => {
      if (e.contentChanges.length > 0) schedule(e.document);
    }),
    vscode.workspace.onDidCloseTextDocument((d) => {
      controller.forget(d.uri.toString());
      draw(d, undefined);
      docs.delete(d.uri.toString());
    }),
    vscode.window.onDidChangeActiveTextEditor((e) => {
      if (e) schedule(e.document);
      refreshStatus();
    }),
    // Scrolling a large document redraws from the spans already read.
    vscode.window.onDidChangeTextEditorVisibleRanges((e) => {
      const d = e.textEditor.document;
      const state = controller.state(d.uri.toString());
      if (state) drawVernacular(d, e.textEditor, state);
    }),
    vscode.window.onDidChangeVisibleTextEditors(() => {
      for (const [key, d] of docs) draw(d, controller.state(key));
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("vern.analysis.documentSelector")) registerProviders();
      if (e.affectsConfiguration("vern.spell.debounceMs")) controller.resetRunners();
      if (e.affectsConfiguration(SECTION) || e.affectsConfiguration("vern.vernacular")) {
        for (const [key, d] of docs) draw(d, controller.state(key));
        codeLensChanged.fire();
      }
    }),
  );
  refreshAll();
}
