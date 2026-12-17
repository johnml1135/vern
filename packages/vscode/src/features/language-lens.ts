import {
  BreakdownTally,
  extractFiles,
  frontMatterFonts,
  type LensSpan,
  parseAppearance,
  sourceLabel,
  type VernacularAppearance,
} from "@vern/engine";
import * as vscode from "vscode";
import { loadCodeExtractors } from "../code-extractors.ts";
import type { LanguageHost } from "../language-host.ts";
import {
  LanguageLensController,
  type LensDoc,
  type LensState,
  lensPickItems,
  lensSpansInSlices,
  type VernacularLook,
  VernacularPainter,
  type WritingSystemKinds,
} from "../language-lens.ts";
import { inSlices, SLICE_ITEMS } from "../slices.ts";
import type { AcceptedShare } from "../spell-controller.ts";
import { languageStatus } from "../status.ts";
import {
  type ConfigureUi,
  configureVernacular,
  currentMarks,
  type PickItem,
} from "../vernacular-configure.ts";
import { writeProjectMarks } from "../vernacular-project.ts";
import {
  type DecorationSpec,
  LAYERS,
  MARK_FIELDS,
  type MarkLayer,
  resolveMarks,
  type VernacularMarks,
} from "../vernacular-style.ts";
import type { AnalysisFeature } from "./analysis.ts";
import type { ShownDocuments } from "./shown-documents.ts";

export interface LanguageLensDeps {
  /** Which documents are shown: the lens is painted on their text editors. */
  shown: ShownDocuments;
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
export const CONFIGURE = "vern.vernacular.configure";
const VERNACULAR = "vern.vernacular";
/** Cached decoration types for vernacular looks (one per colour, mark and font combination in use). */
const MAX_VERNACULAR_TYPES = 32;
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
/** What the status item shows, for the integration tests. */
export interface LanguageLensFeature {
  statusText(): string;
  statusTooltip(): string;
}

export function register(
  context: vscode.ExtensionContext,
  deps: LanguageLensDeps,
): LanguageLensFeature {
  const code = loadCodeExtractors(context.extensionPath);
  const item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 49);
  item.command = BREAKDOWN;
  const types = new Map<string, vscode.TextEditorDecorationType>();
  const codeLensChanged = new vscode.EventEmitter<void>();
  const docs = new Map<string, vscode.TextDocument>();

  // One decoration type per look (its JSON), made on first use; the painter empties the looks not in force, so a
  // setting change needs no reload.
  // The font rides in `textDecoration` after a `;` because a decoration has no fontFamily: see decorationSpec.
  const vernTypes = new Map<string, vscode.TextEditorDecorationType>();
  const vernTypeOf = (key: string, spec: DecorationSpec) => {
    let t = vernTypes.get(key);
    if (!t) {
      // A look is cached until deactivate; a long Configure session or many fonts could pile them up, so past
      // MAX_VERNACULAR_TYPES all are disposed and the open documents redrawn (which rebuilds only the looks in use).
      if (vernTypes.size >= MAX_VERNACULAR_TYPES) {
        for (const old of vernTypes.values()) old.dispose();
        vernTypes.clear();
        setTimeout(redrawAll, 0);
      }
      const { themeColor, ...css } = spec;
      t = vscode.window.createTextEditorDecorationType({
        ...css,
        ...(themeColor ? { color: new vscode.ThemeColor(themeColor) } : {}),
      });
      vernTypes.set(key, t);
    }
    return t;
  };

  // The project-file layer of each open document (its folder's `vernacular` and writing-system fonts, and the
  // file's own front-matter fonts), read with the spans; and the live preview of the Configure command.
  const projectLooks = new Map<
    string,
    { appearance: VernacularAppearance; fonts: Record<string, string>[] }
  >();
  let preview: Partial<VernacularMarks> | undefined;

  /** Every layer's stored value of the marks, highest precedence first (project, workspace, user). */
  const storedLayers = (resource: vscode.Uri | undefined, projectLayer: VernacularAppearance) => {
    const c = vscode.workspace.getConfiguration(VERNACULAR, resource);
    const pick = (which: "workspace" | "user"): VernacularAppearance => {
      const raw: Record<string, unknown> = {};
      for (const f of MARK_FIELDS) {
        const i = c.inspect(f);
        const v =
          which === "workspace" ? (i?.workspaceFolderValue ?? i?.workspaceValue) : i?.globalValue;
        if (v !== undefined) raw[f] = v;
      }
      return parseAppearance(raw, () => undefined); // an invalid value is dropped; the settings schema flags it
    };
    return { project: projectLayer, workspace: pick("workspace"), user: pick("user") };
  };

  const lookOf = (doc: vscode.TextDocument): VernacularLook => {
    const mine = projectLooks.get(doc.uri.toString());
    const l = storedLayers(doc.uri, mine?.appearance ?? {});
    const marks = { ...resolveMarks(LAYERS.map((k) => l[k])), ...preview };
    return { marks, fonts: mine?.fonts ?? [] };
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
      const project = await deps.languages.vernacularFor(file);
      projectLooks.set(doc.key, {
        appearance: project?.appearance ?? {},
        // The file's own front-matter font beats the project's for the same writing system.
        fonts: [frontMatterFonts(file.path, file.text), project?.fonts ?? {}],
      });
      const sources = read({ path: file.path, text: file.text });
      const version = doc.version;
      return lensSpansInSlices(
        e.extraction,
        sources,
        () => signal.aborted || doc.version !== version || doc.isClosed,
      );
    },
    tally: () => new BreakdownTally(),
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

  const painter = new VernacularPainter<vscode.TextDocument, vscode.TextEditor>({
    look: lookOf,
    writingSystems: () => deps.writingSystems(),
    length: (doc) => doc.offsetAt(doc.lineAt(Math.max(0, doc.lineCount - 1)).range.end),
    visible: (doc, editor) =>
      editor.visibleRanges.map((r) => [
        doc.offsetAt(new vscode.Position(Math.max(0, r.start.line - VISIBLE_MARGIN_LINES), 0)),
        doc.offsetAt(
          doc.lineAt(Math.min(doc.lineCount - 1, r.end.line + VISIBLE_MARGIN_LINES)).range.end,
        ),
      ]),
    set: (editor, key, spec, spans, doc) =>
      editor.setDecorations(
        vernTypeOf(key, spec),
        spans.map((x) => rangeOf(doc, x)),
      ),
    release: () => {
      for (const t of vernTypes.values()) t.dispose();
    },
  });

  /** The lens: a decoration type per language; a type with no spans (or the lens off) gets an empty list, which clears it. */
  function draw(doc: vscode.TextDocument, state: LensState | undefined): void {
    const shown = settings().enabled ? state : undefined;
    for (const [i, share] of (shown?.breakdown.shares ?? []).entries()) typeOf(share.language, i);
    const ticket = (drawTickets.get(doc.uri.toString()) ?? 0) + 1;
    drawTickets.set(doc.uri.toString(), ticket);
    const spans = shown?.spans ?? [];
    for (const editor of deps.shown.textEditors(doc)) {
      painter.paint(doc, editor, state);
      // A document of few spans is drawn here and now, as it always was.
      if (spans.length <= SLICE_ITEMS)
        for (const [language, type] of types)
          editor.setDecorations(
            type,
            spans.filter((s) => s.language === language).map((s) => rangeOf(doc, s)),
          );
    }
    if (spans.length > SLICE_ITEMS && shown) void drawLens(doc, shown, ticket);
  }

  /** The newest `draw` of each document: an older, slower one gives up when it finds itself passed. */
  const drawTickets = new Map<string, number>();

  /** The lens of a large document: the ranges are made a slice at a time, and set only when all are made, for the text they were made from. */
  async function drawLens(doc: vscode.TextDocument, state: LensState, ticket: number) {
    const key = doc.uri.toString();
    const ranges = new Map<string, vscode.Range[]>();
    const done = await inSlices(
      state.spans,
      (slice) => {
        for (const s of slice) {
          const held = ranges.get(s.language);
          if (held) held.push(rangeOf(doc, s));
          else ranges.set(s.language, [rangeOf(doc, s)]);
        }
      },
      () => doc.isClosed || doc.version !== state.version || drawTickets.get(key) !== ticket,
    );
    if (!done) return;
    for (const editor of deps.shown.textEditors(doc))
      for (const [language, type] of types) editor.setDecorations(type, ranges.get(language) ?? []);
  }

  const activeState = (): { doc: vscode.TextDocument; state: LensState } | undefined => {
    const doc = vscode.window.activeTextEditor?.document;
    const state = doc && controller.state(doc.uri.toString());
    return doc && state ? { doc, state } : undefined;
  };

  /** Whether the item is on screen: a hidden item keeps its last text, which is not on screen. */
  let itemShown = false;
  function refreshStatus(): void {
    const s = activeState();
    const v =
      s &&
      languageStatus(s.state.breakdown, {
        basis: s.state.basis,
        ...(s.state.assumed ? { assumed: s.state.assumed } : {}),
        ...(s.state.words ? { words: s.state.words } : {}),
        spellOff: vscode.workspace.getConfiguration("vern.spell").get<boolean>("enabled") === false,
      });
    itemShown = Boolean(v);
    if (!v) {
      item.hide();
      return;
    }
    item.text = v.text;
    item.tooltip = v.tooltip;
    item.show();
  }

  const redrawAll = () => {
    for (const [key, d] of docs) draw(d, controller.state(key));
  };

  /** `Vern: Configure Vernacular Font`: pick colour, marks and font with a live preview, then where to keep them. */
  async function configure(): Promise<void> {
    const doc = vscode.window.activeTextEditor?.document;
    const folder =
      (doc && vscode.workspace.getWorkspaceFolder(doc.uri)) ??
      vscode.workspace.workspaceFolders?.[0];
    const layers = storedLayers(
      doc?.uri,
      projectLooks.get(doc?.uri.toString() ?? "")?.appearance ?? {},
    );
    const targets: MarkLayer[] = [
      ...(folder ? (["project"] as const) : []),
      ...(vscode.workspace.workspaceFolders?.length ? (["workspace"] as const) : []),
      "user",
    ];
    const message = await configureVernacular({
      ui: quickPickUi(),
      current: currentMarks(layers),
      layers,
      targets,
      preview: (marks) => {
        preview = marks;
        redrawAll();
      },
      async save(target, marks) {
        if (target === "project") {
          if (!folder) throw new Error("no project folder is open");
          await writeProjectMarks(folder.uri.fsPath, marks);
          return; // the config watcher re-reads the file and redraws
        }
        const c = vscode.workspace.getConfiguration(VERNACULAR);
        const where =
          target === "workspace"
            ? vscode.ConfigurationTarget.Workspace
            : vscode.ConfigurationTarget.Global;
        for (const f of MARK_FIELDS) {
          await c.update(f, marks[f], where);
        }
      },
    }).catch((e: unknown) => {
      void vscode.window.showErrorMessage(
        `Vern: could not save the vernacular style: ${e instanceof Error ? e.message : String(e)}`,
      );
      return undefined;
    });
    if (message) void vscode.window.showInformationMessage(message);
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
        for (const t of types.values()) t.dispose();
        painter.dispose();
      },
    },
    vscode.commands.registerCommand(TOGGLE, toggle),
    vscode.commands.registerCommand(BREAKDOWN, breakdown),
    vscode.commands.registerCommand(CONFIGURE, configure),
    deps.onChange(refreshAll),
    deps.onAccepted((e) => controller.setAccepted(asDoc(e.document), e.share)),
    vscode.workspace.onDidOpenTextDocument((d) => schedule(d)),
    vscode.workspace.onDidChangeTextDocument((e) => {
      if (e.contentChanges.length > 0) schedule(e.document);
    }),
    vscode.workspace.onDidCloseTextDocument((d) => {
      projectLooks.delete(d.uri.toString());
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
      painter.scrolled(d, e.textEditor, controller.state(d.uri.toString()));
    }),
    // A tab switch or a text editor appearing: redraw from the spans already read.
    deps.shown.onDidChangeShown(redrawAll),
    deps.shown.onDidChangeEditors(redrawAll),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("vern.analysis.documentSelector")) registerProviders();
      if (e.affectsConfiguration("vern.spell.debounceMs")) controller.resetRunners();
      if (e.affectsConfiguration("vern.spell.enabled")) refreshStatus();
      if (e.affectsConfiguration(SECTION) || e.affectsConfiguration(VERNACULAR)) {
        for (const [key, d] of docs) draw(d, controller.state(key));
        codeLensChanged.fire();
      }
    }),
  );
  refreshAll();
  return {
    statusText: () => (itemShown ? String(item.text) : ""),
    statusTooltip: () => String(item.tooltip ?? ""),
  };
}

/** The Configure flow's QuickPick and InputBox, one at a time; Escape dismisses the whole flow. */
function quickPickUi(): ConfigureUi {
  function show<T>(
    o: { title: string; items: PickItem<T>[] },
    many: boolean,
    start: readonly T[],
    onActive?: (v: T) => void,
    onTicks?: (v: readonly T[]) => void,
  ): Promise<readonly T[] | undefined> {
    return new Promise((resolve) => {
      const qp = vscode.window.createQuickPick<vscode.QuickPickItem & { value: T }>();
      qp.title = o.title;
      qp.items = o.items;
      qp.canSelectMany = many;
      if (many) qp.selectedItems = qp.items.filter((i) => start.includes(i.value));
      else qp.activeItems = qp.items.filter((i) => start.includes(i.value));
      let done = false;
      const finish = (v: readonly T[] | undefined) => {
        if (done) return;
        done = true;
        qp.dispose();
        resolve(v);
      };
      qp.onDidChangeActive((a) => {
        const v = a[0]?.value;
        if (!many && v !== undefined) onActive?.(v);
      });
      qp.onDidChangeSelection((sel) => {
        if (many) onTicks?.(sel.map((i) => i.value));
      });
      qp.onDidAccept(() =>
        finish(many ? qp.selectedItems.map((i) => i.value) : qp.activeItems.map((i) => i.value)),
      );
      qp.onDidHide(() => finish(undefined));
      qp.show();
    });
  }
  return {
    async pick(o) {
      const r = await show(o, false, [o.active], o.onActive);
      return r?.[0];
    },
    pickMany: (o) => show(o, true, o.selected, undefined, o.onChange),
    input: async (o) =>
      vscode.window.showInputBox({
        title: o.title,
        prompt: o.prompt,
        value: o.value,
        validateInput: o.validate,
      }),
  };
}
