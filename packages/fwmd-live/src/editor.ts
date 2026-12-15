// The live-preview editor as a host-agnostic component: CodeMirror 6 with the fwmd language, the live decorations,
// collab sync against the host's `DocAuthority`, diagnostics, hover and quick fixes asked of the host.
import { collab, getSyncedVersion, receiveUpdates, sendableUpdates } from "@codemirror/collab";
import { defaultKeymap, indentWithTab } from "@codemirror/commands";
import { type Diagnostic, linter, setDiagnostics } from "@codemirror/lint";
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search";
import { ChangeSet, Compartment, EditorState, Text, Transaction } from "@codemirror/state";
import {
  drawSelection,
  EditorView,
  hoverTooltip,
  keymap,
  showPanel,
  type Tooltip,
  ViewPlugin,
} from "@codemirror/view";
import { DEFAULT_CONFIG, type LiveConfig, liveConfig, setLiveConfig } from "./config.ts";
import { focused, livePreview, liveStats, revealSpec, setFocused } from "./decorations.ts";
import { findingsNote } from "./diagnostics-cap.ts";
import { safeHoverPosition, sanitizeHoverHtml } from "./hover-guard.ts";
import { glossLabels, setGlossLabels } from "./labels.ts";
import { fwmdMarkdown } from "./lezer.ts";
import { openPicker } from "./picker.ts";
import {
  ariaKeys,
  glossChanges,
  glossSiteAt,
  linkChange,
  linkRefusal,
  linkWords,
  morphemeAt,
  morphemeGlossChange,
  pickerHint,
  pickerKeys,
  pictureRefusal,
  SPANS_LINES,
  spansLines,
} from "./pickers.ts";
import { pictureLookup } from "./picture.ts";
import type {
  HostToWeb,
  Request,
  Response,
  WebToHost,
  WireAction,
  WireDiagnostic,
} from "./protocol.ts";
import { queryResults, setQueryResults } from "./queries.ts";
import { cardStats } from "./widgets.ts";

/**
 * Focus anywhere inside the editor's own DOM counts (the search panel is part of it): a match the search selects
 * must show its source, and the content alone has no focus then.
 */
const focusWithin = ViewPlugin.define((view) => {
  const set = (on: boolean) => {
    if (view.state.field(focused) !== on)
      queueMicrotask(() => view.dispatch({ effects: setFocused.of(on) }));
  };
  const onIn = () => set(true);
  const onOut = (e: FocusEvent) => {
    if (!(e.relatedTarget instanceof Node) || !view.dom.contains(e.relatedTarget)) set(false);
  };
  view.dom.addEventListener("focusin", onIn);
  view.dom.addEventListener("focusout", onOut);
  return {
    destroy() {
      view.dom.removeEventListener("focusin", onIn);
      view.dom.removeEventListener("focusout", onOut);
    },
  };
});

export interface FwmdEditor {
  receive(msg: HostToWeb): void;
  /** Decoration rebuild counts and times, for the harness. */
  readonly stats: typeof liveStats;
  /** Cards built (gloss, table, fence) and the time they took. */
  readonly cards: typeof cardStats;
  readonly view: EditorView | undefined;
  destroy(): void;
}

const SEVERITY = { 1: "error", 2: "warning", 3: "info", 4: "hint" } as const;

/**
 * The text changes that turn `before` into `after`, by whole lines: lines both texts share stay where they are, so
 * typing between two distant changes keeps its place. A text too big for the line table is one changed stretch.
 */
function lineChanges(
  before: string,
  after: string,
): { from: number; to: number; insert: string }[] {
  const a = before.split("\n");
  const b = after.split("\n");
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (
    tail < a.length - head &&
    tail < b.length - head &&
    a[a.length - 1 - tail] === b[b.length - 1 - tail]
  )
    tail++;
  const n = a.length - head - tail;
  const m = b.length - head - tail;
  const offsets = (lines: string[]) => {
    const out = [0];
    for (const l of lines) out.push((out.at(-1) ?? 0) + l.length + 1);
    return out;
  };
  const oa = offsets(a);
  const ob = offsets(b);
  const stretch = (i: number, j: number, i2: number, j2: number) => ({
    from: Math.min(oa[i] ?? 0, before.length),
    to: Math.min(oa[i2] ?? 0, before.length),
    insert: after.slice(Math.min(ob[j] ?? 0, after.length), Math.min(ob[j2] ?? 0, after.length)),
  });
  if (n === 0 && m === 0) return [];
  if (n * m > 4_000_000) return [stretch(head, head, head + n, head + m)];
  // Longest common subsequence of the middle lines.
  const w = m + 1;
  const table = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      table[i * w + j] =
        a[head + i] === b[head + j]
          ? (table[(i + 1) * w + j + 1] ?? 0) + 1
          : Math.max(table[(i + 1) * w + j] ?? 0, table[i * w + j + 1] ?? 0);
  const out: { from: number; to: number; insert: string }[] = [];
  let i = 0;
  let j = 0;
  let si = -1;
  let sj = -1;
  const close = () => {
    if (si >= 0) out.push(stretch(head + si, head + sj, head + i, head + j));
    si = -1;
  };
  while (i < n || j < m) {
    if (i < n && j < m && a[head + i] === b[head + j]) {
      close();
      i++;
      j++;
    } else {
      if (si < 0) {
        si = i;
        sj = j;
      }
      if (j >= m || (i < n && (table[(i + 1) * w + j] ?? 0) >= (table[i * w + j + 1] ?? 0))) i++;
      else j++;
    }
  }
  close();
  return out;
}

/**
 * The changes typed but not yet confirmed, moved from the confirmed text `base` onto `next` (the host's new text):
 * a three-way merge in which the host's changes are the line differences between `base` and `next`.
 */
function unconfirmedOver(state: EditorState, base: Text, next: string): ChangeSet | undefined {
  const updates = sendableUpdates(state);
  if (updates.length === 0) return undefined;
  const mine = updates.map((u) => u.changes).reduce((a, b) => a.compose(b));
  if (mine.length !== base.length) return undefined;
  const before = base.toString();
  // Typing is never lost to a bad diff: a table that does not rebuild `next` falls back to one changed stretch.
  let theirs = ChangeSet.of(lineChanges(before, next), before.length);
  if (theirs.apply(base).toString() !== next) {
    let start = 0;
    while (start < before.length && start < next.length && before[start] === next[start]) start++;
    let end = 0;
    while (
      end < before.length - start &&
      end < next.length - start &&
      before[before.length - 1 - end] === next[next.length - 1 - end]
    )
      end++;
    theirs = ChangeSet.of(
      { from: start, to: before.length - end, insert: next.slice(start, next.length - end) },
      before.length,
    );
  }
  return mine.map(theirs);
}

export interface FwmdEditorOptions {
  /**
   * How long typing must pause before it is pushed to the document (milliseconds). The document makes one undo step
   * of each push, so a burst of typing is one step, as in VS Code's own editor. 0 pushes every change at once.
   */
  pushDelayMs?: number;
}

export function createFwmdEditor(
  parent: HTMLElement,
  send: (msg: WebToHost) => void,
  options: FwmdEditorOptions = {},
): FwmdEditor {
  const pushDelayMs = options.pushDelayMs ?? 0;
  let pushTimer: ReturnType<typeof setTimeout> | undefined;
  /** Flushes the host asked for (on save) that are waiting for the typing to reach the document. */
  const flushes: number[] = [];
  let view: EditorView | undefined;
  // A document the host will not change: typing is blocked and the page says why, instead of resetting on every key.
  const access = new Compartment();
  const notice = document.createElement("div");
  notice.className = "cm-fw-readonly";
  notice.setAttribute("role", "status");
  notice.textContent =
    "VS Code refused the edit, so this file cannot be edited here now. Edit it in the text editor, or reopen it.";
  notice.hidden = true;
  parent.prepend(notice);
  // Structured edits (#274): buttons and keys that open the pickers; the edit is ordinary text in the document.
  const toolbar = document.createElement("div");
  toolbar.className = "cm-fw-toolbar";
  toolbar.setAttribute("role", "toolbar");
  toolbar.setAttribute("aria-label", "Structured edits");
  const flash = document.createElement("span");
  flash.className = "cm-fw-toolbar-note";
  flash.setAttribute("role", "status");
  const say = (text: string) => {
    flash.textContent = text;
  };
  // The keys are VS Code keybindings (the page binds none of them, so the webview hands them to VS Code), named here.
  const mac = /Mac|iPhone|iPad/.test(navigator.platform);
  const KEYS = pickerKeys(mac);
  const LINK_TITLE = `Insert or change a link to a Guide section, text or lexicon entry (${KEYS.link})`;
  const PICTURE_TITLE = `Insert a picture from a file in the workspace at the caret; the file is not copied (${KEYS.picture})`;
  const addButton = (
    label: string,
    key: string,
    shortcut: string,
    title: string,
    run: () => void,
  ) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = label;
    // The key is drawn on the button, so a new user sees it without hovering (#374).
    const k = document.createElement("span");
    k.className = "cm-fw-key";
    k.textContent = key;
    b.append(" ", k);
    b.title = title;
    b.setAttribute("aria-keyshortcuts", shortcut);
    // Keep the caret and selection where they are: the pick is made for them.
    b.addEventListener("mousedown", (e) => e.preventDefault());
    b.addEventListener("click", run);
    toolbar.append(b);
    return b;
  };
  // "N of M findings shown": the host sends at most a screenful of the findings and the full count (#264).
  const findings = document.createElement("div");
  findings.className = "cm-fw-findings-note";
  findings.setAttribute("role", "status");
  findings.hidden = true;
  notice.after(findings);
  const accessOf = (readOnly: boolean) => [
    EditorState.readOnly.of(readOnly),
    EditorView.editable.of(!readOnly),
  ];
  let session = -1;
  let pushing = false;
  // The text the host has confirmed (its log applied in order) and how many updates that is: the common ancestor of a
  // three-way merge when the page is reset and typing has not reached the host yet.
  let base = Text.empty;
  let baseVersion = 0;
  let nextId = 1;
  let last: WireDiagnostic[] = [];
  const pending = new Map<number, { resolve(r: Response): void; reject(e: Error): void }>();

  /** Whether a reply made when the host's authority was at `at` of `from` describes the text the page holds now. */
  const replyIsCurrent = (from: number | undefined, at: number | undefined): boolean => {
    if (!view || from === undefined || at === undefined) return true;
    if (from !== session) return false;
    return at >= getSyncedVersion(view.state) + sendableUpdates(view.state).length;
  };

  const ask = <R extends Response>(request: Request): Promise<R> =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve: resolve as (r: Response) => void, reject });
      send({ type: "request", id, request });
    });

  // The host answers where a picture is; a short memo keeps a scroll back over a picture from asking again.
  const pictures = new Map<
    string,
    { at: number; answer: Promise<{ uri?: string; note?: string }> }
  >();
  const lookupPicture = (path: string) => {
    const hit = pictures.get(path);
    if (hit && Date.now() - hit.at < 5000) return hit.answer;
    const answer = ask<Extract<Response, { method: "picture" }>>({ method: "picture", path }).then(
      (r) => ({ ...(r.uri ? { uri: r.uri } : {}), ...(r.note ? { note: r.note } : {}) }),
    );
    if (pictures.size > 200) pictures.clear();
    pictures.set(path, { at: Date.now(), answer });
    return answer;
  };

  const position = (v: EditorView, pos: number) => {
    const line = v.state.doc.lineAt(pos);
    return { line: line.number - 1, character: pos - line.from };
  };

  /** The host runs the Guide's `motif-query` blocks; the cards show the answer once the typing pauses. */
  let queryTimer: ReturnType<typeof setTimeout> | undefined;
  function scheduleQueries(delay: number): void {
    clearTimeout(queryTimer);
    queryTimer = setTimeout(() => void refreshQueries(), delay);
  }
  async function refreshQueries(): Promise<void> {
    const v = view;
    if (!v) return;
    const doc = v.state.doc;
    if (!doc.toString().includes("```motif-query")) {
      if (v.state.field(queryResults).size > 0)
        v.dispatch({ effects: setQueryResults.of(new Map()) });
      return;
    }
    let reply: Extract<Response, { method: "queries" }>;
    try {
      reply = await ask<Extract<Response, { method: "queries" }>>({ method: "queries" });
    } catch {
      return;
    }
    // The text moved on (or the host's did) while the search ran: those lines are not this text's. Ask again.
    if (view !== v || v.state.doc !== doc || !reply.current) {
      scheduleQueries(500);
      return;
    }
    v.dispatch({
      effects: setQueryResults.of(new Map(reply.results.map((r) => [r.line, r.result]))),
    });
  }

  /** The host numbers the gloss fences from its one read of the Guide; the page keeps the list on the fences through edits. */
  let labelTimer: ReturnType<typeof setTimeout> | undefined;
  function scheduleLabels(delay: number): void {
    clearTimeout(labelTimer);
    labelTimer = setTimeout(() => void refreshLabels(), delay);
  }
  async function refreshLabels(): Promise<void> {
    const v = view;
    if (!v) return;
    const doc = v.state.doc;
    let reply: Extract<Response, { method: "labels" }>;
    try {
      reply = await ask<Extract<Response, { method: "labels" }>>({ method: "labels" });
    } catch {
      return;
    }
    // The text moved on (or the host's did) while the host read: ask again, the list is mapped through edits meanwhile.
    if (view !== v || v.state.doc !== doc || !reply.current) {
      scheduleLabels(500);
      return;
    }
    v.dispatch({ effects: setGlossLabels.of(new Map(reply.labels.map((l) => [l.line, l.label]))) });
  }

  /** Typing is pushed once it pauses; changes that arrive from the host leave a waiting push alone. */
  function schedulePush(): void {
    clearTimeout(pushTimer);
    pushTimer = undefined;
    if (pushDelayMs <= 0) push();
    else pushTimer = setTimeout(push, pushDelayMs);
  }

  /** Tells the host which flushes are done: nothing is left unconfirmed. */
  function settleFlushes(): void {
    if (flushes.length === 0 || pushing || pushTimer) return;
    if (view && sendableUpdates(view.state).length > 0) return;
    for (const token of flushes.splice(0)) send({ type: "flushed", token });
  }

  function push(): void {
    clearTimeout(pushTimer);
    pushTimer = undefined;
    if (!view || pushing) return;
    const updates = sendableUpdates(view.state);
    if (updates.length === 0) {
      settleFlushes();
      return;
    }
    pushing = true;
    send({
      type: "push",
      session,
      version: getSyncedVersion(view.state),
      updates: updates.map((u) => ({ clientID: u.clientID, changes: u.changes.toJSON() })),
    });
  }

  const toDiagnostics = (v: EditorView, items: WireDiagnostic[]): Diagnostic[] => {
    const doc = v.state.doc;
    const at = (p: { line: number; character: number }) => {
      const line = doc.line(Math.min(Math.max(p.line + 1, 1), doc.lines));
      return line.from + Math.min(p.character, line.length);
    };
    return items.map((d) => {
      const from = at(d.start);
      const to = Math.max(from, at(d.end));
      return {
        from,
        to,
        severity: SEVERITY[d.severity],
        message: d.message,
        ...(d.source ? { source: d.source } : {}),
        actions: [
          {
            name: "Quick fixes…",
            apply: (target: EditorView, f: number, t: number) => void showFixes(target, f, t),
          },
        ],
      };
    });
  };

  async function showFixes(target: EditorView, from: number, to: number): Promise<void> {
    const reply = await ask<Extract<Response, { method: "codeActions" }>>({
      method: "codeActions",
      start: position(target, from),
      end: position(target, to),
    });
    const menu = document.createElement("div");
    menu.className = "cm-fw-fixes";
    menu.setAttribute("role", "menu");
    const close = () => menu.remove();
    const items: WireAction[] = reply.actions;
    if (items.length === 0) {
      const none = document.createElement("div");
      none.textContent = "No quick fixes";
      menu.append(none);
    }
    for (const a of items) {
      const b = document.createElement("button");
      b.type = "button";
      b.setAttribute("role", "menuitem");
      b.textContent = a.title;
      b.addEventListener("click", () => {
        close();
        void ask({ method: "runAction", index: a.index });
      });
      menu.append(b);
    }
    const coords = target.coordsAtPos(from);
    menu.style.left = `${coords?.left ?? 20}px`;
    menu.style.top = `${(coords?.bottom ?? 20) + 4}px`;
    document.body.append(menu);
    const away = (e: Event) => {
      if (!menu.contains(e.target as Node)) {
        close();
        document.removeEventListener("mousedown", away, true);
      }
    };
    document.addEventListener("mousedown", away, true);
    menu.querySelector("button")?.focus();
  }

  function pickLink(v: EditorView): boolean {
    say("");
    if (v.state.readOnly) {
      say("This file cannot be edited here now.");
      return true;
    }
    const refusal = linkRefusal(v.state.doc, v.state.selection.main.head);
    if (refusal) {
      say(refusal);
      return true;
    }
    const picked = v.state.selection.main;
    if (spansLines(v.state.doc, picked.from, picked.to)) {
      say(SPANS_LINES);
      return true;
    }
    // The words the link keeps (#385): the selection, else the text of the link the caret is in.
    const words = linkWords(v.state.doc, picked.from, picked.to);
    openPicker(v, {
      title: "Link to a Guide section, text or lexicon entry",
      placeholder: "Type to search the project",
      empty: "Nothing in the project matches. Is a FieldWorks project open?",
      search: async (query) => {
        const r = await ask<Extract<Response, { method: "linkCandidates" }>>({
          method: "linkCandidates",
          query,
        });
        return {
          items: r.items.map((i) => ({ key: i.guid, label: i.name, detail: i.description })),
        };
      },
      choose: (item) => {
        void (async () => {
          // `words` is what was selected when the list opened (#373): the range is not read again from the selection,
          // which the list's own focus changes may have moved; the words must still be where they were.
          const r = await ask<Extract<Response, { method: "linkMarkup" }>>({
            method: "linkMarkup",
            guid: item.key,
            ...(words ? { text: words.text } : {}),
          });
          if (!r.markup || view !== v) return say("That item is no longer in the project.");
          if (words && v.state.sliceDoc(words.from, words.to) !== words.was)
            return say("The text changed while the list was open. Select the words and try again.");
          const sel = v.state.selection.main;
          v.dispatch({
            changes: words
              ? { from: words.from, to: words.to, insert: r.markup }
              : linkChange(v.state.doc, sel.from, sel.to, r.markup),
            userEvent: "input.pick",
          });
        })().catch((e: unknown) => say(e instanceof Error ? e.message : String(e)));
      },
    });
    return true;
  }

  /** Insert picture (#413): the host's file picker and alt box answer with `![alt](path)`, written at the caret. */
  function pickPicture(v: EditorView): boolean {
    say("");
    if (v.state.readOnly) {
      say("This file cannot be edited here now.");
      return true;
    }
    const refusal = pictureRefusal(v.state.doc, v.state.selection.main.head);
    if (refusal) {
      say(refusal);
      return true;
    }
    void (async () => {
      const r = await ask<Extract<Response, { method: "pictureMarkup" }>>({
        method: "pictureMarkup",
      });
      if (view !== v) return;
      if (r.note) return say(r.note);
      if (!r.markup) return;
      // The caret may have moved while the host's dialogs were open: the picture goes where it is now, never into a fence.
      const at = v.state.selection.main.head;
      const again = pictureRefusal(v.state.doc, at);
      if (again) return say(again);
      v.dispatch({
        changes: { from: at, to: at, insert: r.markup },
        selection: { anchor: at + r.markup.length },
        userEvent: "input.pick",
      });
      v.focus();
    })().catch((e: unknown) => say(e instanceof Error ? e.message : String(e)));
    return true;
  }

  function pickMorphemes(v: EditorView): boolean {
    say("");
    if (v.state.readOnly) {
      say("This file cannot be edited here now.");
      return true;
    }
    const found = glossSiteAt(v.state.doc, v.state.selection.main.head);
    if (!("site" in found)) {
      say(found.problem);
      return true;
    }
    const { word } = found.site;
    openPicker(v, {
      title: `Morphemes and glosses of ${word}`,
      placeholder: "Choose an analysis",
      empty: "No analysis to pick.",
      typing: false,
      search: async () => {
        const r = await ask<Extract<Response, { method: "wordAnalyses" }>>({
          method: "wordAnalyses",
          word,
        });
        return {
          items: r.analyses.map((a) => ({
            key: a.tab,
            label: `${a.tab}${a.guessed ? " (guessed)" : ""}   ${a.tiers.mb}`,
            rows: a.rows,
          })),
          note:
            r.note ??
            (r.analyses.length > 1
              ? `${r.analyses.length} analyses. Scroll for the others.`
              : "1 analysis."),
        };
      },
      choose: (item) => {
        void (async () => {
          const r = await ask<Extract<Response, { method: "wordAnalyses" }>>({
            method: "wordAnalyses",
            word,
          });
          const chosen = r.analyses.find((a) => a.tab === item.key);
          // The text may have moved on while the list was open: the pick is for the same word or not made.
          const now = glossSiteAt(v.state.doc, v.state.selection.main.head);
          if (!chosen || view !== v || !("site" in now) || now.site.word !== word)
            return say("The text changed while the list was open. Place the caret and try again.");
          const cfg = v.state.field(liveConfig);
          v.dispatch({
            changes: glossChanges(now.site, chosen.tiers, {
              vernacular: cfg.vernacular,
              analysis: cfg.analysis,
            }),
            userEvent: "input.pick",
          });
        })().catch((e: unknown) => say(e instanceof Error ? e.message : String(e)));
      },
    });
    return true;
  }

  /** One morpheme's gloss, from the senses of the entries that have its form (#372). */
  function pickGloss(v: EditorView): boolean {
    say("");
    if (v.state.readOnly) {
      say("This file cannot be edited here now.");
      return true;
    }
    const found = glossSiteAt(v.state.doc, v.state.selection.main.head);
    if (!("site" in found)) {
      say(found.problem);
      return true;
    }
    const at = morphemeAt(found.site);
    if (!("morpheme" in at)) {
      say(at.problem);
      return true;
    }
    const m = at.morpheme;
    openPicker(v, {
      title: `Gloss of ${m.form} (now ${m.gloss})`,
      placeholder: "Choose a sense",
      empty: `No entry in the project has the form ${m.form}.`,
      typing: false,
      search: async () => {
        const r = await ask<Extract<Response, { method: "morphemeSenses" }>>({
          method: "morphemeSenses",
          form: m.form,
        });
        return {
          items: r.senses.map((x) => ({
            key: x.key,
            label: x.gloss,
            detail: [x.entry, x.pos?.join(", ")].filter(Boolean).join("  "),
            ...(x.definitions?.length
              ? { rows: [{ label: "Definition", cells: x.definitions }] }
              : {}),
          })),
          note:
            r.note ??
            `${r.senses.length} ${r.senses.length === 1 ? "sense" : "senses"} of entries spelled ${m.form}.`,
        };
      },
      choose: (item) => {
        // The gloss is the item's own label; the text may have moved on while the list was open.
        const now = glossSiteAt(v.state.doc, v.state.selection.main.head);
        const again = "site" in now ? morphemeAt(now.site) : undefined;
        if (
          view !== v ||
          !again ||
          !("morpheme" in again) ||
          again.morpheme.form !== m.form ||
          again.morpheme.j !== m.j
        )
          return say("The text changed while the list was open. Place the caret and try again.");
        v.dispatch({
          changes: morphemeGlossChange(v.state.doc, again.morpheme, item.label),
          userEvent: "input.pick",
        });
      },
    });
    return true;
  }

  const linkButton = addButton("Link…", KEYS.link, ariaKeys(mac, "H"), LINK_TITLE, () => {
    if (view) pickLink(view);
  });
  addButton(
    "Morphemes…",
    KEYS.morphemes,
    ariaKeys(mac, "M"),
    `Pick the morphemes and glosses of the word at the caret in an interlinear gloss (${KEYS.morphemes})`,
    () => {
      if (view) pickMorphemes(view);
    },
  );
  addButton(
    "Gloss…",
    KEYS.gloss,
    ariaKeys(mac, "E"),
    `Pick the gloss of the morpheme at the caret in \\mb or \\ge from the senses of its entry (${KEYS.gloss})`,
    () => {
      if (view) pickGloss(view);
    },
  );
  const pictureButton = addButton(
    "Insert picture…",
    KEYS.picture,
    ariaKeys(mac, "P"),
    PICTURE_TITLE,
    () => {
      if (view) pickPicture(view);
    },
  );
  // What the keys do for the line the caret is on, so a new user is told where it matters (#374).
  const hint = document.createElement("span");
  hint.className = "cm-fw-toolbar-hint";
  // A screen reader hears the line when it changes with the caret.
  hint.setAttribute("aria-live", "polite");
  let hintTimer: ReturnType<typeof setTimeout> | undefined;
  const scheduleHint = () => {
    clearTimeout(hintTimer);
    hintTimer = setTimeout(() => {
      const v = view;
      if (!v) return;
      const sel = v.state.selection.main;
      hint.textContent = pickerHint(v.state.doc, sel.from, sel.to, KEYS);
    }, 150);
  };
  toolbar.append(hint, flash);

  const hover = hoverTooltip(async (v, pos): Promise<Tooltip | null> => {
    const line = v.state.doc.lineAt(pos);
    // Only text a word could be in; the host decides what is a vernacular word.
    if (/^\s*$/.test(v.state.sliceDoc(Math.max(line.from, pos - 1), Math.min(line.to, pos + 1))))
      return null;
    const reply = await ask<Extract<Response, { method: "hover" }>>({
      method: "hover",
      position: position(v, pos),
    });
    if (reply.html.length === 0) return null;
    return {
      pos,
      above: true,
      create() {
        const dom = document.createElement("div");
        dom.className = "cm-fw-hover";
        // The host renders its own hover markdown (the analysis hover); the page's CSP forbids script anyway.
        dom.append(sanitizeHoverHtml(reply.html.join("<hr>")));
        return { dom };
      },
    };
  });

  function stateFor(text: string, config: LiveConfig, id: string): EditorState {
    return EditorState.create({
      doc: text,
      extensions: [
        fwmdMarkdown(),
        access.of(accessOf(config.readOnly)),
        liveConfig.init(() => config),
        focused,
        focusWithin,
        safeHoverPosition,
        queryResults,
        glossLabels,
        pictureLookup.of(lookupPicture),
        livePreview,
        collab({ startVersion: 0, clientID: id }),
        drawSelection(),
        search({ top: true }),
        highlightSelectionMatches(),
        linter(null),
        hover,
        showPanel.of(() => ({ dom: toolbar, top: true })),
        // Go to line (Mod-Alt-g) is left out: Ctrl+Alt is AltGr on Windows, and the key would swallow a letter of the layout.
        keymap.of([
          ...defaultKeymap,
          ...searchKeymap.filter((b) => b.key !== "Mod-Alt-g"),
          indentWithTab,
        ]),
        EditorView.lineWrapping,
        // Each line takes its direction from its own text (Arabic, Hebrew), not from the page.
        EditorView.perLineTextDirection.of(true),
        EditorView.contentAttributes.of({
          "aria-label": "FieldWorks Markdown, live preview",
          spellcheck: "false",
          autocorrect: "off",
        }),
        EditorView.domEventHandlers({
          blur: () => {
            // Leaving the page: what was typed goes to the document now, not after the pause.
            if (pushTimer) push();
          },
        }),
        EditorView.updateListener.of((u) => {
          if (u.selectionSet || u.docChanged) {
            const why = linkRefusal(u.state.doc, u.state.selection.main.head);
            linkButton.disabled = why !== undefined;
            linkButton.title = why ?? LINK_TITLE;
            const noPicture = pictureRefusal(u.state.doc, u.state.selection.main.head);
            pictureButton.disabled = noPicture !== undefined;
            pictureButton.title = noPicture ?? PICTURE_TITLE;
            scheduleHint();
          }
          if (!u.docChanged) return;
          // Typing waits for a pause; what the host sent (a remote transaction) must not restart the wait.
          if (u.transactions.some((t) => t.docChanged && !t.annotation(Transaction.remote)))
            schedulePush();
          scheduleQueries(800);
          scheduleLabels(800);
        }),
      ],
    });
  }

  function receive(msg: HostToWeb): void {
    switch (msg.type) {
      case "init": {
        performance.mark("fwmd:init:start");
        session = msg.session;
        // Typing that was on its way and that the host took (or refused) is not merged; the rest is merged over the new text.
        const wasPushing = pushing;
        pushing = false;
        clearTimeout(pushTimer);
        pushTimer = undefined;
        const id = `web-${session}-${Math.random().toString(36).slice(2, 8)}`;
        notice.hidden = !msg.config.readOnly;
        const state = stateFor(msg.text, msg.config, id);
        if (view) {
          // What was typed and not yet confirmed is not thrown away: it is moved onto the host's new text.
          const typed =
            wasPushing && msg.drop ? undefined : unconfirmedOver(view.state, base, msg.text);
          const head = Math.min(view.state.selection.main.head, msg.text.length);
          const scroll = view.scrollDOM.scrollTop;
          view.setState(state);
          view.dispatch({ selection: { anchor: Math.min(head, state.doc.length) } });
          if (typed) view.dispatch({ changes: typed });
          view.scrollDOM.scrollTop = scroll;
        } else {
          view = new EditorView({ state, parent });
        }
        base = Text.of(msg.text.split("\n"));
        baseVersion = 0;
        if (last.length) view.dispatch(setDiagnostics(view.state, toDiagnostics(view, last)));
        scheduleQueries(0);
        scheduleLabels(0);
        // A reset drops what was unconfirmed: nothing is left to wait for.
        settleFlushes();
        performance.mark("fwmd:init:end");
        return;
      }
      case "updates": {
        if (!view || msg.session !== session) return;
        const have = getSyncedVersion(view.state);
        const skip = have - msg.from;
        pushing = false;
        if (skip < 0) {
          // A gap: ask for a fresh start rather than guess.
          send({ type: "ready" });
          return;
        }
        // The host's log, in order, is what `base` follows.
        for (const [i, u] of msg.updates.entries()) {
          if (msg.from + i < baseVersion) continue;
          base = ChangeSet.fromJSON(u.changes).apply(base);
          baseVersion = msg.from + i + 1;
        }
        const fresh = msg.updates.slice(skip);
        if (fresh.length > 0)
          view.dispatch(
            receiveUpdates(
              view.state,
              fresh.map((u) => ({
                clientID: u.clientID,
                changes: ChangeSet.fromJSON(u.changes),
              })),
            ),
          );
        // The page's own typing waits for its pause; once that has passed (or nothing waits) it goes now.
        if (pushTimer) settleFlushes();
        else push();
        return;
      }
      case "flush":
        if (pushTimer || (view && sendableUpdates(view.state).length > 0)) {
          flushes.push(msg.token);
          push();
        } else if (pushing) flushes.push(msg.token);
        else send({ type: "flushed", token: msg.token });
        return;
      case "queriesChanged":
        scheduleQueries(300);
        scheduleLabels(300);
        return;
      case "config":
        notice.hidden = !msg.config.readOnly;
        view?.dispatch({
          effects: [
            setLiveConfig.of(msg.config),
            access.reconfigure(accessOf(msg.config.readOnly)),
          ],
        });
        return;
      case "diagnostics":
        last = msg.items;
        {
          const text = findingsNote(msg.items, msg.guideTotal, msg.otherTotal, msg.checking);
          findings.hidden = text === undefined;
          findings.textContent = text ?? "";
        }
        if (view) view.dispatch(setDiagnostics(view.state, toDiagnostics(view, last)));
        return;
      case "pick": {
        // A command of the host (Vern: Pick ...): the same as the button.
        if (!view) return;
        if (msg.picker === "link") pickLink(view);
        else if (msg.picker === "picture") pickPicture(view);
        else if (msg.picker === "morphemes") pickMorphemes(view);
        else pickGloss(view);
        return;
      }
      case "reveal": {
        if (!view) return;
        view.dispatch(revealSpec(view.state, msg.position));
        // After this update has finished: focusing inside it re-enters the view's own update.
        const v = view;
        setTimeout(() => v.focus(), 0);
        return;
      }
      case "response": {
        const p = pending.get(msg.id);
        pending.delete(msg.id);
        if (!p) return;
        if (msg.ok && msg.result) {
          // A reply the host read before this page's latest typing (or before a push it has not confirmed) describes an
          // older text: it is not current, and the caller asks again (#422).
          const r = msg.result;
          if (view && "current" in r && r.current && !replyIsCurrent(msg.session, msg.version))
            p.resolve({ ...r, current: false });
          else p.resolve(r);
        } else p.reject(new Error(msg.error ?? "request failed"));
        return;
      }
    }
  }

  send({ type: "ready" });
  return {
    receive,
    stats: liveStats,
    cards: cardStats,
    get view() {
      return view;
    },
    destroy() {
      clearTimeout(pushTimer);
      notice.remove();
      findings.remove();
      clearTimeout(queryTimer);
      clearTimeout(hintTimer);
      view?.destroy();
      view = undefined;
    },
  };
}

export { DEFAULT_CONFIG };
