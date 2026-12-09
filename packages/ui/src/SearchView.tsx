import type {
  Analysis,
  Occurrence,
  SearchAnswer,
  WorkspaceHit,
  WorkspaceOutcome,
} from "@vern/engine";
import { type FormEvent, useState } from "react";
import "./primitives/theme.css";
import "./SearchView.css";
import type { SearchState } from "./protocol.ts";

export interface SearchViewProps {
  state: SearchState;
  onRun: (query: string) => void;
  onCancel: () => void;
  onOpen: (occurrence: Occurrence) => void;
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

const MAX_SHOWN = 5;

function morphLine(a: Analysis): string {
  return a.morphs.map((m) => (m.gloss ? `${m.headword} (${m.gloss})` : m.headword)).join(" + ");
}

/** A hit's project is its cached copy's path; show the project's name. */
const projectName = (path: string): string =>
  (path.split(/[\\/]/).pop() ?? path).replace(/\.fwdata$/i, "");

function Hit({ hit, onOpen }: { hit: WorkspaceHit; onOpen: (o: Occurrence) => void }) {
  const shown = hit.occurrences.slice(0, MAX_SHOWN);
  return (
    <li className="vern-hit" data-answer={hit.answer}>
      <span className="vern-hit-word">{hit.wordform}</span>
      {hit.project ? <span className="vern-muted"> {projectName(hit.project)}</span> : null}
      {hit.reason ? <span className="vern-hit-reason"> {hit.reason}</span> : null}
      {hit.via === "lowercase" ? <span className="vern-muted"> found as lowercase</span> : null}
      {hit.analyses.map((a) => (
        <div className="vern-hit-analysis" key={a.id}>
          {morphLine(a)}
        </div>
      ))}
      <div className="vern-hit-places">
        {shown.map((o) => (
          <button
            type="button"
            className="vern-link"
            key={`${o.path}:${o.start}`}
            onClick={() => onOpen(o)}
          >
            {o.path}:{o.line + 1}
          </button>
        ))}
        {hit.occurrenceCount > shown.length ? (
          <span className="vern-muted"> +{hit.occurrenceCount - shown.length} more</span>
        ) : null}
      </div>
    </li>
  );
}

/** The morpheme search page: a query box, the answer groups, and clear messages for what went wrong. */
/** The same message across many files is one line with a count. */
function errorGroups(errors: WorkspaceOutcome["readErrors"]): [string, string[]][] {
  const by = new Map<string, string[]>();
  for (const e of errors) by.set(e.message, [...(by.get(e.message) ?? []), e.path]);
  return [...by];
}

export function SearchView({ state, onRun, onCancel, onOpen }: SearchViewProps) {
  const [text, setText] = useState(state.query);
  const running = state.status === "running";
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!running && text.trim() !== "") onRun(text);
  };
  const o = state.outcome;
  return (
    <div className="vern-search">
      <form className="vern-search-form" onSubmit={submit}>
        <input
          aria-label="Query"
          value={text}
          placeholder="gloss, root.class:Verb, entry:ID, msa:ID  (separate with |)"
          onChange={(e) => setText(e.target.value)}
        />
        {running ? (
          <button type="button" onClick={onCancel}>
            Cancel
          </button>
        ) : (
          <button type="submit" disabled={text.trim() === ""}>
            Search
          </button>
        )}
      </form>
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
            {o.counts.confirmed} confirmed, {o.counts.maybe} maybe, {o.counts.undecided} undecided,{" "}
            {o.counts.no} no, of {o.wordforms} wordforms in {o.files} files.
          </p>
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
          {GROUPS.map((g) => {
            const hits = o.hits.filter((h) => h.answer === g.answer);
            return (
              <section key={g.answer} aria-label={g.title}>
                <h3>
                  {g.title} ({hits.length})
                </h3>
                <p className="vern-muted">{g.hint}</p>
                {hits.length > 0 ? (
                  <ul>
                    {hits.map((h) => (
                      <Hit key={`${h.project ?? ""}\u0000${h.wordform}`} hit={h} onOpen={onOpen} />
                    ))}
                  </ul>
                ) : null}
              </section>
            );
          })}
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
