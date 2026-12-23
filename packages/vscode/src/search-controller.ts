import {
  type LexiconDocument,
  type Result,
  stemsInForce,
  type WorkspaceOutcome,
} from "@vern/engine";
import type { Entry, MultiStr, WsInfo } from "@vern/fieldworks/types";
import {
  ENTRY_CHOICE_LIMIT,
  type EntryChoice,
  type MorphemeSearchReply,
  type SearchProgress,
  type SearchState,
  splitQuery,
} from "@vern/ui/host";

/** What a running search tells the controller: how far it has got, and the hits so far. */
export interface SearchReport {
  progress?: SearchProgress;
  partial?: WorkspaceOutcome;
}

export type SearchRun = (
  query: string,
  signal: AbortSignal,
  report: (r: SearchReport) => void,
) => Promise<Result<WorkspaceOutcome>>;

/** The page and the progress notification are told of a report at most this often (ms). */
const REPORT_EVERY_MS = 400;

/**
 * The search view's state machine, free of VS Code. One search runs at a time: starting another or
 * cancelling aborts the running one, and whatever the aborted run still returns is dropped.
 */
export class SearchController {
  state: SearchState = { query: "", status: "idle" };
  readonly #run: SearchRun;
  readonly #onChange: () => void;
  #running: { abort: AbortController; done: Promise<void> } | undefined;
  #scope: string | undefined;
  #draft = 0;
  #onProgress: ((p: SearchProgress) => void) | undefined;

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

  /** Another project's entries mean nothing here: forgets the last search and the entries its query named (#644). */
  otherProject(): void {
    this.state = { ...this.state, query: splitQuery(this.state.query).free };
    this.reset();
  }

  /**
   * Forgets the last search: stops a running one and drops its results and error. What was found under the old
   * grammar must not stay on the page after a reload (#327). The query text, scope and project stay.
   */
  reset(): void {
    this.#running?.abort.abort();
    this.#running = undefined;
    const { project, scope, query, draft } = this.state;
    this.state = {
      query,
      ...(draft ? { draft } : {}),
      status: "idle",
      ...(project ? { project } : {}),
      ...(scope ? { scope } : {}),
    };
    this.#onChange();
  }

  /** The folder the next search reads (relative label), or undefined for the whole workspace. */
  setScope(scope: string | undefined): void {
    this.#scope = scope;
    const { scope: _old, ...rest } = this.state;
    this.state = scope ? { ...rest, scope } : rest;
    this.#onChange();
  }

  #drafted(): { draft?: number } {
    return this.#draft ? { draft: this.#draft } : {};
  }

  /** Runs the query; resolves when it has finished, failed or been cancelled or replaced. */
  start(query: string, onProgress?: (p: SearchProgress) => void): Promise<void> {
    this.#running?.abort.abort();
    const abort = new AbortController();
    const { project } = this.state;
    if (query !== this.state.query) this.#draft += 1;
    this.#onProgress = onProgress;
    this.state = {
      query,
      ...this.#drafted(),
      status: "running",
      ...(project ? { project } : {}),
      ...(this.#scope ? { scope: this.#scope } : {}),
    };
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
    let last = 0;
    const report = (rep: SearchReport) => {
      if (this.#running !== mine) return;
      const { project, scope, outcome: kept } = this.state;
      // A progress-only report (every parse sends one) must not drop the hits the last partial brought.
      const outcome = rep.partial ?? kept;
      this.state = {
        query,
        ...this.#drafted(),
        status: "running",
        ...(project ? { project } : {}),
        ...(scope ? { scope } : {}),
        ...(rep.progress
          ? { progress: rep.progress }
          : this.state.progress
            ? { progress: this.state.progress }
            : {}),
        ...(outcome ? { outcome, partial: true as const } : {}),
      };
      const now = Date.now();
      if (now - last < REPORT_EVERY_MS) return;
      last = now;
      if (rep.progress) this.#onProgress?.(rep.progress);
      this.#onChange();
    };
    try {
      r = await this.#run(query, mine.abort.signal, report);
    } catch (e) {
      r = {
        ok: false,
        error: { code: "search_failed", message: e instanceof Error ? e.message : String(e) },
      };
    }
    // Replaced or cancelled while running: the newer state stands.
    if (this.#running !== mine) return;
    this.#running = undefined;
    const { project, scope } = this.state;
    const base = {
      query,
      ...this.#drafted(),
      ...(project ? { project } : {}),
      ...(scope ? { scope } : {}),
    };
    if (r.ok) this.state = { ...base, status: "done", outcome: r.value };
    else if (r.error.code === "cancelled") this.state = { ...base, status: "cancelled" };
    else this.state = { ...base, status: "error", error: r.error };
    this.#onChange();
  }

  /** Tells the page the state changed in place (the host traced hits of the finished outcome, #284). */
  changed(): void {
    this.#onChange();
  }

  cancel(): void {
    const running = this.#running;
    if (!running) return;
    running.abort.abort();
    // While the survivors are being parsed a cancel ends the run with what it parsed (#221): the run's own
    // outcome, marked stopped, becomes the state, so it is not dropped here.
    if (this.state.progress?.confirming) return;
    this.#running = undefined;
    const { project, scope } = this.state;
    this.state = {
      query: this.state.query,
      ...this.#drafted(),
      status: "cancelled",
      ...(project ? { project } : {}),
      ...(scope ? { scope } : {}),
    };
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

function choiceOf(e: Entry, list: readonly WsInfo[], sense = e.senses[0], id = e.id): EntryChoice {
  return {
    id,
    form: firstOf(e.headword, list, "vern") || firstOf(e.lexemeForm, list, "vern"),
    category: firstOf(sense?.posAbbr, list, "analysis"),
    gloss: firstOf(sense?.gloss, list, "analysis"),
  };
}

/**
 * The picker's entries: for typed text, those whose form starts with it, then whose first gloss starts with it,
 * then whose form contains it (ignoring case), at most `ENTRY_CHOICE_LIMIT`; for an id (`<entryId>`,
 * `entry:<entryId>`, `entry:<entryId>:<msaId>`, or `msa:<msaId>`), that one entry/sense. `null` when there is
 * no project index: the view says no lexicon is loaded.
 */
export function entryChoices(
  index: EntryIndex | undefined,
  q: { text: string } | { id: string } | { sample: true },
  supplied?: LexiconDocument,
): EntryChoice[] | null {
  if (!index) return null;
  const list = index.ws();
  if ("sample" in q) {
    // Entries that have both a category and a meaning make the best examples of what a query can say (#297).
    const found: EntryChoice[] = [];
    for (const id of index.entryIds()) {
      const e = index.entry(id);
      if (!e) continue;
      const c = choiceOf(e, list);
      if (c.form && c.category && c.gloss) found.push(c);
      if (found.length >= ENTRY_CHOICE_LIMIT) break;
    }
    // A meaning in plain lower-case words ("go", "picture") reads better to a Writer than a grammar label ("PL", "EUPH"): those first.
    const plain = (c: EntryChoice) => /^[a-z][a-z' -]+$/.test(c.gloss);
    return found.sort((a, b) => Number(plain(b)) - Number(plain(a)));
  }
  if ("id" in q) {
    const msaMatch = /^msa:([^:\s]+)$/.exec(q.id);
    if (msaMatch?.[1]) {
      const target = msaMatch[1].toLowerCase();
      for (const id of index.entryIds()) {
        const e = index.entry(id);
        const sense = e?.senses.find((s) => s.msaId?.toLowerCase() === target);
        if (e && sense) return [choiceOf(e, list, sense, q.id)];
      }
      return [];
    }
    const entryMatch = /^entry:([^:\s]+)(?::([^:\s]+))?$/.exec(q.id);
    const entryId = entryMatch?.[1] ?? q.id;
    const msaId = entryMatch?.[2]?.toLowerCase();
    const e = index.entry(entryId);
    if (!e) {
      const sup = supplied?.entries.find(
        (item) =>
          item.id === entryId ||
          (entryId.startsWith("sup_") && item.id === `pgl_${entryId.slice(4)}`),
      );
      if (!sup) return [];
      const sigId = sup.signatures[0];
      const sig = sigId ? supplied?.signatures.find((s) => s.id === sigId) : undefined;
      return [{ id: q.id, form: sup.stem, category: sig?.pos?.label ?? "", gloss: sup.gloss }];
    }
    const sense = msaId
      ? (e.senses.find((s) => s.msaId?.toLowerCase() === msaId) ?? e.senses[0])
      : e.senses[0];
    return [choiceOf(e, list, sense, q.id)];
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

/**
 * The Search picker's reply without the Added stems, which Search cannot search for yet (vern#592). They are known by
 * the ids of the lexicon PanGloss was handed. Build a Word shows its own note for them, so it takes the reply as it is.
 */
export function withoutAddedStems(
  reply: MorphemeSearchReply,
  lexicon: LexiconDocument | undefined,
): MorphemeSearchReply {
  if (reply.kind !== "ok" || stemsInForce(lexicon) === 0) return reply;
  const ids = new Set(lexicon?.entries.map((e) => e.id));
  const { outcome } = reply;
  const kind = { ...outcome.counts.kind };
  const category = { ...outcome.counts.category };
  const rows = outcome.rows.filter((r) => {
    if (!r.entryGuid || !ids.has(r.entryGuid)) return true;
    if (kind[r.kind]) kind[r.kind] = (kind[r.kind] as number) - 1;
    if (r.category && category[r.category])
      category[r.category] = (category[r.category] as number) - 1;
    return false;
  });
  return {
    ...reply,
    addedStems: true,
    outcome: {
      ...outcome,
      rows,
      totalMatched: outcome.totalMatched - (outcome.rows.length - rows.length),
      counts: { ...outcome.counts, kind, category },
    },
  };
}
