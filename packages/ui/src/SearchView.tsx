import type {
  Analysis,
  Occurrence,
  SearchAnswer,
  WorkspaceHit,
  WorkspaceOutcome,
} from "@vern/engine";
import { type FormEvent, useEffect, useRef, useState } from "react";
import "./primitives/theme.css";
import "./SearchView.css";
import type { EntryChoice, SearchState } from "./protocol.ts";

export interface SearchViewProps {
  state: SearchState;
  onRun: (query: string) => void;
  onCancel: () => void;
  onOpen: (occurrence: Occurrence) => void;
  /** The morpheme picker's lexicon lookup (`search.entries`). */
  onEntries: (q: { text: string } | { id: string }) => Promise<EntryChoice[] | null>;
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
  { answer: "maybe", title: "Maybe", hint: "the screen cannot rule it out; no parse settled it" },
  { answer: "undecided", title: "Undecided", hint: "the screen could not decide" },
];

function morphLine(a: Analysis): string {
  return a.morphs.map((m) => (m.gloss ? `${m.headword} (${m.gloss})` : m.headword)).join(" + ");
}

/** A hit's project is its cached copy's path; show the project's name. */
const projectName = (path: string): string =>
  (path.split(/[\\/]/).pop() ?? path).replace(/\.fwdata$/i, "");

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

function FileIcon() {
  return (
    <svg className="vern-icon" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <path fill="currentColor" d="M4 1h5.6L13 4.4V15H4zm1 1v12h7V5H9V2zm5 .7V4h1.3z" />
    </svg>
  );
}

/** The wordform with the first picked morpheme form found in it marked, else the whole word. */
function Marked({ word, needles }: { word: string; needles: string[] }) {
  const lower = word.toLowerCase();
  for (const n of needles) {
    const at = n === "" ? -1 : lower.indexOf(n);
    if (at >= 0) {
      return (
        <>
          {word.slice(0, at)}
          <mark className="vern-hit-word">{word.slice(at, at + n.length)}</mark>
          {word.slice(at + n.length)}
        </>
      );
    }
  }
  return <mark className="vern-hit-word">{word}</mark>;
}

function RowBody({ row, needles }: { row: Row; needles: string[] }) {
  const { hit, occurrence, more } = row;
  return (
    <>
      <span className="vern-hit-head">
        <Marked word={hit.wordform} needles={needles} />
        {occurrence ? <span className="vern-muted"> :{occurrence.line + 1}</span> : null}
        {hit.project ? <span className="vern-muted"> {projectName(hit.project)}</span> : null}
        {hit.reason ? <span className="vern-hit-reason"> {hit.reason}</span> : null}
        {hit.via === "lowercase" ? <span className="vern-muted"> found as lowercase</span> : null}
        {more > 0 ? <span className="vern-muted"> +{more} more</span> : null}
      </span>
      {hit.analyses.map((a) => (
        <span className="vern-hit-analysis" key={a.id}>
          {morphLine(a)}
        </span>
      ))}
    </>
  );
}

function FileTree({
  hits,
  needles,
  onOpen,
}: {
  hits: WorkspaceHit[];
  needles: string[];
  onOpen: (o: Occurrence) => void;
}) {
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const groups = byFile(hits);
  const toggle = (key: string) =>
    setClosed((c) => {
      const next = new Set(c);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  return (
    <div role="tree" aria-label="Results" className="vern-tree">
      {groups.map((g) => {
        const key = g.path ?? "\u0000none";
        const open = !closed.has(key);
        return (
          <div role="none" key={key}>
            <button
              type="button"
              className="vern-file"
              aria-expanded={open}
              onClick={() => toggle(key)}
            >
              <span className="vern-chevron" aria-hidden="true">
                {open ? "\u25BE" : "\u25B8"}
              </span>
              <FileIcon />
              <span className="vern-file-name">{g.path ?? "No location"}</span>
              <span className="vern-badge">{g.rows.length}</span>
            </button>
            {open ? (
              // biome-ignore lint/a11y/useSemanticElements: a tree group is not a fieldset
              <div role="group" className="vern-rows">
                {g.rows.map((r) => (
                  <div
                    role="treeitem"
                    tabIndex={-1}
                    aria-selected={false}
                    className="vern-hit"
                    data-answer={r.hit.answer}
                    key={`${r.hit.project ?? ""}\u0000${r.hit.wordform}\u0000${r.occurrence?.start ?? ""}`}
                  >
                    {r.occurrence ? (
                      <button
                        type="button"
                        className="vern-row"
                        onClick={() => r.occurrence && onOpen(r.occurrence)}
                      >
                        <RowBody row={r} needles={needles} />
                      </button>
                    ) : (
                      <div className="vern-row">
                        <RowBody row={r} needles={needles} />
                      </div>
                    )}
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

/** The morpheme search page: a query box, the answer groups, and clear messages for what went wrong. */
/** The same message across many files is one line with a count. */
function errorGroups(errors: WorkspaceOutcome["readErrors"]): [string, string[]][] {
  const by = new Map<string, string[]>();
  for (const e of errors) by.set(e.message, [...(by.get(e.message) ?? []), e.path]);
  return [...by];
}

const ENTRY_PREFIX = /^entry:(\S+)$/;
const labelOf = (c: EntryChoice) =>
  [c.form, c.category, c.gloss ? `'${c.gloss}'` : ""].filter((x) => x !== "").join(" \u00B7 ");
const UNKNOWN_ENTRY: Omit<EntryChoice, "id"> = {
  form: "entry not in this project",
  category: "",
  gloss: "",
};

/** The query's `entry:<id>` items are chips; the rest is free text. */
function splitQuery(query: string): { ids: string[]; free: string } {
  const parts = query.split("|").map((x) => x.trim());
  const ids: string[] = [];
  const free: string[] = [];
  for (const p of parts) {
    const m = ENTRY_PREFIX.exec(p);
    if (m?.[1]) ids.push(m[1]);
    else if (p !== "") free.push(p);
  }
  return { ids, free: free.join(" | ") };
}

export function SearchView({ state, onRun, onCancel, onOpen, onEntries }: SearchViewProps) {
  const initial = splitQuery(state.query);
  const [text, setText] = useState(initial.free);
  const [picked, setPicked] = useState<EntryChoice[]>([]);
  const [options, setOptions] = useState<EntryChoice[]>([]);
  const [shown, setShown] = useState<Filter>({ confirmed: true, maybe: true, undecided: true });
  const asked = useRef(0);
  const running = state.status === "running";

  const lookup = useRef(onEntries);
  lookup.current = onEntries;
  // A query that names entries shows their labels; the ids never reach the screen.
  useEffect(() => {
    let live = true;
    void Promise.all(
      splitQuery(state.query).ids.map(
        async (id) => (await lookup.current({ id }))?.[0] ?? { id, ...UNKNOWN_ENTRY },
      ),
    ).then((found) => {
      if (live) setPicked(found);
    });
    return () => {
      live = false;
    };
  }, [state.query]);

  const type = (value: string) => {
    setText(value);
    const mine = ++asked.current;
    if (value.trim() === "" || value.includes("|") || /^\S+:/.test(value.trim())) {
      setOptions([]);
      return;
    }
    void onEntries({ text: value }).then((found) => {
      if (mine === asked.current) setOptions(found ?? []);
    });
  };
  const choose = (c: EntryChoice) => {
    asked.current++;
    setPicked((p) => (p.some((x) => x.id === c.id) ? p : [...p, c]));
    setText("");
    setOptions([]);
  };
  const query = [
    ...picked.map((c) => `entry:${c.id}`),
    ...(text.trim() === "" ? [] : [text.trim()]),
  ].join(" | ");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!running && query !== "") onRun(query);
  };
  const o = state.outcome;
  const needles = picked.map((c) => c.form.replace(/^[-=~*]+|[-=~*]+$/g, "").toLowerCase());
  return (
    <div className="vern-search">
      <form className="vern-search-form" onSubmit={submit}>
        <div className="vern-input">
          {picked.map((c) => (
            <span className="vern-chip-entry" key={c.id}>
              <b>{c.form}</b>
              {c.category ? <span>{c.category}</span> : null}
              {c.gloss ? <span>&lsquo;{c.gloss}&rsquo;</span> : null}
              <button
                type="button"
                aria-label={`Remove ${labelOf(c)}`}
                onClick={() => setPicked((p) => p.filter((x) => x.id !== c.id))}
              >
                {"\u00D7"}
              </button>
            </span>
          ))}
          <input
            aria-label="Query"
            value={text}
            placeholder={
              picked.length > 0
                ? ""
                : "Morpheme or entry; or gloss, root.class:Verb  (separate with |)"
            }
            onChange={(e) => type(e.target.value)}
          />
        </div>
        {running ? (
          <button type="button" onClick={onCancel}>
            Cancel
          </button>
        ) : (
          <button type="submit" disabled={query === ""}>
            Search
          </button>
        )}
      </form>
      {options.length > 0 ? (
        <div role="listbox" aria-label="Entries" className="vern-options">
          {options.map((c) => (
            <div
              role="option"
              aria-selected={false}
              key={c.id}
              tabIndex={-1}
              onClick={() => choose(c)}
              onKeyDown={(e) => e.key === "Enter" && choose(c)}
            >
              {labelOf(c)}
            </div>
          ))}
        </div>
      ) : null}
      {state.project ? <p className="vern-muted">Project {state.project}</p> : null}
      {state.status === "idle" ? <p role="status">Type a query to search the workspace.</p> : null}
      {running ? <p role="status">Searching...</p> : null}
      {state.status === "cancelled" ? <p role="status">Search cancelled.</p> : null}
      {state.status === "error" && state.error ? (
        <div role="alert" className="vern-search-error">
          <strong>{HEADLINES[state.error.code] ?? "The search failed"}</strong>
          <p>{state.error.message}</p>
          <p className="vern-muted">{state.error.code}</p>
        </div>
      ) : null}
      {state.status === "done" && o ? (
        <div className="vern-search-results">
          <p role="status">
            {[
              `${o.counts.confirmed} confirmed`,
              `${o.counts.maybe} maybe`,
              ...(o.counts.undecided > 0 ? [`${o.counts.undecided} undecided`] : []),
            ].join(" \u00B7 ")}{" "}
            in {o.files} {o.files === 1 ? "file" : "files"}
          </p>
          <div className="vern-chips">
            {GROUPS.map((g) => (
              <button
                type="button"
                key={g.answer}
                className="vern-chip"
                aria-pressed={shown[g.answer]}
                title={g.hint}
                onClick={() => setShown((f) => ({ ...f, [g.answer]: !f[g.answer] }))}
              >
                {g.title} <span className="vern-badge">{o.counts[g.answer]}</span>
              </button>
            ))}
          </div>
          {o.resolved.map((r) => (
            <p className="vern-muted" key={`${r.kind}:${r.token}`}>
              {r.kind} {r.token}: {r.msas} {r.msas === 1 ? "analysis" : "analyses"} in {r.entries}{" "}
              {r.entries === 1 ? "entry" : "entries"}
            </p>
          ))}
          {o.deadlineSettled > 0 ? (
            <p role="note">
              {o.deadlineSettled} {o.deadlineSettled === 1 ? "word was" : "words were"} not screened
              in time and {o.deadlineSettled === 1 ? "was" : "were"} checked by parsing.
            </p>
          ) : null}
          {o.truncated > 0 ? (
            <p role="note">{o.truncated} wordforms were left out: too many to search at once.</p>
          ) : null}
          {o.projectsLeftOut.length > 0 ? (
            <p role="note">
              Not searched, because the wordform limit was reached first:{" "}
              {o.projectsLeftOut.join(", ")}. Raise the result limit or search fewer files to
              include {o.projectsLeftOut.length === 1 ? "it" : "them"}.
            </p>
          ) : null}
          {o.omitted.files > 0 ? (
            <p role="note">{o.omitted.files} files were left out: over the file limit.</p>
          ) : null}
          {o.omitted.oversize > 0 ? (
            <p role="note">{o.omitted.oversize} files were skipped: over the size limit.</p>
          ) : null}
          {o.omitted.listingCapped ? (
            <p role="note">The workspace listing was cut short; some files were not searched.</p>
          ) : null}
          {o.omitted.overTotal > 0 ? (
            <p role="note">{o.omitted.overTotal} files were left out: over the total size limit.</p>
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
            hits={o.hits.filter((h) => h.answer !== "no" && shown[h.answer])}
            needles={needles}
            onOpen={onOpen}
          />
          <section aria-label="No">
            <h3>No ({o.counts.no})</h3>
            <p className="vern-muted">
              {o.counts.no === 0
                ? "Every wordform may use it."
                : "these wordforms cannot use it, so they are not listed"}
            </p>
          </section>
        </div>
      ) : null}
    </div>
  );
}
