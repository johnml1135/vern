import {
  type FormEvent,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ActionBar,
  Alert,
  Badge,
  Button,
  Chip,
  EmptyState,
  IconButton,
  Meter,
  TextField,
  Tree,
  TreeRow,
} from "./primitives/index.tsx";
import "./primitives/theme.css";
import "./RootFinderView.css";
import type { RootAcceptItem, RootFinderState, RootRowState, RootWordState } from "./protocol.ts";

export interface RootFinderViewProps {
  state: RootFinderState;
  onFilter: (filter: { pattern: string; caseInsensitive: boolean; project?: string }) => void;
  onRun: () => void;
  onCancel: () => void;
  /** `project` is the one the rows were shown for; the host writes nothing for another. */
  onAccept: (project: string, items: RootAcceptItem[]) => void;
  onReject: (project: string, keys: string[]) => void;
  onIgnore: (project: string, keys: string[]) => void;
}

/** Fixed item heights, so the list can draw only the items in view: a candidate row, one of its words, its editor. */
export const ROW_HEIGHT = 22;
export const EDITOR_HEIGHT = 132;
export const VIEWPORT_HEIGHT = 330;
const OVERSCAN_PX = 6 * ROW_HEIGHT;

type DistributiveOmit<T, K extends string> = T extends unknown ? Omit<T, K> : never;

type Item =
  | { kind: "row"; row: number; top: number; height: number }
  | { kind: "word"; row: number; word: number; top: number; height: number }
  | { kind: "editor"; row: number; top: number; height: number };

/** The flat items of the list in order, each with its top offset; an open row is followed by its words. */
function layoutOf(
  rows: readonly RootRowState[],
  open: ReadonlySet<string>,
  editing: string | undefined,
): { items: Item[]; height: number } {
  const items: Item[] = [];
  let top = 0;
  const push = (item: DistributiveOmit<Item, "top" | "height">, height: number) => {
    items.push({ ...item, top, height } as Item);
    top += height;
  };
  rows.forEach((r, row) => {
    push({ kind: "row", row }, ROW_HEIGHT);
    if (!open.has(r.key)) return;
    for (let word = 0; word < r.words.length; word++) push({ kind: "word", row, word }, ROW_HEIGHT);
    if (editing === r.key) push({ kind: "editor", row }, EDITOR_HEIGHT);
  });
  return { items, height: top };
}

/** The `[start, end)` slice of `items` that overlaps the viewport at `scrollTop`, with some overscan. Pure. */
export function windowOf(
  items: readonly { top: number; height: number }[],
  scrollTop: number,
  viewport = VIEWPORT_HEIGHT,
): { start: number; end: number } {
  const from = Math.max(0, scrollTop - OVERSCAN_PX);
  const to = scrollTop + viewport + OVERSCAN_PX;
  let lo = 0;
  let hi = items.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const it = items[mid] as { top: number; height: number };
    if (it.top + it.height <= from) lo = mid + 1;
    else hi = mid;
  }
  let end = lo;
  while (end < items.length && (items[end] as { top: number }).top < to) end++;
  return { start: lo, end };
}

const flip = (key: string) => (set: ReadonlySet<string>) => {
  const next = new Set(set);
  if (!next.delete(key)) next.add(key);
  return next;
};

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const FILTER_DEBOUNCE_MS = 250;

interface Draft {
  stem: string;
  classId: string;
  gloss: string;
}

/** Whether an open editor's draft differs from the row's starting values. */
function isDirtyDraft(draft: (Draft & { key: string }) | undefined, row: RootRowState): boolean {
  return (
    draft !== undefined &&
    draft.key === row.key &&
    (draft.stem.trim() !== row.stem || draft.classId !== row.classId || draft.gloss.trim() !== "")
  );
}

/** Plain-English note for ticks and a half-typed edit cleared when the view moves to another project or reload. */
function describeDropped(
  rows: readonly RootRowState[],
  selected: ReadonlySet<string>,
  editing: string | undefined,
  draft: (Draft & { key: string }) | undefined,
  fromLabel?: string,
): string | undefined {
  const tickCount = rows.reduce((n, r) => n + (selected.has(r.key) ? 1 : 0), 0);
  const editingRow = editing !== undefined ? rows.find((r) => r.key === editing) : undefined;
  const dirty = editingRow !== undefined && isDirtyDraft(draft, editingRow);
  const parts: string[] = [];
  if (tickCount > 0) parts.push(plural(tickCount, "tick"));
  if (dirty && editingRow && draft) {
    const gloss = draft.gloss.trim();
    parts.push(
      gloss !== ""
        ? `your unfinished edit for ${editingRow.stem} (gloss "${gloss}")`
        : `your unfinished edit for ${editingRow.stem}`,
    );
  }
  if (parts.length === 0) return undefined;
  const where = fromLabel ? ` from ${fromLabel}` : "";
  return `Cleared ${parts.join(" and ")}${where}.`;
}

/** A class as the Edit form lists it: its name, then up to three roots it holds (`class 9/10 (e.g. mtu, mti)`). */
const classText = (c: { label: string; sampleRoots: string[] }): string =>
  c.sampleRoots.length > 0 ? `${c.label} (e.g. ${c.sampleRoots.join(", ")})` : c.label;

/** The edit form for one root. The draft lives in the view, so scrolling the row out of the window keeps it. */
function RowEditor({
  row,
  draft,
  classes,
  onDraft,
  onAccept,
}: {
  row: RootRowState;
  draft: Draft;
  classes: RootFinderState["classes"];
  onDraft: (key: string, draft: Draft) => void;
  onAccept: (item: RootAcceptItem) => void;
}) {
  const set = (patch: Partial<Draft>) => onDraft(row.key, { ...draft, ...patch });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (draft.stem.trim() === "") return;
    onAccept({ key: row.key, ...draft });
  };
  return (
    <form className="vern-roots-edit" onSubmit={submit} aria-label="Edit root">
      <label>
        Stem
        <input value={draft.stem} onChange={(e) => set({ stem: e.target.value })} />
      </label>
      <label>
        Class
        <select value={draft.classId} onChange={(e) => set({ classId: e.target.value })}>
          {[...row.classes, ...classes.filter((c) => !row.classes.some((r) => r.id === c.id))].map(
            (c) => (
              <option key={c.id} value={c.id}>
                {classText(c)}
              </option>
            ),
          )}
        </select>
      </label>
      <label>
        Gloss
        <input value={draft.gloss} onChange={(e) => set({ gloss: e.target.value })} />
      </label>
      <button type="submit" disabled={draft.stem.trim() === ""}>
        Accept edited root
      </button>
    </form>
  );
}

/** A word's parse by morpheme, hyphen-joined (without doubling existing edge hyphens), the stem marked; without morphs the parse text as PanGloss gave it. */
function Parse({ word, stem }: { word: RootWordState; stem: string }) {
  if (!word.morphs || word.morphs.length === 0) {
    return <span className="vern-roots-parse vern-vernacular">{word.parse}</span>;
  }
  const morphs = word.morphs;
  return (
    <span className="vern-roots-parse vern-vernacular">
      {morphs.map((m, i) => {
        const prev = i > 0 ? morphs[i - 1]?.form : undefined;
        const sep = i > 0 && !prev?.endsWith("-") && !m.form.startsWith("-") ? "-" : "";
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: morphs repeat forms; position is their identity
          <span key={i} title={m.gloss || undefined}>
            {sep}
            {m.kind === "stem" || (m.kind === undefined && m.form === stem) ? (
              <mark className="vern-roots-stem-mark">{m.form}</mark>
            ) : (
              m.form
            )}
          </span>
        );
      })}
    </span>
  );
}

/** An absolutely placed list item; `pos` is its place in the whole flat list, which the view marks on the tree item. */
const Slot = ({
  top,
  height,
  pos,
  children,
}: {
  top: number;
  height: number;
  pos: number;
  children: React.ReactNode;
}) => (
  <div className="vern-roots-slot" data-pos={pos} style={{ top, height }}>
    {children}
  </div>
);

interface RowActions {
  toggleSelect: (key: string) => void;
  toggleOpen: (key: string) => void;
  toggleEdit: (key: string) => void;
  accept: (items: RootAcceptItem[]) => void;
  draft: (key: string, draft: Draft) => void;
  reject: (keys: string[]) => void;
}

/** One candidate root. Memoised on primitives and the stable `row` object, so a select or expand elsewhere skips it. */
const RootRowItem = memo(function RootRowItem({
  row,
  top,
  pos,
  setSize,
  selected,
  expanded,
  maxTokens,
  actions,
}: {
  row: RootRowState;
  top: number;
  pos: number;
  setSize: number;
  selected: boolean;
  expanded: boolean;
  maxTokens: number;
  actions: RowActions;
}) {
  return (
    <Slot top={top} pos={pos} height={ROW_HEIGHT}>
      <TreeRow
        depth={0}
        posInSet={pos + 1}
        setSize={setSize}
        expanded={expanded}
        selected={selected}
        onToggle={() => actions.toggleOpen(row.key)}
        label={
          <>
            <input
              type="checkbox"
              aria-label={`Select ${row.stem}`}
              checked={selected}
              onClick={(e) => e.stopPropagation()}
              onKeyDown={(e) => e.stopPropagation()}
              onChange={() => actions.toggleSelect(row.key)}
            />{" "}
            <strong className="vern-roots-stem vern-vernacular">{row.stem}</strong>
          </>
        }
        description={
          <span className="vern-roots-explains">
            <Chip>{row.classLabel}</Chip>
            {row.classes.length > 1 ? (
              <span className="vern-roots-also" title={row.classes.map(classText).join("\n")}>
                {`also ${row.classes
                  .slice(1)
                  .map((c) => c.label)
                  .join(", ")}`}
              </span>
            ) : null}
            <span className="vern-roots-meter">
              <Meter
                label={`${row.stem} covers ${plural(row.tokens, "token")}`}
                value={row.tokens}
                max={maxTokens}
              />
            </span>
            <span>{`explains ${plural(row.wordCount, "word")} · ${plural(row.tokens, "token")}`}</span>
          </span>
        }
      >
        <IconButton
          icon="check"
          label={`Accept root ${row.stem}`}
          onClick={() => actions.accept([{ key: row.key }])}
        />
        <IconButton
          icon="edit"
          label={`Edit root ${row.stem}`}
          onClick={() => actions.toggleEdit(row.key)}
        />
        <IconButton
          icon="close"
          label={`Reject root ${row.stem}`}
          onClick={() => actions.reject([row.key])}
        />
      </TreeRow>
    </Slot>
  );
});

const WordItem = memo(function WordItem({
  word,
  stem,
  top,
  pos,
  setSize,
}: {
  word: RootWordState;
  stem: string;
  top: number;
  pos: number;
  setSize: number;
}) {
  return (
    <Slot top={top} pos={pos} height={ROW_HEIGHT}>
      <TreeRow
        depth={1}
        posInSet={pos + 1}
        setSize={setSize}
        label={<span className="vern-roots-word vern-vernacular">{word.word}</span>}
        description={
          <>
            <span>{word.count}</span>{" "}
            {word.parse !== "" || word.morphs ? <Parse word={word} stem={stem} /> : null}
          </>
        }
      />
    </Slot>
  );
});

const EditorItem = memo(function EditorItem({
  row,
  draft,
  top,
  pos,
  classes,
  actions,
}: {
  row: RootRowState;
  draft: Draft | undefined;
  top: number;
  pos: number;
  classes: RootFinderState["classes"];
  actions: RowActions;
}) {
  return (
    <Slot top={top} pos={pos} height={EDITOR_HEIGHT}>
      <RowEditor
        row={row}
        draft={draft ?? { stem: row.stem, classId: row.classId, gloss: "" }}
        classes={classes}
        onDraft={actions.draft}
        onAccept={(item) => actions.accept([item])}
      />
    </Slot>
  );
});

/**
 * The Root finder: filter the unknown words, run PanGloss's root proposals over them, and review root candidates
 * (a stem in a class, with the words it explains). Host-agnostic: it only calls the callbacks it is given.
 * The list draws only the items in view, so thousands of candidates stay cheap.
 */
export function RootFinderView(props: RootFinderViewProps) {
  const { state, onFilter, onRun, onCancel, onAccept, onReject, onIgnore } = props;
  const [pattern, setPattern] = useState(state.filter.pattern);
  const [matchCase, setMatchCase] = useState(!state.filter.caseInsensitive);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [editing, setEditing] = useState<string | undefined>();
  const [draft, setDraft] = useState<(Draft & { key: string }) | undefined>();
  const [scrollTop, setScrollTop] = useState(0);
  const viewport = useRef<HTMLDivElement>(null);
  const pendingFocus = useRef<number | undefined>(undefined);
  const ci = !matchCase;
  const sent = useRef({ pattern: state.filter.pattern, ci: state.filter.caseInsensitive });
  const shownFor = state.project ?? "";
  const latest = useRef({ onAccept, onReject, shownFor });
  latest.current = { onAccept, onReject, shownFor };

  // Ticks, open rows and the draft belong to the project they were made for: the rows are keyed by stem alone, which
  // another project may propose too. Cleared while rendering, so no frame shows them on the other project's rows.
  const currentLabel = state.projects.find((p) => p.project === shownFor)?.label;
  const [owner, setOwner] = useState(shownFor);
  const [ownerLabel, setOwnerLabel] = useState(currentLabel);
  const [prevRows, setPrevRows] = useState(state.rows);
  const [droppedNote, setDroppedNote] = useState<string | undefined>();
  if (owner !== shownFor) {
    const fromLabel = ownerLabel && ownerLabel !== currentLabel ? ownerLabel : undefined;
    setDroppedNote(describeDropped(prevRows, selected, editing, draft, fromLabel));
    setOwner(shownFor);
    setOwnerLabel(currentLabel);
    setPrevRows(state.rows);
    setSelected(new Set());
    setOpen(new Set());
    setEditing(undefined);
    setDraft(undefined);
  } else if (prevRows !== state.rows || ownerLabel !== currentLabel) {
    if (prevRows !== state.rows) setPrevRows(state.rows);
    if (ownerLabel !== currentLabel) setOwnerLabel(currentLabel);
  }

  // The filter goes to the host a moment after typing stops; the host recounts and clears the rows.
  useEffect(() => {
    if (sent.current.pattern === pattern && sent.current.ci === ci) return;
    const t = setTimeout(() => {
      sent.current = { pattern, ci };
      onFilter({ pattern, caseInsensitive: ci });
    }, FILTER_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [pattern, ci, onFilter]);

  // Stable for the life of the view, so the memoised rows are not re-rendered by it.
  const actions = useMemo<RowActions>(
    () => ({
      toggleSelect: (key) => {
        setDroppedNote(undefined);
        setSelected(flip(key));
      },
      toggleOpen: (key) => setOpen(flip(key)),
      toggleEdit: (key) => {
        setDroppedNote(undefined);
        setEditing((prev) => (prev === key ? undefined : key));
        setDraft(undefined);
        setOpen((prev) => (prev.has(key) ? prev : new Set(prev).add(key)));
      },
      accept: (items) => {
        latest.current.onAccept(latest.current.shownFor, items);
        setSelected(new Set());
        // Only accepting the edited row closes its editor; another row's accept keeps the typing.
        const taken = (key: string | undefined) => items.some((i) => i.key === key);
        setEditing((prev) => (taken(prev) ? undefined : prev));
        setDraft((prev) => (taken(prev?.key) ? undefined : prev));
      },
      draft: (key, d) => {
        setDroppedNote(undefined);
        setDraft({ key, ...d });
      },
      reject: (keys) => latest.current.onReject(latest.current.shownFor, keys),
    }),
    [],
  );

  const keys = useMemo(() => new Set(state.rows.map((r) => r.key)), [state.rows]);
  const chosen = useMemo(() => [...selected].filter((k) => keys.has(k)), [selected, keys]);
  const maxTokens = useMemo(
    () => state.rows.reduce((m, r) => Math.max(m, r.tokens), 1),
    [state.rows],
  );
  const layout = useMemo(() => layoutOf(state.rows, open, editing), [state.rows, open, editing]);
  const win = windowOf(layout.items, scrollTop);
  const onScroll = useCallback(
    (e: React.UIEvent<HTMLDivElement>) => setScrollTop(e.currentTarget.scrollTop),
    [],
  );
  // Home and End go to the ends of the whole list, not the edge of the drawn window: scroll there, then focus.
  const onKeyDownCapture = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Home" && e.key !== "End") return;
    if ((e.target as HTMLElement).getAttribute("role") !== "treeitem") return;
    e.preventDefault();
    e.stopPropagation();
    const el = viewport.current;
    if (!el || layout.items.length === 0) return;
    const home = e.key === "Home";
    const target = home ? 0 : layout.items.length - 1;
    el.scrollTop = home ? 0 : Math.max(0, layout.height - VIEWPORT_HEIGHT);
    if (el.scrollTop === scrollTop) {
      // Already there: nothing will render, so focus the drawn item now.
      pendingFocus.current = undefined;
      el.querySelector<HTMLElement>(
        `.vern-roots-slot[data-pos="${target}"] [role="treeitem"]`,
      )?.focus();
      return;
    }
    pendingFocus.current = target;
    setScrollTop(el.scrollTop);
  };
  // Move focus to the item a Home or End asked for once it is drawn.
  useLayoutEffect(() => {
    const el = viewport.current;
    if (!el) return;
    for (const slot of el.querySelectorAll<HTMLElement>(".vern-roots-slot")) {
      if (pendingFocus.current !== undefined && Number(slot.dataset.pos) === pendingFocus.current) {
        pendingFocus.current = undefined;
        slot.querySelector<HTMLElement>('[role="treeitem"]')?.focus();
      }
    }
    // A request whose item was not drawn is dropped, never kept for a later render.
    pendingFocus.current = undefined;
  });
  const busy = state.status === "running" || state.status === "scanning";
  const canRun = state.availability === "ready" && !busy && (state.matching ?? 0) > 0;
  const noStems = state.availability === "no-stems";
  const run = () => {
    setDroppedNote(undefined);
    onRun();
  };

  return (
    <div className="vern-roots">
      <div className="vern-roots-filter">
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
          <TextField
            label="Word filter (regular expression)"
            value={pattern}
            placeholder="regular expression over the unknown words"
            onChange={(value) => {
              // Clear here rather than in the debounce timer so a timer started before a reload cannot hide its note.
              setDroppedNote(undefined);
              setPattern(value);
            }}
            onEnter={() => canRun && run()}
            toggles={[
              {
                text: "Aa",
                label: "Match case",
                pressed: matchCase,
                onToggle: (pressed) => {
                  setDroppedNote(undefined);
                  setMatchCase(pressed);
                },
              },
            ]}
          />
          <Badge title="The filter is always a regular expression">.*</Badge>
        </div>
        {busy ? <Button onClick={onCancel}>Cancel</Button> : null}
        {!busy ? (
          <Button disabled={!canRun} onClick={run}>
            Find roots
          </Button>
        ) : null}
      </div>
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
        <EmptyState icon="info">
          {state.message ?? "Root proposals are not available."}
          {state.docsUrl ? (
            <>
              {" "}
              <a href={state.docsUrl} aria-label="Learn more about root proposals">
                Learn more
              </a>
            </>
          ) : null}
        </EmptyState>
      ) : state.availability !== "ready" && state.message ? (
        <p role="note">{state.message}</p>
      ) : null}
      {state.lexiconRefused ? (
        <Alert tone="error">
          PanGloss refused the saved roots, so the added stems are not in use:{" "}
          {state.lexiconRefused}
        </Alert>
      ) : null}
      {state.failures && state.failures.length > 0 ? (
        <Alert tone="error">
          <p>{plural(state.failures.length, "root")} could not be accepted; the others were.</p>
          <ul>
            {state.failures.map((f) => (
              <li key={f.key}>
                {f.stem}: {f.reason}
              </li>
            ))}
          </ul>
        </Alert>
      ) : null}
      {state.error ? <Alert tone="error">{state.error}</Alert> : null}
      {state.notes.map((n) => (
        <p key={n} role="note" className="vern-muted">
          {n}
        </p>
      ))}
      {droppedNote ? (
        <p role="note" className="vern-muted">
          {droppedNote}
        </p>
      ) : null}
      {state.rows.length > 0 ? (
        <p className="vern-roots-count vern-muted">
          {plural(state.rows.length, "candidate root")}
          <span>Most tokens first</span>
        </p>
      ) : null}
      {state.rows.length > 0 ? (
        <div
          ref={viewport}
          className="vern-roots-viewport"
          style={{ height: VIEWPORT_HEIGHT }}
          onScroll={onScroll}
          onKeyDownCapture={onKeyDownCapture}
        >
          <Tree label="Root candidates">
            <div className="vern-roots-canvas" style={{ height: layout.height }}>
              {layout.items.slice(win.start, win.end).map((it, i) => {
                const pos = win.start + i;
                const row = state.rows[it.row] as RootRowState;
                if (it.kind === "row")
                  return (
                    <RootRowItem
                      key={row.key}
                      row={row}
                      top={it.top}
                      pos={pos}
                      setSize={layout.items.length}
                      selected={selected.has(row.key)}
                      expanded={open.has(row.key)}
                      maxTokens={maxTokens}
                      actions={actions}
                    />
                  );
                if (it.kind === "word") {
                  const word = row.words[it.word] as RootWordState;
                  return (
                    <WordItem
                      key={`${row.key}/${word.word}`}
                      word={word}
                      stem={row.stem}
                      top={it.top}
                      pos={pos}
                      setSize={layout.items.length}
                    />
                  );
                }
                return (
                  <EditorItem
                    key={`${row.key}/edit`}
                    row={row}
                    draft={draft?.key === row.key ? draft : undefined}
                    top={it.top}
                    pos={pos}
                    classes={state.classes}
                    actions={actions}
                  />
                );
              })}
            </div>
          </Tree>
        </div>
      ) : null}
      {chosen.length > 0 ? (
        <ActionBar label="Selected roots">
          <Button onClick={() => actions.accept(chosen.map((key) => ({ key })))}>
            {`Accept ${plural(chosen.length, "root")}`}
          </Button>
          <Button variant="secondary" onClick={() => setSelected(new Set())}>
            Clear
          </Button>
          <Button variant="secondary" onClick={() => actions.reject(chosen)}>
            Reject selected
          </Button>
          <Button variant="secondary" onClick={() => onIgnore(shownFor, chosen)}>
            Ignore words of selected
          </Button>
        </ActionBar>
      ) : null}
      {state.status === "done" && state.rows.length === 0 && state.progress.total > 0 ? (
        <p role="status">No root candidates left.</p>
      ) : null}
    </div>
  );
}
