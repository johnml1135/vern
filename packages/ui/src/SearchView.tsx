import type {
  Analysis,
  LexiconSearchRow,
  Occurrence,
  SearchAnswer,
  WorkspaceHit,
  WorkspaceOutcome,
} from "@vern/engine";
import { ADDED_STEMS_NOTE } from "@vern/engine/added-stems-note";
import type { Entry } from "@vern/fieldworks/types";
import {
  Fragment,
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Alert,
  Badge,
  Button,
  Chip,
  IconButton,
  ToggleChip,
  Tree,
  TreeRow,
} from "./primitives/index.tsx";
import "./primitives/theme.css";
import "./SearchView.css";
import { markRange } from "./graphemes.ts";
import { MorphemePicker } from "./MorphemePicker.tsx";
import type {
  EntryChoice,
  MorphemeSearchParams,
  MorphemeSearchReply,
  SearchState,
} from "./protocol.ts";
import { splitQuery } from "./query.ts";
import { reasonText } from "./reasons.ts";

export interface SearchViewProps {
  state: SearchState;
  onRun: (query: string) => void;
  onCancel: () => void;
  /** Where the next search looks (`search.scope`). */
  onScope: (kind: "workspace" | "current" | "pick") => void;
  onOpen: (occurrence: Occurrence) => void;
  /** Copy the listed hits as TSV, or save them as CSV (`search.export`). */
  onExport: (action: "copy-tsv" | "save-csv") => void;
  /** Ask the host to trace these confirmed hits, whose rows are on screen without their morph line (`search.trace`, #284). */
  onTrace: (hits: { wordform: string; project?: string }[]) => void;
  /** The morpheme picker's chip hydration & sample lookup (`search.entries`); `null` when no lexicon is loaded. */
  onEntries: (
    q: { text: string } | { id: string } | { sample: true },
  ) => Promise<EntryChoice[] | null>;
  /** Find a Morpheme search (`search.morphemes`). */
  onMorphemes: (params: MorphemeSearchParams) => Promise<MorphemeSearchReply>;
  /** Loads full entry details for EntryCard hover/focus previews (`entry.get`). */
  onEntryGet?: (id: string) => Promise<Entry | undefined>;
}

/** What each failure means to the person who typed the query. */
const HEADLINES: Record<string, string> = {
  query_refused: "The grammar did not accept this query",
  query_absent: "Nothing in this query is in the grammar",
  no_match: "Nothing in the project matches",
  unsupported_query: "This query is not supported yet",
  bad_request: "This is not a query",
  grammar_mismatch: "The search and the parser read different grammars",
  engine_mismatch: "The search and the parser are different builds",
};

const GROUPS: { answer: Exclude<SearchAnswer, "no">; title: string; hint: string }[] = [
  { answer: "confirmed", title: "Confirmed", hint: "a parse of the word uses it" },
  {
    answer: "maybe",
    title: "Maybe",
    hint: "the screen cannot rule it out and a parse did not settle it; the reason says why",
  },
  { answer: "undecided", title: "Undecided", hint: "the screen could not decide" },
];

function morphLine(a: Analysis): string {
  return a.morphs.map((m) => (m.gloss ? `${m.headword} (${m.gloss})` : m.headword)).join(" + ");
}

/** What the Search box takes, in plain words, with one example from the grammar when it has a fitting entry. */
function WhatToType({ example }: { example: EntryChoice | undefined }) {
  return (
    <div className="vern-search-hint" role="note" aria-label="What to type">
      <p>
        Search looks for word parts, not the words in your text. Type one of these, then press
        Enter:
      </p>
      <ul>
        <li>
          a word part: start typing it and pick it from the list
          {example ? <>, such as {example.form}</> : null}
        </li>
        <li>a meaning, the way the grammar writes it, such as {example ? example.gloss : "go"}</li>
        <li>
          a category: root.class: and the grammar's short name for it, such as{" "}
          {example ? `root.class:${example.category}` : "root.class:Verb"}
        </li>
      </ul>
      <p className="vern-muted">Join several with | to find any of them.</p>
    </div>
  );
}

type Filter = Record<Exclude<SearchAnswer, "no">, boolean>;

interface Row {
  hit: WorkspaceHit;
  /** Undefined: the hit has no place to open. */
  occurrence?: Occurrence;
  /** Set on the hit's last row when more places exist than the search listed. */
  more: number;
}

interface FileGroup {
  path: string | undefined;
  rows: Row[];
}

/** The hits' places grouped by file, in order of first appearance; hits with no place come last. */
function byFile(hits: WorkspaceHit[]): FileGroup[] {
  const files = new Map<string, Row[]>();
  const none: Row[] = [];
  for (const hit of hits) {
    if (hit.occurrences.length === 0) {
      none.push({ hit, more: hit.occurrenceCount });
      continue;
    }
    const last = hit.occurrences.length - 1;
    hit.occurrences.forEach((occurrence, i) => {
      const rows = files.get(occurrence.path) ?? [];
      rows.push({
        hit,
        occurrence,
        more: i === last ? Math.max(0, hit.occurrenceCount - hit.occurrences.length) : 0,
      });
      files.set(occurrence.path, rows);
    });
  }
  const groups: FileGroup[] = [...files].map(([path, rows]) => ({
    path,
    rows: rows.sort((x, y) => (x.occurrence?.start ?? 0) - (y.occurrence?.start ?? 0)),
  }));
  return none.length > 0 ? [...groups, { path: undefined, rows: none }] : groups;
}

/** "Searched 20,000 of 30,188 words in 450 of 450 files", with `Partial: ` in front when anything was left out. */
function coverageSentence(c: NonNullable<WorkspaceOutcome["coverage"]>, partial: boolean): string {
  const n = (x: number) => x.toLocaleString("en-US");
  const body = `searched ${n(c.words.searched)} of ${n(c.words.total)} words in ${n(c.files.searched)} of ${n(c.files.total)} files`;
  return partial ? `Partial: ${body}` : `${body[0]?.toUpperCase()}${body.slice(1)}`;
}

/** "12 confirmed (340 tokens)": words and the tokens they stand for. */
function answerCount(words: number, tokens: number, answer: string): string {
  return `${words} ${answer} (${tokens} ${tokens === 1 ? "token" : "tokens"})`;
}

/** The wordform with the first picked morpheme form found in it marked (whole grapheme clusters), else the whole word. */
function Marked({ word, needles }: { word: string; needles: string[] }) {
  for (const n of needles) {
    const range = markRange(word, n);
    if (range) {
      const [from, to] = range;
      return (
        <>
          {word.slice(0, from)}
          <mark className="vern-hit-word">{word.slice(from, to)}</mark>
          {word.slice(to)}
        </>
      );
    }
  }
  return <mark className="vern-hit-word">{word}</mark>;
}

const ANSWER_WORD: Record<SearchAnswer, string> = {
  confirmed: "confirmed",
  maybe: "maybe",
  undecided: "undecided",
  no: "no",
};

/** One hit's place as a tree leaf. Memoised: a filter chip or a collapse leaves the rows it did not change alone. */
const HitRow = memo(function HitRow({
  row,
  project,
  needles,
  onOpen,
}: {
  row: Row;
  /** What the host calls the hit's project. */
  project: string | undefined;
  needles: string[];
  onOpen: (o: Occurrence) => void;
}) {
  const { hit, occurrence, more } = row;
  const place = occurrence;
  const full = [
    hit.wordform + (place ? ` :${place.line + 1}` : ""),
    hit.answer !== "confirmed" ? ANSWER_WORD[hit.answer] : "",
    project ?? "",
    hit.reason ? reasonText(hit.reason) : "",
    hit.via === "lowercase" ? "found as lowercase" : "",
    more > 0 ? `+${more} more` : "",
    ...hit.analyses.map(morphLine),
  ]
    .filter((x) => x !== "")
    .join(" \u00B7 ");
  const parts: ReactNode[] = [
    ...(hit.answer !== "confirmed"
      ? [
          <span className="vern-hit-part" key="answer">
            {ANSWER_WORD[hit.answer]}
          </span>,
        ]
      : []),
    ...(project
      ? [
          <span className="vern-hit-part" key="project">
            {project}
          </span>,
        ]
      : []),
    ...(hit.reason
      ? [
          <span className="vern-hit-part" key="reason">
            {reasonText(hit.reason)}
          </span>,
        ]
      : []),
    ...(hit.via === "lowercase"
      ? [
          <span className="vern-hit-part" key="via">
            found as lowercase
          </span>,
        ]
      : []),
    ...(more > 0
      ? [
          <span className="vern-hit-part" key="more">
            +{more} more
          </span>,
        ]
      : []),
    ...hit.analyses.map((a) => (
      <span className="vern-hit-part" key={a.id}>
        {morphLine(a)}
      </span>
    )),
  ];
  return (
    <TreeRow
      title={full}
      depth={1}
      icon={hit.answer === "confirmed" ? "check" : "question"}
      label={
        <>
          <Marked word={hit.wordform} needles={needles} />
          {place ? <span className="vern-muted"> :{place.line + 1}</span> : null}
        </>
      }
      {...(parts.length > 0 ? { description: parts } : {})}
      {...(place ? { onClick: () => onOpen(place) } : {})}
    />
  );
});

/** Rows traced while a search runs, so the parses are not held up by hundreds of traces (#322). */
export const LIVE_TRACE_ROWS = 40;

/** How many hit rows show before "Show more". */
export const ROW_CAP = 200;

function FileTree({
  groups,
  projects,
  needles,
  onOpen,
  onTrace,
  running,
}: {
  groups: FileGroup[];
  projects: SearchState["hitProjects"];
  needles: string[];
  onOpen: (o: Occurrence) => void;
  /** The search still runs: only a screenful of rows is traced now (#322), the rest once it ends. */
  running: boolean;
  /** Called with the shown hits that still need a trace, also while the search runs (the host caps those, #322). */
  onTrace: ((hits: { wordform: string; project?: string }[]) => void) | undefined;
}) {
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const [limit, setLimit] = useState(ROW_CAP);
  const wrap = useRef<HTMLDivElement>(null);
  // Set when "Show more" is about to unmount with the last batch: the tree item to focus once it is drawn.
  const focusAt = useRef<number | undefined>(undefined);
  const toggle = (key: string) =>
    setClosed((c) => {
      const next = new Set(c);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  let budget = limit;
  let hidden = 0;
  const shownGroups = groups.map((g) => {
    const key = g.path ?? "\u0000none";
    const open = !closed.has(key);
    const rows = open ? g.rows.slice(0, budget) : [];
    budget -= rows.length;
    if (open) hidden += g.rows.length - rows.length;
    return { g, key, open, rows };
  });
  // A row is traced when it is shown (#284): the first rows, and each batch "Show more" adds. Asked once per hit.
  const asked = useRef(new Set<string>());
  const askedLive = useRef(0);
  const trace = useRef(onTrace);
  trace.current = onTrace;
  // A run that ends builds its rows afresh (a capped run's second pass): what the page asked while it ran is void.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only the end of a run matters
  useEffect(() => {
    if (running) return;
    asked.current.clear();
    askedLive.current = 0;
  }, [running]);
  const need = shownGroups.flatMap(({ rows }) =>
    rows.filter((r) => r.hit.untraced && r.hit.answer === "confirmed").map((r) => r.hit),
  );
  const needKey = need.map((h) => `${h.project ?? ""}\u0000${h.wordform}`).join("\u0001");
  // biome-ignore lint/correctness/useExhaustiveDependencies: needKey stands for need
  useEffect(() => {
    if (!trace.current) return;
    let fresh = need.filter((h) => !asked.current.has(`${h.project ?? ""}\u0000${h.wordform}`));
    if (running) {
      fresh = fresh.slice(0, Math.max(0, LIVE_TRACE_ROWS - askedLive.current));
      askedLive.current += fresh.length;
    }
    if (fresh.length === 0) return;
    for (const h of fresh) asked.current.add(`${h.project ?? ""}\u0000${h.wordform}`);
    trace.current(
      fresh.map((h) => ({ wordform: h.wordform, ...(h.project ? { project: h.project } : {}) })),
    );
  }, [needKey, onTrace !== undefined, running]);
  useLayoutEffect(() => {
    const at = focusAt.current;
    focusAt.current = undefined;
    if (at === undefined) return;
    wrap.current?.querySelectorAll<HTMLElement>('[role="treeitem"]')[at]?.focus();
  });
  // The tree item index of the first row the next batch shows, in document order.
  const firstNewItem = (): number => {
    let index = 0;
    let before = limit;
    for (const g of groups) {
      index += 1;
      if (closed.has(g.path ?? "\u0000none")) continue;
      const shown = Math.min(g.rows.length, before);
      if (shown < g.rows.length && before - shown === 0) return index + shown;
      index += shown;
      before -= shown;
    }
    return index;
  };
  return (
    <div ref={wrap} style={{ display: "contents" }}>
      <Tree label="Results">
        {shownGroups.map(({ g, key, open, rows }) => (
          <Fragment key={key}>
            <TreeRow
              icon="file"
              expanded={open}
              title={g.path ?? "No location"}
              onToggle={() => toggle(key)}
              label={
                <>
                  <span className="vern-file-name">{g.path ?? "No location"}</span>{" "}
                  <Badge>{g.rows.length}</Badge>
                </>
              }
            />
            {rows.map((r) => (
              <HitRow
                key={`${r.hit.project ?? ""}\u0000${r.hit.wordform}\u0000${r.occurrence?.start ?? ""}`}
                row={r}
                project={r.hit.project ? projects?.[r.hit.project] : undefined}
                needles={needles}
                onOpen={onOpen}
              />
            ))}
          </Fragment>
        ))}
      </Tree>
      {hidden > 0 ? (
        <Button
          variant="secondary"
          onClick={() => {
            if (hidden <= ROW_CAP) focusAt.current = firstNewItem();
            setLimit((l) => l + ROW_CAP);
          }}
        >
          {`Show ${Math.min(ROW_CAP, hidden)} more (${hidden} not shown)`}
        </Button>
      ) : null}
    </div>
  );
}

/** The same message across many files is one line with a count. */
function errorGroups(errors: WorkspaceOutcome["readErrors"]): [string, string[]][] {
  const by = new Map<string, string[]>();
  for (const e of errors) by.set(e.message, [...(by.get(e.message) ?? []), e.path]);
  return [...by];
}

const labelOf = (c: EntryChoice) =>
  [c.form, c.category, c.gloss ? `'${c.gloss}'` : ""].filter((x) => x !== "").join(" \u00B7 ");
const UNKNOWN_ENTRY: Omit<EntryChoice, "id"> = {
  form: "entry not in this project",
  category: "",
  gloss: "",
};
const NO_LEXICON_ENTRY: Omit<EntryChoice, "id"> = {
  form: "entry (no lexicon loaded)",
  category: "",
  gloss: "",
};
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What the resolved-token line calls a token: a gloss or category as typed; an entry by its label, never its id. */
function resolvedName(r: { kind: string; token: string }, picked: readonly EntryChoice[]): string {
  const t = r.token.toLowerCase();
  const hit = picked.find((c) => {
    const cid = c.id.toLowerCase();
    return cid === t || cid === `entry:${t}` || cid.startsWith(`entry:${t}:`) || cid === `msa:${t}`;
  });
  if (hit) return `entry ${hit.form}`;
  if (r.kind === "entry" || r.kind === "msa" || GUID.test(r.token)) return "an entry";
  return `${r.kind} ${r.token}`;
}

/** Builds the query token for one sense pick per vern#293 owner rulings. */
function tokenOfPick(row: LexiconSearchRow): string {
  if (row.kind !== "root" && row.msaGuid) return `msa:${row.msaGuid}`;
  if (row.kind === "root" && row.entryGuid && row.msaGuid)
    return `entry:${row.entryGuid}:${row.msaGuid}`;
  if (row.entryGuid) return `entry:${row.entryGuid}`;
  if (row.msaGuid) return `msa:${row.msaGuid}`;
  return row.form;
}

const suppressSearchDropdown = (v: string): boolean => {
  const t = v.trim();
  return t.startsWith("{") || t.includes("|") || /^(?:entry|msa|root\.class):/i.test(t);
};

function removedLine(names: readonly string[], kept: boolean): string {
  const [was, it, its] =
    names.length === 1 ? ["was", "It was", "Its"] : ["were", "They were", "Their"];
  if (kept)
    return `${names.join(", ")} ${was} removed. ${its} hits were removed from these results.`;
  return `${names.join(", ")} ${was} removed. ${it} open for that search, so the results were cleared.`;
}

/** A line about what the last search covered, with the way to run it again; it never runs by itself. */
function SearchAgain(props: { children: ReactNode; disabled: boolean; onClick: () => void }) {
  return (
    <div className="vern-search-again">
      <p role="status">{props.children}</p>
      <Button variant="secondary" disabled={props.disabled} onClick={props.onClick}>
        Search again
      </Button>
    </div>
  );
}

export function SearchView({
  state,
  onRun,
  onCancel,
  onScope,
  onOpen,
  onExport,
  onTrace,
  onEntries,
  onMorphemes,
  onEntryGet,
}: SearchViewProps) {
  const root = useRef<HTMLDivElement>(null);
  const runningNow = useRef(false);
  runningNow.current = state.status === "running";
  // The cursor goes to the query box when this webview gains focus (the Vern icon was clicked) and
  // nothing in the view holds it yet. A webview VS Code restored at startup has no focus, so nothing is
  // stolen; a search that is already running arrived with the reveal and keeps the cursor where it was.
  useEffect(() => {
    const take = () => {
      const active = document.activeElement;
      if (runningNow.current || (active !== null && active !== document.body)) return;
      root.current?.querySelector<HTMLInputElement>(".vern-search-query input")?.focus();
    };
    // The page can load after VS Code gave the webview focus, so no focus event comes: ask once.
    if (document.hasFocus()) take();
    window.addEventListener("focus", take);
    return () => window.removeEventListener("focus", take);
  }, []);
  const initial = splitQuery(state.query);
  const [text, setText] = useState(initial.free);
  const [picked, setPicked] = useState<EntryChoice[]>([]);
  const [noLexicon, setNoLexicon] = useState(false);
  const [pickerDismiss, setPickerDismiss] = useState(0);
  const [shown, setShown] = useState<Filter>({ confirmed: true, maybe: true, undecided: true });
  const running = state.status === "running";
  // Another project was picked or the project closed: the chosen morphemes were its entries. The typed text stays.
  const [epoch, setEpoch] = useState(state.projectEpoch);
  if (epoch !== state.projectEpoch) {
    setEpoch(state.projectEpoch);
    setPicked([]);
    setNoLexicon(false);
  }

  const lookup = useRef(onEntries);
  lookup.current = onEntries;
  const openRef = useRef(onOpen);
  openRef.current = onOpen;
  const open = useCallback((o: Occurrence) => openRef.current(o), []);
  // A query that names entries or MSAs shows their labels; the ids never reach the screen. A change of project
  // cancels a lookup still under way, so it cannot put the old project's chips back.
  // biome-ignore lint/correctness/useExhaustiveDependencies: projectEpoch cancels the lookup, it is not read
  useEffect(() => {
    let live = true;
    const { chips } = splitQuery(state.query);
    void Promise.all(
      chips.map(async ({ token, lookupId }) => {
        const found = await lookup.current({ id: lookupId });
        if (found === null) return { id: token, ...NO_LEXICON_ENTRY, lexicon: false };
        const choice = found[0];
        return {
          ...(choice ? { ...choice, id: token } : { id: token, ...UNKNOWN_ENTRY }),
          lexicon: true,
        };
      }),
    ).then((found) => {
      if (!live) return;
      setPicked(found.map(({ lexicon: _lexicon, ...c }) => c));
      if (found.length > 0) setNoLexicon(found.some((f) => !f.lexicon));
    });
    return () => {
      live = false;
    };
  }, [state.query, state.projectEpoch]);

  // When nothing matches, the grammar's own entries show what can be typed (#297).
  const noMatch = state.status === "error" && state.error?.code === "no_match";
  const [examples, setExamples] = useState<EntryChoice[]>([]);
  useEffect(() => {
    if (!noMatch) return;
    let live = true;
    void lookup.current({ sample: true }).then((found) => {
      if (live) setExamples(found ?? []);
    });
    return () => {
      live = false;
    };
  }, [noMatch]);

  const chooseMorpheme = (row: LexiconSearchRow) => {
    const token = tokenOfPick(row);
    const choice: EntryChoice = {
      id: token,
      form: row.form,
      category: row.category ?? "",
      gloss: row.gloss ?? "",
    };
    setPicked((p) => (p.some((x) => x.id === token) ? p : [...p, choice]));
    setText("");
  };
  const query = [
    ...picked.map((c) => (c.id.includes(":") ? c.id : `entry:${c.id}`)),
    ...(text.trim() === "" ? [] : [text.trim()]),
  ].join(" | ");
  const submit = () => {
    setPickerDismiss((n) => n + 1);
    if (!running && query !== "") onRun(query);
  };
  const o = state.outcome;
  const needles = useMemo(
    () => picked.map((c) => c.form.replace(/^[-=~*]+|[-=~*]+$/g, "").toLowerCase()),
    [picked],
  );
  // Every listed hit's places, grouped once per outcome; a chip then filters the same row objects, so memoised rows stay put.
  const allGroups = useMemo(() => byFile((o?.hits ?? []).filter((h) => h.answer !== "no")), [o]);
  const groups = useMemo(
    () =>
      allGroups
        .map((g) => ({
          ...g,
          rows: g.rows.filter((r) => r.hit.answer !== "no" && shown[r.hit.answer]),
        }))
        .filter((g) => g.rows.length > 0),
    [allGroups, shown],
  );
  const filesWithHits = allGroups.filter((g) => g.path !== undefined).length;
  const unparsed = (o?.hits ?? []).filter(
    (h) => h.reason === "confirm.stopped" || h.reason === "confirm.limit",
  ).length;
  const cover = o?.coverage;
  const partial =
    o !== undefined &&
    (o.truncated > 0 ||
      o.omitted.files > 0 ||
      o.omitted.oversize > 0 ||
      o.omitted.overTotal > 0 ||
      unparsed > 0 ||
      (cover !== undefined &&
        (cover.words.searched < cover.words.total || cover.files.searched < cover.files.total)));
  const placesComplete = (o?.hits ?? []).every((h) => h.occurrenceCount <= h.occurrences.length);
  return (
    <div className="vern-search" ref={root}>
      <div className="vern-search-form">
        <div className="vern-search-query">
          {picked.length > 0 ? (
            <div className="vern-entry-chips">
              {picked.map((c) => (
                <Chip key={c.id}>
                  <span>{labelOf(c)}</span>
                  <IconButton
                    icon="close"
                    label={`Remove ${labelOf(c)}`}
                    onClick={() => setPicked((p) => p.filter((x) => x.id !== c.id))}
                  />
                </Chip>
              ))}
            </div>
          ) : null}
          <MorphemePicker
            // Its Category and Slot filters are of one project; the typed text is held here and stays.
            key={state.projectEpoch ?? 0}
            label="Query"
            value={text}
            placeholder="Morpheme or entry; or gloss, root.class:Verb  (separate with |)"
            onChange={setText}
            onSearch={onMorphemes}
            onPick={chooseMorpheme}
            onEnter={submit}
            {...(onEntryGet ? { onEntryGet } : {})}
            {...(state.ws ? { entryWs: state.ws } : {})}
            {...(state.featureAbbreviations
              ? { featureAbbreviations: state.featureAbbreviations }
              : {})}
            showFullFeatureNames={state.showFullFeatureNames ?? false}
            resetKey={`${state.projectId ?? ""}:${state.resetKey ?? 0}`}
            dismissKey={pickerDismiss}
            {...(state.picker ? { seed: state.picker } : {})}
            suppressDropdown={suppressSearchDropdown}
            trailingAction={
              running ? (
                <Button variant="secondary" onClick={onCancel}>
                  Cancel
                </Button>
              ) : (
                <Button disabled={query === ""} onClick={submit}>
                  Search
                </Button>
              )
            }
          />
          {noLexicon ? (
            <Alert>
              No lexicon is loaded, so entries cannot be listed. Pick a FieldWorks project, then
              type again.
            </Alert>
          ) : null}
        </div>
      </div>
      {state.project ? <p className="vern-muted">Project {state.project}</p> : null}
      {state.notSearched ? (
        <SearchAgain onClick={() => onRun(state.query)} disabled={running}>
          {`These results do not include ${state.notSearched.join(", ")}, added since this search.`}
        </SearchAgain>
      ) : null}
      {state.removed ? (
        <SearchAgain onClick={() => onRun(state.query)} disabled={running}>
          {removedLine(state.removed, state.outcome !== undefined)}
        </SearchAgain>
      ) : null}
      {state.status === "idle" && !state.removed ? (
        <Alert>Type a query to search the workspace.</Alert>
      ) : null}
      <div className="vern-search-scope">
        <span className="vern-muted">
          {state.scope ? `Folder: ${state.scope}` : "Whole workspace"}
        </span>
        <Button variant="secondary" disabled={running} onClick={() => onScope("current")}>
          This folder
        </Button>
        <Button variant="secondary" disabled={running} onClick={() => onScope("pick")}>
          Choose folder...
        </Button>
        {state.scope ? (
          <Button variant="secondary" disabled={running} onClick={() => onScope("workspace")}>
            Whole workspace
          </Button>
        ) : null}
      </div>
      {running ? (
        <Alert>
          {state.progress?.confirming
            ? `Parsing the words the screen could not rule out: ${state.progress.confirming.done} of ${state.progress.confirming.total}. Cancel now keeps what is parsed.`
            : `Searching${
                state.progress
                  ? `: ${state.progress.files} files read, ${state.progress.wordforms} words found, ${state.progress.screened} screened`
                  : "..."
              }`}
        </Alert>
      ) : null}
      {state.status === "cancelled" ? <Alert>Search cancelled.</Alert> : null}
      {state.status === "error" && state.error ? (
        <Alert tone="error">
          <strong>{HEADLINES[state.error.code] ?? "The search failed"}</strong>
          <p>{state.error.message}</p>
          <p className="vern-muted">{state.error.code}</p>
        </Alert>
      ) : null}
      {noMatch ? <WhatToType example={examples[0]} /> : null}
      {(state.status === "done" || running) && o ? (
        <div className="vern-search-results">
          <p role="status">
            {running ? "Partial result so far. " : ""}
            {cover ? <strong>{coverageSentence(cover, partial)}. </strong> : null}
            {[
              answerCount(o.counts.confirmed, o.tokens.confirmed, "confirmed"),
              answerCount(o.counts.maybe, o.tokens.maybe, "maybe"),
              ...(o.counts.undecided > 0
                ? [answerCount(o.counts.undecided, o.tokens.undecided, "undecided")]
                : []),
            ].join(" · ")}
            {filesWithHits > 0
              ? ` in ${placesComplete ? "" : "at least "}${filesWithHits} ${filesWithHits === 1 ? "file" : "files"} with hits`
              : ""}
            {o.confirm.stopped
              ? `. Stopped: ${o.confirm.parsed} of ${o.confirm.survivors} words were parsed`
              : ""}
          </p>
          {o.addedStemsUnsearched ? <p role="note">{ADDED_STEMS_NOTE}</p> : null}
          {running && o.hits.length < o.counts.confirmed + o.counts.maybe + o.counts.undecided ? (
            <p className="vern-muted" role="note">
              Listing the first {o.hits.length} words while the search runs; the counts above are
              exact, and every word is listed when it ends.
            </p>
          ) : null}
          {!running ? (
            <div className="vern-search-export">
              <Button variant="secondary" onClick={() => onExport("copy-tsv")}>
                Copy as TSV
              </Button>
              <Button variant="secondary" onClick={() => onExport("save-csv")}>
                Save as CSV
              </Button>
              <span className="vern-muted">
                form, answer, tokens, files, analysis, tokens per file, reason; a first line says
                what was covered
              </span>
            </div>
          ) : null}
          <div className="vern-chips">
            {GROUPS.map((g) => (
              <ToggleChip
                key={g.answer}
                pressed={shown[g.answer]}
                title={g.hint}
                onToggle={(on) => setShown((f) => ({ ...f, [g.answer]: on }))}
              >
                {g.title} <Badge>{o.counts[g.answer]}</Badge>
              </ToggleChip>
            ))}
          </div>
          {o.resolved.map((r) => (
            <p className="vern-muted" key={`${r.kind}:${r.token}`}>
              {resolvedName(r, picked)}: {r.msas} {r.msas === 1 ? "analysis" : "analyses"} in{" "}
              {r.entries} {r.entries === 1 ? "entry" : "entries"}
            </p>
          ))}
          {o.deadlineSettled > 0 ? (
            <p role="note">
              {o.deadlineSettled} {o.deadlineSettled === 1 ? "word was" : "words were"} not screened
              in time and {o.deadlineSettled === 1 ? "was" : "were"} checked by parsing.
            </p>
          ) : null}
          {o.truncated > 0 ? (
            <p role="note">
              {o.coverage.words.total - o.coverage.words.searched} words ({o.truncated} occurrences)
              were not searched: more than {o.limits?.maxWordforms ?? "the limit of"} distinct
              words. Raise <code>vern.search.maxWordforms</code> to search them.
            </p>
          ) : null}
          {o.omitted.files > 0 ? (
            <p role="note">
              {o.omitted.files} files were not read: more than{" "}
              {o.limits?.maxFiles ?? "the limit of"} files. Raise <code>vern.search.maxFiles</code>,
              or search a folder.
            </p>
          ) : null}
          {o.omitted.oversize > 0 ? (
            <p role="note">
              {o.omitted.oversize} files were skipped: over{" "}
              {o.limits ? `${o.limits.maxFileBytes / 1_000_000} MB` : "the size limit"}. Raise{" "}
              <code>vern.search.maxFileSizeMB</code> to read them.
            </p>
          ) : null}
          {unparsed > 0 ? (
            <p role="note">
              {unparsed} words were not parsed, so they stay Maybe. Search again to parse them.
            </p>
          ) : null}
          {o.prescreened ? (
            <p className="vern-muted">
              {o.prescreened} words with no letter in the project's script were not searched.
            </p>
          ) : null}
          <p role="note" aria-label="Differences from Motif" className="vern-muted">
            Matches like Motif's morph query, except: a capitalised word is also tried in lowercase,
            and only text in the project's vernacular languages is searched. Class and
            inflection-type names are refused, not searched.
          </p>
          {o.skipped.length > 0 ? (
            <p className="vern-muted">{o.skipped.length} files have no reader and were skipped.</p>
          ) : null}
          {errorGroups(o.readErrors).map(([message, paths]) => (
            <p key={message} role="alert">
              {message} ({paths.length} files skipped).
            </p>
          ))}
          {o.problemFiles.length > 0 ? (
            <details>
              <summary>{o.problemFiles.length} files had extraction problems</summary>
              <ul>
                {o.problemFiles.map((f) => (
                  <li key={f}>{f}</li>
                ))}
              </ul>
            </details>
          ) : null}
          {o.wordforms === 0 ? <p>No words were found in the workspace files.</p> : null}
          <FileTree
            groups={groups}
            projects={state.hitProjects}
            needles={needles}
            onOpen={open}
            onTrace={onTrace}
            running={running}
          />
          <section aria-label="No">
            <h3>No ({o.counts.no})</h3>
            <p className="vern-muted">
              {o.counts.no === 0
                ? "Every wordform may use it."
                : o.addedStemsUnsearched
                  ? "PanGloss's grammar rules these words out, or they are built on stems you added, which this search did not look at. They are not listed"
                  : "PanGloss's grammar rules these words out, so they are not listed"}
            </p>
          </section>
        </div>
      ) : null}
    </div>
  );
}
