import type { Result, WorkspaceOutcome } from "@vern/engine";
import type { Entry, MultiStr, WsInfo } from "@vern/fieldworks/types";
import { ENTRY_CHOICE_LIMIT, type EntryChoice, type SearchState } from "@vern/ui/host";

export type SearchRun = (query: string, signal: AbortSignal) => Promise<Result<WorkspaceOutcome>>;

/**
 * The search view's state machine, free of VS Code. One search runs at a time: starting another or
 * cancelling aborts the running one, and whatever the aborted run still returns is dropped.
 */
export class SearchController {
  state: SearchState = { query: "", status: "idle" };
  readonly #run: SearchRun;
  readonly #onChange: () => void;
  #running: { abort: AbortController; done: Promise<void> } | undefined;

  constructor(run: SearchRun, onChange: () => void, project?: string) {
    this.#run = run;
    this.#onChange = onChange;
    if (project) this.state = { ...this.state, project };
  }

  setProject(project: string | undefined): void {
    const { project: _old, ...rest } = this.state;
    this.state = project ? { ...rest, project } : rest;
    this.#onChange();
  }

  /** Runs the query; resolves when it has finished, failed or been cancelled or replaced. */
  start(query: string): Promise<void> {
    this.#running?.abort.abort();
    const abort = new AbortController();
    const { project } = this.state;
    this.state = { query, status: "running", ...(project ? { project } : {}) };
    this.#onChange();
    const mine: { abort: AbortController; done: Promise<void> } = {
      abort,
      done: Promise.resolve(),
    };
    mine.done = this.#finish(mine, query);
    this.#running = mine;
    return mine.done;
  }

  async #finish(mine: { abort: AbortController }, query: string): Promise<void> {
    let r: Result<WorkspaceOutcome>;
    try {
      r = await this.#run(query, mine.abort.signal);
    } catch (e) {
      r = {
        ok: false,
        error: { code: "search_failed", message: e instanceof Error ? e.message : String(e) },
      };
    }
    // Replaced or cancelled while running: the newer state stands.
    if (this.#running !== mine) return;
    this.#running = undefined;
    const { project } = this.state;
    const base = { query, ...(project ? { project } : {}) };
    if (r.ok) this.state = { ...base, status: "done", outcome: r.value };
    else if (r.error.code === "cancelled") this.state = { ...base, status: "cancelled" };
    else this.state = { ...base, status: "error", error: r.error };
    this.#onChange();
  }

  cancel(): void {
    const running = this.#running;
    if (!running) return;
    this.#running = undefined;
    running.abort.abort();
    const { project } = this.state;
    this.state = { query: this.state.query, status: "cancelled", ...(project ? { project } : {}) };
    this.#onChange();
  }
}

/** The part of the project index the morpheme picker reads. */
export interface EntryIndex {
  entryIds(): string[];
  entry(id: string): Entry | undefined;
  ws(): WsInfo[];
}

const firstOf = (ms: MultiStr | undefined, list: readonly WsInfo[], kind: "vern" | "analysis") => {
  if (!ms) return "";
  const ofKind = list.filter((w) => w.kind === kind);
  const w =
    kind === "vern"
      ? ofKind.find((x) => ms[x.id])
      : (ofKind.find((x) => x.isDefault && ms[x.id]) ?? ofKind.find((x) => ms[x.id]));
  if (w) return ms[w.id] ?? "";
  return Object.values(ms).find((t) => t !== "") ?? "";
};

function choiceOf(e: Entry, list: readonly WsInfo[]): EntryChoice {
  const sense = e.senses[0];
  return {
    id: e.id,
    form: firstOf(e.headword, list, "vern") || firstOf(e.lexemeForm, list, "vern"),
    category: firstOf(sense?.posAbbr, list, "analysis"),
    gloss: firstOf(sense?.gloss, list, "analysis"),
  };
}

/**
 * The picker's entries: for typed text, those whose form starts with it, then whose first gloss starts with it,
 * then whose form contains it (ignoring case), at most `ENTRY_CHOICE_LIMIT`; for an id, that one entry. `null` when there is no project index: the view says no lexicon is loaded.
 */
export function entryChoices(
  index: EntryIndex | undefined,
  q: { text: string } | { id: string },
): EntryChoice[] | null {
  if (!index) return null;
  const list = index.ws();
  if ("id" in q) {
    const e = index.entry(q.id);
    return e ? [choiceOf(e, list)] : [];
  }
  const t = q.text.trim().toLowerCase();
  if (t === "") return [];
  const starts: EntryChoice[] = [];
  const glossed: EntryChoice[] = [];
  const within: EntryChoice[] = [];
  for (const id of index.entryIds()) {
    const e = index.entry(id);
    if (!e) continue;
    const c = choiceOf(e, list);
    const bare = c.form.toLowerCase().replace(/^[-=~*]+|[-=~*]+$/g, "");
    if (bare.startsWith(t) || c.form.toLowerCase().startsWith(t)) starts.push(c);
    else if (c.gloss.toLowerCase().startsWith(t)) glossed.push(c);
    else if (c.form.toLowerCase().includes(t)) within.push(c);
  }
  return [...starts, ...glossed, ...within].slice(0, ENTRY_CHOICE_LIMIT);
}
