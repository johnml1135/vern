import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import "./primitives/theme.css";
import "./RootFinderView.css";
import type { RootAcceptItem, RootFinderState, RootRowState } from "./protocol.ts";

export interface RootFinderViewProps {
  state: RootFinderState;
  onFilter: (filter: { pattern: string; caseInsensitive: boolean; project?: string }) => void;
  onRun: () => void;
  onCancel: () => void;
  onAccept: (items: RootAcceptItem[]) => void;
  onReject: (keys: string[]) => void;
  onIgnore: (keys: string[]) => void;
}

/** Fixed row and viewport heights: the list draws only the rows in view, so hundreds of rows stay cheap. */
export const ROW_HEIGHT = 36;
export const VIEWPORT_HEIGHT = 324;
const OVERSCAN = 4;

/** The rows to draw for a scroll position: `[start, end)` over `total` rows. Pure. */
export function windowOf(
  total: number,
  scrollTop: number,
  rowHeight = ROW_HEIGHT,
  viewport = VIEWPORT_HEIGHT,
  overscan = OVERSCAN,
): { start: number; end: number } {
  const first = Math.min(Math.floor(Math.max(0, scrollTop) / rowHeight), Math.max(0, total - 1));
  const visible = Math.ceil(viewport / rowHeight);
  return {
    start: Math.max(0, first - overscan),
    end: Math.min(total, first + visible + overscan),
  };
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const FILTER_DEBOUNCE_MS = 250;

function RowEditor({
  row,
  classes,
  onAccept,
}: {
  row: RootRowState;
  classes: RootFinderState["classes"];
  onAccept: (item: RootAcceptItem) => void;
}) {
  const [stem, setStem] = useState(row.stem);
  const [classId, setClassId] = useState(row.classId);
  const [gloss, setGloss] = useState("");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (stem.trim() === "") return;
    onAccept({ key: row.key, stem, classId, gloss });
  };
  return (
    <form className="vern-roots-edit" onSubmit={submit} aria-label="Edit root">
      <label>
        Stem
        <input value={stem} onChange={(e) => setStem(e.target.value)} />
      </label>
      <label>
        Class
        <select value={classId} onChange={(e) => setClassId(e.target.value)}>
          {classes.map((c) => (
            <option key={c.id} value={c.id}>
              {c.label}
            </option>
          ))}
        </select>
      </label>
      <label>
        Gloss
        <input value={gloss} onChange={(e) => setGloss(e.target.value)} />
      </label>
      <button type="submit" disabled={stem.trim() === ""}>
        Accept edited root
      </button>
    </form>
  );
}

/**
 * The Root finder: filter the unknown words, run PanGloss's root proposals over them, and review root candidates
 * (a stem in a class, with the words it explains). Host-agnostic: it only calls the callbacks it is given.
 */
export function RootFinderView(props: RootFinderViewProps) {
  const { state, onFilter, onRun, onCancel, onAccept, onReject, onIgnore } = props;
  const [pattern, setPattern] = useState(state.filter.pattern);
  const [ci, setCi] = useState(state.filter.caseInsensitive);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [focus, setFocus] = useState<string | undefined>();
  const [scrollTop, setScrollTop] = useState(0);
  const sent = useRef({ pattern: state.filter.pattern, ci: state.filter.caseInsensitive });

  // The filter goes to the host a moment after typing stops; the host recounts and clears the rows.
  useEffect(() => {
    if (sent.current.pattern === pattern && sent.current.ci === ci) return;
    const t = setTimeout(() => {
      sent.current = { pattern, ci };
      onFilter({ pattern, caseInsensitive: ci });
    }, FILTER_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [pattern, ci, onFilter]);

  const keys = useMemo(() => new Set(state.rows.map((r) => r.key)), [state.rows]);
  const chosen = useMemo(() => [...selected].filter((k) => keys.has(k)), [selected, keys]);
  const focused = state.rows.find((r) => r.key === focus);
  const busy = state.status === "running" || state.status === "scanning";
  const win = windowOf(state.rows.length, scrollTop);
  const toggle = (key: string) =>
    setSelected((s) => {
      const next = new Set(s);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  const accept = (items: RootAcceptItem[]) => {
    onAccept(items);
    setSelected(new Set());
  };
  const canRun = state.availability === "ready" && !busy && (state.matching ?? 0) > 0;

  return (
    <div className="vern-roots">
      <form
        className="vern-roots-filter"
        onSubmit={(e) => {
          e.preventDefault();
          if (canRun) onRun();
        }}
      >
        {state.projects.length > 1 ? (
          <select
            aria-label="Language"
            value={state.project ?? ""}
            onChange={(e) => onFilter({ pattern, caseInsensitive: ci, project: e.target.value })}
          >
            {state.projects.map((p) => (
              <option key={p.project} value={p.project}>
                {p.label}
              </option>
            ))}
          </select>
        ) : null}
        <input
          aria-label="Word filter (regular expression)"
          value={pattern}
          placeholder="regular expression over the unknown words"
          onChange={(e) => setPattern(e.target.value)}
        />
        <label>
          <input type="checkbox" checked={ci} onChange={(e) => setCi(e.target.checked)} /> Ignore
          case
        </label>
        {busy ? (
          <button type="button" onClick={onCancel}>
            Cancel
          </button>
        ) : (
          <button type="submit" disabled={!canRun}>
            Run
          </button>
        )}
      </form>
      <p role="status" className="vern-muted">
        {state.matching === undefined
          ? state.status === "scanning"
            ? "Reading the workspace..."
            : "Not counted yet."
          : `${plural(state.matching, "unknown word")} match, ${plural(state.tokens ?? 0, "token")}.`}
        {state.status === "running"
          ? ` Asking PanGloss: ${state.progress.done} of ${state.progress.total} words.`
          : ""}
        {state.status === "cancelled" ? " Cancelled." : ""}
      </p>
      {state.availability !== "ready" && state.message ? <p role="note">{state.message}</p> : null}
      {state.lexiconRefused ? (
        <p role="alert">
          PanGloss refused the saved roots, so the added stems are not in use:{" "}
          {state.lexiconRefused}
        </p>
      ) : null}
      {state.error ? <p role="alert">{state.error}</p> : null}
      {state.notes.map((n) => (
        <p key={n} role="note" className="vern-muted">
          {n}
        </p>
      ))}
      {state.rows.length > 0 ? (
        <>
          <div className="vern-roots-actions">
            <span>{plural(state.rows.length, "root candidate")}</span>
            <button
              type="button"
              disabled={chosen.length === 0}
              onClick={() => accept(chosen.map((key) => ({ key })))}
            >
              Accept {chosen.length > 0 ? `(${chosen.length})` : ""}
            </button>
            <button type="button" disabled={chosen.length === 0} onClick={() => onReject(chosen)}>
              Reject
            </button>
            <button type="button" disabled={chosen.length === 0} onClick={() => onIgnore(chosen)}>
              Ignore words
            </button>
          </div>
          <div
            className="vern-roots-list"
            role="listbox"
            aria-label="Root candidates"
            aria-multiselectable="true"
            style={{ height: VIEWPORT_HEIGHT }}
            onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
          >
            <div style={{ height: state.rows.length * ROW_HEIGHT, position: "relative" }}>
              {state.rows.slice(win.start, win.end).map((row, i) => (
                // biome-ignore lint/a11y/useKeyWithClickEvents: the checkbox and the focus button inside are the keyboard path
                <div
                  key={row.key}
                  role="option"
                  tabIndex={-1}
                  aria-selected={selected.has(row.key)}
                  className="vern-roots-row"
                  data-focused={row.key === focus}
                  style={{
                    position: "absolute",
                    top: (win.start + i) * ROW_HEIGHT,
                    height: ROW_HEIGHT,
                  }}
                  onClick={() => setFocus(row.key)}
                >
                  <input
                    type="checkbox"
                    aria-label={`Select ${row.stem}`}
                    checked={selected.has(row.key)}
                    onClick={(e) => e.stopPropagation()}
                    onChange={() => toggle(row.key)}
                  />
                  <button
                    type="button"
                    className="vern-roots-stem"
                    onClick={() => setFocus(row.key)}
                  >
                    {row.stem}
                  </button>
                  <span className="vern-muted">{row.classLabel}</span>
                  <span className="vern-roots-count">
                    {plural(row.wordCount, "word")}, {row.tokens}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </>
      ) : null}
      {focused ? (
        <section className="vern-roots-detail" aria-label={`Root ${focused.stem}`}>
          <h3>
            {focused.stem} <span className="vern-muted">{focused.classLabel}</span>
          </h3>
          <ul>
            {focused.words.map((w) => (
              <li key={w.word}>
                <span className="vern-roots-word">{w.word}</span>{" "}
                <span className="vern-muted">{w.count}</span>
                {w.parse !== "" ? <span className="vern-roots-parse"> {w.parse}</span> : null}
              </li>
            ))}
          </ul>
          <RowEditor
            // A new row starts a new draft.
            key={focused.key}
            row={focused}
            classes={state.classes}
            onAccept={(item) => accept([item])}
          />
        </section>
      ) : null}
      {state.status === "done" && state.rows.length === 0 && state.progress.total > 0 ? (
        <p role="status">No root candidates left.</p>
      ) : null}
    </div>
  );
}
