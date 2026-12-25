import {
  BreakdownTally,
  frontMatterFonts,
  type LanguageSources,
  type LensSpan,
  lensSpans,
  parseAppearance,
  sourceLabel,
  type VernacularAppearance,
} from "@vern/engine";
import type { BlockOutline } from "@vern/extract";
import * as vscode from "vscode";
import { loadCodeExtractors } from "../code-extractors.ts";
import type { LanguageHost } from "../language-host.ts";
import {
  LanguageLensController,
  type LensDoc,
  type LensState,
  lensPickItems,
  spansInRanges,
  type VernacularLook,
  VernacularPainter,
  type WritingSystemKinds,
} from "../language-lens.ts";
import { type OpenDocuments, VISIBLE_MARGIN_LINES } from "../open-documents.ts";
import { type PreparedDocumentBlocks, prepareDocumentBlocks } from "../open-documents-adapter.ts";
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
import type { EditorView } from "./editors.ts";
import type { ShownDocuments } from "./shown-documents.ts";

export interface LanguageLensDeps {
  /** Which documents are shown: the lens is painted on their text editors and (on FWMD 0.8.0+) Rich editors. */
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
  /** Open document records, cached outlines, and the shared slice scheduler. */
  openDocs: OpenDocuments<vscode.TextDocument>;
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

interface Doc extends LensDoc {
  readonly textDoc: vscode.TextDocument;
}
const asDoc = (d: vscode.TextDocument): Doc => ({
  key: d.uri.toString(),
  textDoc: d,
  get version() {
    return d.version;
  },
  get isClosed() {
    return d.isClosed;
  },
});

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

interface DocBlockCache {
  headText: string;
  blocks: Map<string, readonly LensSpan[]>;
}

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
  const colors = new Map<string, string>();
  const liveOutlined = new Set<string>();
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
  // file's own front-matter fonts), read with the visible blocks; and the live preview of the Configure command.
  const projectLooks = new Map<
    string,
    { appearance: VernacularAppearance; fonts: Record<string, string>[] }
  >();
  // Block-relative LensSpan cache per open document, keyed by Block.key. Never persisted to disk.
  const blockCaches = new Map<string, DocBlockCache>();
  let preview: Partial<VernacularMarks> | undefined;

  const clearCaches = () => {
    blockCaches.clear();
    projectLooks.clear();
  };

  /** Prunes stale keys from `doc`'s block cache, or resets it if `headText` (front-matter sources) changed. */
  const docBlockCache = (
    key: string,
    headText: string,
    outline: BlockOutline,
  ): Map<string, readonly LensSpan[]> => {
    let entry = blockCaches.get(key);
    if (!entry || entry.headText !== headText) {
      entry = { headText, blocks: new Map() };
      blockCaches.set(key, entry);
      return entry.blocks;
    }
    if (entry.blocks.size > 0) {
      const keep = new Set<string>();
      for (const b of outline.blocks) {
        if (entry.blocks.has(b.key)) keep.add(b.key);
      }
      for (const k of entry.blocks.keys()) {
        if (!keep.has(k)) entry.blocks.delete(k);
      }
    }
    return entry.blocks;
  };

  /**
   * Returns file-offset `LensSpan`s for block `idx`, reading from the block-relative cache on `Block.key` hit or
   * parsing the block through the shared `SliceScheduler` (`checkAnyway: false`) on miss. Returns `undefined` when aborted.
   */
  const readBlockSpans = async (
    cache: Map<string, readonly LensSpan[]>,
    blocks: PreparedDocumentBlocks,
    idx: number,
    sources: LanguageSources,
    signal: AbortSignal,
  ): Promise<LensSpan[] | undefined> => {
    const block = blocks.outline.blocks[idx];
    if (!block) return [];
    let rel = cache.get(block.key);
    if (rel === undefined) {
      const reading = await blocks.readBlock(idx, {
        signal,
        checkAnyway: false,
        priority: "interactive",
      });
      if (!reading || signal.aborted) return undefined;
      const raw = reading.skipped ? [] : lensSpans(reading, sources);
      // Block.key excludes block.start, so cache block-relative offsets and shift by +block.start on read.
      rel = raw.map((s) => ({
        ...s,
        start: s.start - block.start,
        end: s.end - block.start,
      }));
      cache.set(block.key, rel);
    }
    return rel.map((s) => ({
      ...s,
      start: s.start + block.start,
      end: s.end + block.start,
    }));
  };

  const prepareDocument = async (textDoc: vscode.TextDocument, signal: AbortSignal) => {
    const read = await deps.languages.sourcesResolver();
    if (!read || !deps.hasProject() || signal.aborted) return undefined;
    const blocks = await prepareDocumentBlocks(deps.openDocs, textDoc, code, {
      signal,
      priority: "interactive",
    });
    if (!blocks || !deps.hasProject()) return undefined;
    const isCurrent = () => deps.hasProject() && blocks.isCurrent(signal);
    if (!isCurrent()) return undefined;
    const sources = read({ path: textDoc.uri.fsPath, text: blocks.headText });
    const cache = docBlockCache(textDoc.uri.toString(), blocks.headText, blocks.outline);
    return { blocks, sources, cache, isCurrent };
  };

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
      const color = PALETTE[order % PALETTE.length] as string;
      colors.set(language, color);
      t = vscode.window.createTextEditorDecorationType({
        borderStyle: "none none dotted none",
        borderWidth: "0 0 1px 0",
        borderColor: new vscode.ThemeColor(color),
      });
      types.set(language, t);
    }
    return t;
  };

  const controller = new LanguageLensController<Doc>({
    debounceMs: () => settings().debounceMs,
    eligible: (doc) =>
      deps.hasProject() &&
      (doc.textDoc.uri.scheme === "file" || doc.textDoc.uri.scheme === "untitled") &&
      deps.analysis()?.isVernDocument(doc.textDoc) === true &&
      deps.shown.views(doc.textDoc).length > 0,
    async spans(doc, signal) {
      const textDoc = doc.textDoc;
      if (!deps.hasProject() || deps.shown.views(textDoc).length === 0) return undefined;
      const prepared = await prepareDocument(textDoc, signal);
      if (!prepared) return undefined;
      const editors = deps.shown.views(textDoc);
      if (editors.length === 0) return undefined;
      const project = await deps.languages.vernacularFor({
        path: textDoc.uri.fsPath,
        text: prepared.blocks.headText,
      });
      if (!prepared.isCurrent()) return undefined;
      projectLooks.set(doc.key, {
        appearance: project?.appearance ?? {},
        // The file's own front-matter font beats the project's for the same writing system.
        fonts: [
          frontMatterFonts(textDoc.uri.fsPath, prepared.blocks.headText),
          project?.fonts ?? {},
        ],
      });
      const indices = prepared.blocks.visibleBlocks(editors);
      if (indices.length === 0) return [];
      const out: LensSpan[] = [];
      for (const idx of indices) {
        if (signal.aborted) return undefined;
        const spans = await readBlockSpans(
          prepared.cache,
          prepared.blocks,
          idx,
          prepared.sources,
          signal,
        );
        if (!spans) return undefined;
        for (const s of spans) out.push(s);
      }
      return out;
    },
    tally: () => new BreakdownTally(),
    publish: (doc, state) => {
      docs.set(doc.key, doc.textDoc);
      draw(doc.textDoc, state);
      refreshStatus();
      codeLensChanged.fire();
    },
    clear: (doc) => {
      draw(doc.textDoc, undefined);
      docs.delete(doc.key);
      refreshStatus();
      codeLensChanged.fire();
    },
  });

  const rangeOf = (doc: vscode.TextDocument, s: LensSpan) =>
    new vscode.Range(doc.positionAt(s.start), doc.positionAt(s.end));

  const editorVisibleOffsets = (
    doc: vscode.TextDocument,
    editor: EditorView,
  ): [number, number][] => {
    const lastLine = Math.max(0, doc.lineCount - 1);
    return editor.visibleRanges.map((r) => [
      doc.offsetAt(new vscode.Position(Math.max(0, r.start.line - VISIBLE_MARGIN_LINES), 0)),
      doc.offsetAt(doc.lineAt(Math.min(lastLine, r.end.line + VISIBLE_MARGIN_LINES)).range.end),
    ]);
  };

  const painter = new VernacularPainter<vscode.TextDocument, vscode.TextEditor>({
    look: lookOf,
    writingSystems: () => deps.writingSystems(),
    visible: editorVisibleOffsets,
    set: (editor, key, spec, spans, doc) =>
      editor.setDecorations(
        vernTypeOf(key, spec),
        spans.map((x) => rangeOf(doc, x)),
      ),
    release: () => {
      for (const t of vernTypes.values()) t.dispose();
    },
  });

  const drawLensTypes = (
    doc: vscode.TextDocument,
    editor: vscode.TextEditor,
    shown: LensState | undefined,
  ): void => {
    const spans = shown?.spans ?? [];
    const visibleSpans =
      spans.length === 0 ? [] : spansInRanges(spans, editorVisibleOffsets(doc, editor));
    for (const [language, type] of types)
      editor.setDecorations(
        type,
        visibleSpans.filter((s) => s.language === language).map((s) => rangeOf(doc, s)),
      );
  };

  const drawLiveLens = (doc: vscode.TextDocument, shown: LensState | undefined): void => {
    const key = doc.uri.toString();
    if (!deps.shown.editors.hasLiveDecorations()) {
      liveOutlined.delete(key);
      return;
    }
    const liveEditors = deps.shown.editors.live().filter((e) => e.document.uri.toString() === key);
    const spans = shown?.spans ?? [];
    if (liveEditors.length === 0 || spans.length === 0) {
      if (liveOutlined.delete(key)) {
        deps.shown.editors.setLiveDecorations(doc.uri, "vern.lens", []);
      }
      return;
    }
    const visibleSpans = spansInRanges(
      spans,
      liveEditors.flatMap((e) => editorVisibleOffsets(doc, e)),
    );
    const liveRanges = visibleSpans.flatMap((s) => {
      const color = colors.get(s.language);
      return color ? [{ range: rangeOf(doc, s), style: "underline" as const, color }] : [];
    });
    if (liveRanges.length > 0) liveOutlined.add(key);
    else liveOutlined.delete(key);
    deps.shown.editors.setLiveDecorations(doc.uri, "vern.lens", liveRanges);
  };

  /** The lens: a decoration type per language; a type with no spans (or the lens off) gets an empty list, which clears it. */
  function draw(doc: vscode.TextDocument, state: LensState | undefined): void {
    const shown = settings().enabled ? state : undefined;
    for (const [i, share] of (shown?.breakdown.shares ?? []).entries()) typeOf(share.language, i);
    for (const editor of deps.shown.textEditors(doc)) {
      painter.paint(doc, editor, state);
      drawLensTypes(doc, editor, shown);
    }
    drawLiveLens(doc, shown);
  }

  const activeState = (): { doc: vscode.TextDocument; state: LensState } | undefined => {
    const doc = deps.shown.editors.active()?.document;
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

  const clearAll = () => {
    clearCaches();
    controller.resetRunners();
    for (const [key, d] of [...docs]) {
      controller.forget(key);
      draw(d, undefined);
      docs.delete(key);
    }
    for (const editor of vscode.window.visibleTextEditors) {
      painter.paint(editor.document, editor, undefined);
      for (const type of types.values()) editor.setDecorations(type, []);
    }
    for (const key of [...liveOutlined]) {
      liveOutlined.delete(key);
      deps.shown.editors.setLiveDecorations(key, "vern.lens", []);
    }
    for (const editor of deps.shown.editors.live()) {
      deps.shown.editors.setLiveDecorations(editor.document.uri, "vern.lens", []);
    }
    refreshStatus();
    codeLensChanged.fire();
  };

  /** `Vern: Configure Vernacular Font`: pick colour, marks and font with a live preview, then where to keep them. */
  async function configure(): Promise<void> {
    const doc = deps.shown.editors.active()?.document;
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
    if (!deps.hasProject()) {
      clearAll();
      return;
    }
    for (const d of vscode.workspace.textDocuments) {
      if (!d.isClosed && deps.shown.views(d).length > 0) schedule(d, 0);
    }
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

  let hover: vscode.Disposable | undefined;
  let lenses: vscode.Disposable | undefined;
  const registerProviders = () => {
    hover?.dispose();
    lenses?.dispose();
    hover = vscode.languages.registerHoverProvider(selector(), {
      async provideHover(doc, pos, token) {
        if (
          !settings().enabled ||
          !deps.hasProject() ||
          doc.isClosed ||
          token.isCancellationRequested
        )
          return undefined;
        const rec = deps.openDocs.ensure(doc);
        if (!rec) return undefined;
        const scoped = rec.scope(token);
        try {
          const prepared = await prepareDocument(doc, scoped.signal);
          if (!prepared || token.isCancellationRequested) return undefined;
          const offset = doc.offsetAt(pos);
          const idx = prepared.blocks.outline.indexAt(offset);
          if (idx < 0) return undefined;
          const spans = await readBlockSpans(
            prepared.cache,
            prepared.blocks,
            idx,
            prepared.sources,
            scoped.signal,
          );
          if (!spans || token.isCancellationRequested || !prepared.isCurrent()) return undefined;
          const s = spans.find((x) => x.start <= offset && offset < x.end);
          if (!s) return undefined;
          return new vscode.Hover(`**${s.language}** (${sourceLabel(s.source)})`, rangeOf(doc, s));
        } finally {
          scoped.dispose();
        }
      },
    });
    lenses = vscode.languages.registerCodeLensProvider(selector(), {
      onDidChangeCodeLenses: codeLensChanged.event,
      provideCodeLenses(doc) {
        if (!settings().codeLens || !deps.hasProject()) return [];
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

  const shownChanged = () => {
    redrawAll();
    if (!deps.hasProject()) return;
    for (const d of vscode.workspace.textDocuments) {
      if (!d.isClosed && deps.shown.views(d).length > 0) schedule(d, 0);
    }
  };

  context.subscriptions.push(
    item,
    codeLensChanged,
    { dispose: () => controller.dispose() },
    deps.openDocs.onInvalidate(() => {
      clearCaches();
      refreshAll();
    }),
    deps.openDocs.onClose((rec) => {
      blockCaches.delete(rec.key);
    }),
    { dispose: () => hover?.dispose() },
    { dispose: () => lenses?.dispose() },
    {
      dispose: () => {
        for (const key of [...liveOutlined]) {
          liveOutlined.delete(key);
          deps.shown.editors.setLiveDecorations(key, "vern.lens", []);
        }
        for (const t of types.values()) t.dispose();
        painter.dispose();
      },
    },
    vscode.commands.registerCommand(TOGGLE, toggle),
    vscode.commands.registerCommand(BREAKDOWN, breakdown),
    vscode.commands.registerCommand(CONFIGURE, configure),
    deps.onChange(() => {
      clearCaches();
      refreshAll();
    }),
    deps.onAccepted((e) => controller.setAccepted(asDoc(e.document), e.share)),
    vscode.workspace.onDidOpenTextDocument((d) => {
      if (deps.shown.views(d).length > 0) schedule(d);
    }),
    vscode.workspace.onDidChangeTextDocument((e) => {
      if (e.contentChanges.length > 0 && deps.shown.views(e.document).length > 0)
        schedule(e.document);
    }),
    vscode.workspace.onDidCloseTextDocument((d) => {
      const key = d.uri.toString();
      blockCaches.delete(key);
      projectLooks.delete(key);
      controller.forget(key);
      draw(d, undefined);
      docs.delete(key);
    }),
    deps.shown.editors.onDidChangeActive((e) => {
      if (e && deps.shown.views(e.document).length > 0) schedule(e.document, 0);
      refreshStatus();
    }),
    deps.shown.editors.onDidChangeVisibleRanges((e) => {
      const d = e.document;
      const state = controller.state(d.uri.toString());
      const shown = settings().enabled && state?.version === d.version ? state : undefined;
      if (!e.live) {
        painter.scrolled(d, e as vscode.TextEditor, state);
        drawLensTypes(d, e as vscode.TextEditor, shown);
      } else {
        drawLiveLens(d, shown);
      }
      if (deps.shown.views(d).length > 0) schedule(d, 0);
    }),
    // A tab switch or a text editor appearing: redraw from cached spans and read any newly visible documents.
    deps.shown.onDidChangeShown(shownChanged),
    deps.shown.onDidChangeEditors(shownChanged),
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
