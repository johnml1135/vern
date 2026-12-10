import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import "./primitives/theme.css";
import "./RootFinderView.css";
import type { RootAcceptItem, RootFinderState, RootRowState, RootWordState } from "./protocol.ts";

export interface RootFinderViewProps {
  state: RootFinderState;
  onFilter: (filter: { pattern: string; caseInsensitive: boolean; project?: string }) => void;
  onRun: () => void;
  onCancel: () => void;
  onAccept: (items: RootAcceptItem[]) => void;
  onReject: (keys: string[]) => void;
  onIgnore: (keys: string[]) => void;
}

/** Where "Learn more" goes: the design note that says what the Root finder needs from PanGloss. */
export const ROOT_FINDER_DOCS =
  "https://github.com/johnml1135/vern/blob/main/docs/design/sidebar.md#2-root-finder-flow-waits-on-pangloss";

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

/** A word's parse by morpheme, hyphen-joined, the stem marked; without morphs the parse text as PanGloss gave it. */
function Parse({ word, stem }: { word: RootWordState; stem: string }) {
  if (!word.morphs || word.morphs.length === 0) {
    return <span className="vern-roots-parse vern-vernacular">{word.parse}</span>;
  }
  return (
    <span className="vern-roots-parse vern-vernacular">
      {word.morphs.map((m, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: morphs repeat forms; position is their identity
        <span key={i}>
          {i > 0 ? "-" : ""}
          {m.kind === "stem" || (m.kind === undefined && m.form === stem) ? (
            <mark className="vern-roots-stem-mark">{m.form}</mark>
          ) : (
            m.form
          )}
        </span>
      ))}
    </span>
  );
}

/**
 * The Root finder: filter the unknown words, run PanGloss's root proposals over them, and review root candidates
 * (a stem in a class, with the words it explains). Host-agnostic: it only calls the callbacks it is given.
 */
export function RootFinderView(props: RootFinderViewProps) {
  const { state, onFilter, onRun, onCancel, onAccept, onReject, onIgnore } = props;
  const [pattern, setPattern] = useState(state.filter.pattern);
  const [matchCase, setMatchCase] = useState(!state.filter.caseInsensitive);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [editing, setEditing] = useState<string | undefined>();
  const ci = !matchCase;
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
  const maxTokens = useMemo(() => Math.max(1, ...state.rows.map((r) => r.tokens)), [state.rows]);
  const busy = state.status === "running" || state.status === "scanning";
  const flip = (set: ReadonlySet<string>, key: string) => {
    const next = new Set(set);
    if (!next.delete(key)) next.add(key);
    return next;
  };
  const accept = (items: RootAcceptItem[]) => {
    onAccept(items);
    setSelected(new Set());
    setEditing(undefined);
  };
  const canRun = state.availability === "ready" && !busy && (state.matching ?? 0) > 0;
  const noStems = state.availability === "no-stems";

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
        <div className="vern-roots-field">
          <input
            aria-label="Word filter (regular expression)"
            value={pattern}
            placeholder="regular expression over the unknown words"
            onChange={(e) => setPattern(e.target.value)}
          />
          <button
            type="button"
            className="vern-roots-toggle"
            aria-label="Match case"
            title="Match case"
            aria-pressed={matchCase}
            onClick={() => setMatchCase(!matchCase)}
          >
            Aa
          </button>
          <button
            type="button"
            className="vern-roots-toggle"
            aria-label="Regular expression"
            title="The filter is always a regular expression"
            aria-pressed="true"
            disabled
          >
            .*
          </button>
        </div>
        {busy ? (
          <button type="button" className="vern-roots-primary" onClick={onCancel}>
            Cancel
          </button>
        ) : (
          <button type="submit" className="vern-roots-primary" disabled={!canRun}>
            Find roots
          </button>
        )}
      </form>
      <p role="status" className="vern-muted">
        {state.matching === undefined
          ? state.status === "scanning"
            ? "Reading the workspace..."
            : "Not counted yet."
          : `${plural(state.matching, "unknown word")} match · ${plural(state.tokens ?? 0, "token")}`}
        {state.status === "running"
          ? ` · asking PanGloss: ${state.progress.done} of ${state.progress.total} words`
          : ""}
        {state.status === "cancelled" ? " · cancelled" : ""}
      </p>
      {noStems ? (
        <div className="vern-roots-empty">
          <svg
            role="img"
            aria-label="Information"
            width="16"
            height="16"
            viewBox="0 0 16 16"
            fill="currentColor"
          >
            <circle cx="8" cy="8" r="7" fill="none" stroke="currentColor" strokeWidth="1.2" />
            <rect x="7.3" y="7" width="1.4" height="4.5" />
            <circle cx="8" cy="4.8" r="0.9" />
          </svg>
          <div>
            {state.message ? <p role="note">{state.message}</p> : null}
            <a href={ROOT_FINDER_DOCS} aria-label="Learn more about root proposals">
              Learn more
            </a>
          </div>
        </div>
      ) : state.availability !== "ready" && state.message ? (
        <p role="note">{state.message}</p>
      ) : null}
      {state.lexiconRefused ? (
        <p role="alert">
          PanGloss refused the saved roots, so the added stems are not in use:{" "}
          {state.lexiconRefused}
        </p>
      ) : null}
      {state.failures && state.failures.length > 0 ? (
        <div role="alert">
          <p>{plural(state.failures.length, "root")} could not be accepted; the others were.</p>
          <ul>
            {state.failures.map((f) => (
              <li key={f.key}>
                {f.stem}: {f.reason}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {state.error ? <p role="alert">{state.error}</p> : null}
      {state.notes.map((n) => (
        <p key={n} role="note" className="vern-muted">
          {n}
        </p>
      ))}
      {state.rows.length > 0 ? (
        <p className="vern-roots-count vern-muted">
          {plural(state.rows.length, "candidate root")}
          <span>Most tokens first</span>
        </p>
      ) : null}
      {state.rows.length > 0 ? (
        <ul className="vern-roots-list" aria-label="Root candidates">
          {state.rows.map((row) => {
            const expanded = open.has(row.key);
            return (
              <li key={row.key} className="vern-roots-row" data-selected={selected.has(row.key)}>
                <div className="vern-roots-head">
                  <input
                    type="checkbox"
                    aria-label={`Select ${row.stem}`}
                    checked={selected.has(row.key)}
                    onChange={() => setSelected(flip(selected, row.key))}
                  />
                  <button
                    type="button"
                    className="vern-roots-expand"
                    aria-expanded={expanded}
                    aria-label={`${expanded ? "Hide" : "Show"} words of ${row.stem}`}
                    onClick={() => setOpen(flip(open, row.key))}
                  >
                    <span aria-hidden="true">{expanded ? "▾" : "▸"}</span>
                  </button>
                  <strong className="vern-roots-stem vern-vernacular">{row.stem}</strong>
                  <span className="vern-roots-pill">{row.classLabel}</span>
                  <span className="vern-roots-explains">
                    <meter
                      min={0}
                      max={maxTokens}
                      value={row.tokens}
                      aria-label={`${row.stem} covers ${plural(row.tokens, "token")}`}
                    />
                    <span>{`explains ${plural(row.wordCount, "word")} · ${plural(row.tokens, "token")}`}</span>
                  </span>
                  <span className="vern-roots-row-actions">
                    <button
                      type="button"
                      aria-label={`Accept root ${row.stem}`}
                      title="Accept"
                      onClick={() => accept([{ key: row.key }])}
                    >
                      <span aria-hidden="true">✓</span>
                    </button>
                    <button
                      type="button"
                      aria-label={`Edit root ${row.stem}`}
                      title="Edit"
                      onClick={() => {
                        setEditing(editing === row.key ? undefined : row.key);
                        setOpen(new Set(open).add(row.key));
                      }}
                    >
                      <span aria-hidden="true">✎</span>
                    </button>
                    <button
                      type="button"
                      aria-label={`Reject root ${row.stem}`}
                      title="Reject"
                      onClick={() => onReject([row.key])}
                    >
                      <span aria-hidden="true">✕</span>
                    </button>
                  </span>
                </div>
                {expanded ? (
                  <div className="vern-roots-detail">
                    <ul>
                      {row.words.map((w) => (
                        <li key={w.word}>
                          <span className="vern-roots-word vern-vernacular">{w.word}</span>{" "}
                          <span className="vern-muted">{w.count}</span>{" "}
                          {w.parse !== "" || w.morphs ? <Parse word={w} stem={row.stem} /> : null}
                        </li>
                      ))}
                    </ul>
                    {editing === row.key ? (
                      <RowEditor
                        row={row}
                        classes={state.classes}
                        onAccept={(item) => accept([item])}
                      />
                    ) : null}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      {chosen.length > 0 ? (
        <div className="vern-roots-bar">
          <button
            type="button"
            className="vern-roots-primary"
            onClick={() => accept(chosen.map((key) => ({ key })))}
          >
            {`Accept ${plural(chosen.length, "root")}`}
          </button>
          <button type="button" onClick={() => setSelected(new Set())}>
            Clear
          </button>
          <button type="button" aria-label="Reject selected" onClick={() => onReject(chosen)}>
            Reject
          </button>
          <button
            type="button"
            aria-label="Ignore words of selected"
            onClick={() => onIgnore(chosen)}
          >
            Ignore words
          </button>
        </div>
      ) : null}
      {state.status === "done" && state.rows.length === 0 && state.progress.total > 0 ? (
        <p role="status">No root candidates left.</p>
      ) : null}
    </div>
  );
}
