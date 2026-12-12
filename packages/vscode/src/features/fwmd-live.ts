// Spike (#237, prototype A): Obsidian-style live preview of `.fw.md` in the ordinary text editor, with
// TextEditorDecorationType only. Off by default (`vern.fwmdLive.enabled`). The text model is never touched, so undo,
// find, copy, git and every other extension still see the raw markup; the cost is what decorations cannot do (see
// docs/design/fwmd-live-decorations.md in vern-notes).
import * as vscode from "vscode";
import {
  cursorLines,
  type Injected,
  type Item,
  type LiveMarks,
  rendered,
  scanLive,
} from "../fwmd-live.ts";

type HideMode = "collapse" | "display" | "invisible" | "dim";

const HIDE_CSS: Record<HideMode, vscode.DecorationRenderOptions> = {
  // Collapses the glyphs' advance to nothing; Monaco's cursor maths still counts the characters.
  collapse: { textDecoration: "none; font-size: 0" },
  display: { textDecoration: "none; display: none" },
  // Keeps the width: nothing moves, the syntax just cannot be seen.
  invisible: { opacity: "0" },
  dim: { opacity: "0.35" },
};

export interface FwmdLiveStats {
  enabled: boolean;
  scans: number;
  scanMs: number[];
  applies: number;
  applyMs: number[];
  items: Record<string, number>;
}

const MAX_SAMPLES = 2000;

export function register(context: vscode.ExtensionContext): void {
  const cfg = () => vscode.workspace.getConfiguration("vern.fwmdLive");
  const enabled = () => cfg().get<boolean>("enabled", false);
  const hideMode = (): HideMode => {
    const m = cfg().get<string>("hide", "collapse");
    return m in HIDE_CSS ? (m as HideMode) : "collapse";
  };

  const mk = (o: vscode.DecorationRenderOptions) => vscode.window.createTextEditorDecorationType(o);
  let types = build(hideMode());
  function build(mode: HideMode) {
    const vernColor = new vscode.ThemeColor("vern.vernacularForeground");
    return {
      mode,
      hide: mk(HIDE_CSS[mode]),
      dim: mk({ opacity: "0.45" }),
      vern: mk({ color: vernColor }),
      bold: mk({ fontWeight: "bold" }),
      italic: mk({ fontStyle: "italic" }),
      h1: mk({ fontWeight: "bold", textDecoration: "none; font-size: 1.6em" }),
      h2: mk({ fontWeight: "bold", textDecoration: "none; font-size: 1.35em" }),
      h3: mk({ fontWeight: "bold", textDecoration: "none; font-size: 1.15em" }),
      before: mk({}),
      pad: mk({}),
      after: mk({}),
    };
  }

  interface Drawn {
    marks: LiveMarks;
    /** Ranges built once per text version. */
    ranges: Map<Item, vscode.Range>;
    version: number;
    key: string;
  }
  const drawn = new Map<string, Drawn>();
  const stats: FwmdLiveStats = {
    enabled: false,
    scans: 0,
    scanMs: [],
    applies: 0,
    applyMs: [],
    items: {},
  };
  const sample = (a: number[], ms: number) => {
    a.push(ms);
    if (a.length > MAX_SAMPLES) a.shift();
  };

  const rangeOf = (d: Drawn, i: Item) => {
    let r = d.ranges.get(i);
    if (!r) {
      r = new vscode.Range(i.line, i.start, i.line, i.end);
      d.ranges.set(i, r);
    }
    return r;
  };

  const injected = (
    d: Drawn,
    list: Injected[],
    cursor: ReadonlySet<number>,
    side: "before" | "after",
    style: vscode.ThemableDecorationAttachmentRenderOptions,
  ): vscode.DecorationOptions[] =>
    list
      .filter((i) => rendered(i, cursor))
      .map((i) => {
        const attach: vscode.ThemableDecorationAttachmentRenderOptions = {
          ...style,
          contentText: i.text,
          ...(i.width !== undefined ? { width: `${i.width}ch` } : {}),
        };
        return { range: rangeOf(d, i), renderOptions: { [side]: attach } };
      });

  function apply(editor: vscode.TextEditor, d: Drawn, cursor: ReadonlySet<number>): void {
    const pick = (list: Item[]) =>
      list.filter((i) => rendered(i, cursor)).map((i) => rangeOf(d, i));
    const m = d.marks;
    editor.setDecorations(types.hide, pick(m.hide));
    editor.setDecorations(types.dim, pick(m.dim));
    editor.setDecorations(types.vern, pick(m.vernacular));
    editor.setDecorations(types.bold, pick(m.bold));
    editor.setDecorations(types.italic, pick(m.italic));
    editor.setDecorations(types.h1, pick(m.heading[0]));
    editor.setDecorations(types.h2, pick(m.heading[1]));
    editor.setDecorations(types.h3, pick(m.heading[2]));
    const dimColor = new vscode.ThemeColor("descriptionForeground");
    editor.setDecorations(
      types.before,
      injected(d, m.before, cursor, "before", {
        color: dimColor,
        fontStyle: "italic",
        margin: "0 0.5ch 0 0",
      }),
    );
    // Padding after a token: an empty attachment of a fixed width in ch.
    editor.setDecorations(
      types.pad,
      m.pad
        .filter((i) => rendered(i, cursor))
        .map((i) => ({
          range: new vscode.Range(i.line, i.end, i.line, i.end),
          renderOptions: { after: { contentText: "\u00a0".repeat(i.width ?? 0) } },
        })),
    );
    editor.setDecorations(
      types.after,
      m.after
        .filter((i) => rendered(i, cursor))
        .map((i) => ({
          range: new vscode.Range(i.line, i.end, i.line, i.end),
          renderOptions: { after: { contentText: i.text, color: dimColor, fontStyle: "italic" } },
        })),
    );
  }

  function clear(editor: vscode.TextEditor): void {
    for (const [k, t] of Object.entries(types))
      if (k !== "mode") editor.setDecorations(t as vscode.TextEditorDecorationType, []);
  }

  function update(editor: vscode.TextEditor, rescan: boolean): void {
    if (editor.document.languageId !== "fwmd") return;
    const key = editor.document.uri.toString();
    if (!enabled()) {
      clear(editor);
      drawn.delete(key);
      return;
    }
    let d = drawn.get(key);
    if (!d || d.version !== editor.document.version || rescan) {
      const t0 = performance.now();
      const marks = scanLive(editor.document.getText());
      sample(stats.scanMs, performance.now() - t0);
      stats.scans++;
      d = { marks, ranges: new Map(), version: editor.document.version, key: "" };
      drawn.set(key, d);
      stats.items = {
        hide: marks.hide.length,
        dim: marks.dim.length,
        vernacular: marks.vernacular.length,
        bold: marks.bold.length,
        italic: marks.italic.length,
        heading: marks.heading.flat().length,
        before: marks.before.length,
        pad: marks.pad.length,
        after: marks.after.length,
      };
    }
    const cursor = cursorLines(
      editor.selections.map((s) => ({ start: s.start.line, end: s.end.line })),
    );
    const k = [...cursor].sort((a, b) => a - b).join(",");
    if (k === d.key && !rescan) return;
    d.key = k;
    const t0 = performance.now();
    apply(editor, d, cursor);
    sample(stats.applyMs, performance.now() - t0);
    stats.applies++;
  }

  const updateAll = (rescan = false) => {
    stats.enabled = enabled();
    for (const e of vscode.window.visibleTextEditors) update(e, rescan);
  };

  context.subscriptions.push(
    vscode.window.onDidChangeVisibleTextEditors(() => updateAll()),
    vscode.window.onDidChangeTextEditorSelection((e) => update(e.textEditor, false)),
    vscode.workspace.onDidChangeTextDocument((e) => {
      for (const ed of vscode.window.visibleTextEditors) {
        if (ed.document === e.document) update(ed, true);
      }
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (!e.affectsConfiguration("vern.fwmdLive")) return;
      if (hideMode() !== types.mode) {
        for (const ed of vscode.window.visibleTextEditors) clear(ed);
        for (const [k, t] of Object.entries(types))
          if (k !== "mode") (t as vscode.TextEditorDecorationType).dispose();
        types = build(hideMode());
        drawn.clear();
      }
      updateAll(true);
    }),
    vscode.commands.registerCommand("vern.fwmdLive.toggle", async () => {
      await cfg().update("enabled", !enabled(), vscode.ConfigurationTarget.Global);
    }),
    vscode.commands.registerCommand("vern.fwmdLive.stats", () => stats),
    {
      dispose: () => {
        for (const [k, t] of Object.entries(types))
          if (k !== "mode") (t as vscode.TextEditorDecorationType).dispose();
      },
    },
  );
  updateAll();
}
