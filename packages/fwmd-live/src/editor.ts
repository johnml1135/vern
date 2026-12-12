// The live-preview editor as a host-agnostic component: CodeMirror 6 with the fwmd language, the live decorations,
// collab sync against the host's `DocAuthority`, diagnostics, hover and quick fixes asked of the host.
import { collab, getSyncedVersion, receiveUpdates, sendableUpdates } from "@codemirror/collab";
import { defaultKeymap, indentWithTab } from "@codemirror/commands";
import { type Diagnostic, linter, setDiagnostics } from "@codemirror/lint";
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search";
import { ChangeSet, EditorState } from "@codemirror/state";
import {
  drawSelection,
  EditorView,
  hoverTooltip,
  keymap,
  type Tooltip,
  ViewPlugin,
} from "@codemirror/view";
import { DEFAULT_CONFIG, type LiveConfig, liveConfig, setLiveConfig } from "./config.ts";
import { focused, livePreview, liveStats, setFocused } from "./decorations.ts";
import { fwmdMarkdown } from "./lezer.ts";
import type {
  HostToWeb,
  Request,
  Response,
  WebToHost,
  WireAction,
  WireDiagnostic,
} from "./protocol.ts";
import { queryResults, setQueryResults } from "./queries.ts";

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

/**
 * CodeMirror's hover timer fires 300 ms after the pointer rests, and it can fire while the document view is still
 * catching up with a viewport change (a scroll lands on lines the view has not drawn yet, which a Guide's block
 * widgets make likely). `posAtCoords` then reads a line the view does not have and throws
 * "Cannot read properties of null (reading 'length')" from `scanTile`, inside the timer, so the tooltip never shows
 * and the page logs an error. "No position under the pointer" is the true answer for that instant, so the hover gets
 * null; the next pointer move asks again against the settled view. Selection drags pass `precise: false` and keep
 * the original behaviour (they need a number, and are never asked mid-scroll).
 */
const safeHoverPosition = ViewPlugin.define((view) => {
  const original = view.posAtCoords.bind(view) as EditorView["posAtCoords"];
  view.posAtCoords = ((coords: { x: number; y: number }, precise?: boolean) => {
    if (precise === false) return original(coords, false);
    try {
      return original(coords);
    } catch {
      return null;
    }
  }) as EditorView["posAtCoords"];
  return {};
});

export interface FwmdEditor {
  receive(msg: HostToWeb): void;
  /** Decoration rebuild counts and times, for the harness. */
  readonly stats: typeof liveStats;
  readonly view: EditorView | undefined;
  destroy(): void;
}

const SEVERITY = { 1: "error", 2: "warning", 3: "info", 4: "hint" } as const;

export function createFwmdEditor(parent: HTMLElement, send: (msg: WebToHost) => void): FwmdEditor {
  let view: EditorView | undefined;
  let session = -1;
  let pushing = false;
  let nextId = 1;
  let last: WireDiagnostic[] = [];
  const pending = new Map<number, { resolve(r: Response): void; reject(e: Error): void }>();

  const ask = <R extends Response>(request: Request): Promise<R> =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve: resolve as (r: Response) => void, reject });
      send({ type: "request", id, request });
    });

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

  function push(): void {
    if (!view || pushing) return;
    const updates = sendableUpdates(view.state);
    if (updates.length === 0) return;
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
        dom.innerHTML = reply.html.join("<hr>");
        return { dom };
      },
    };
  });

  function stateFor(text: string, config: LiveConfig, id: string): EditorState {
    return EditorState.create({
      doc: text,
      extensions: [
        fwmdMarkdown(),
        liveConfig.init(() => config),
        focused,
        focusWithin,
        safeHoverPosition,
        queryResults,
        livePreview,
        collab({ startVersion: 0, clientID: id }),
        drawSelection(),
        search({ top: true }),
        highlightSelectionMatches(),
        linter(null),
        hover,
        keymap.of([...defaultKeymap, ...searchKeymap, indentWithTab]),
        EditorView.lineWrapping,
        // Each line takes its direction from its own text (Arabic, Hebrew), not from the page.
        EditorView.perLineTextDirection.of(true),
        EditorView.contentAttributes.of({
          "aria-label": "FieldWorks Markdown, live preview",
          spellcheck: "false",
          autocorrect: "off",
        }),
        EditorView.updateListener.of((u) => {
          if (u.docChanged) {
            push();
            scheduleQueries(800);
          }
        }),
      ],
    });
  }

  function receive(msg: HostToWeb): void {
    switch (msg.type) {
      case "init": {
        performance.mark("fwmd:init:start");
        session = msg.session;
        pushing = false;
        const id = `web-${session}-${Math.random().toString(36).slice(2, 8)}`;
        const state = stateFor(msg.text, msg.config, id);
        if (view) {
          const head = Math.min(view.state.selection.main.head, msg.text.length);
          const scroll = view.scrollDOM.scrollTop;
          view.setState(state);
          view.dispatch({ selection: { anchor: Math.min(head, state.doc.length) } });
          view.scrollDOM.scrollTop = scroll;
        } else {
          view = new EditorView({ state, parent });
        }
        if (last.length) view.dispatch(setDiagnostics(view.state, toDiagnostics(view, last)));
        scheduleQueries(0);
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
        push();
        return;
      }
      case "config":
        view?.dispatch({ effects: setLiveConfig.of(msg.config) });
        return;
      case "diagnostics":
        last = msg.items;
        if (view) view.dispatch(setDiagnostics(view.state, toDiagnostics(view, last)));
        return;
      case "response": {
        const p = pending.get(msg.id);
        pending.delete(msg.id);
        if (!p) return;
        if (msg.ok && msg.result) p.resolve(msg.result);
        else p.reject(new Error(msg.error ?? "request failed"));
        return;
      }
    }
  }

  send({ type: "ready" });
  return {
    receive,
    stats: liveStats,
    get view() {
      return view;
    },
    destroy() {
      clearTimeout(queryTimer);
      view?.destroy();
      view = undefined;
    },
  };
}

export { DEFAULT_CONFIG };
