import type { Result, WorkspaceOutcome } from "@vern/engine";
import type { SearchState } from "@vern/ui/host";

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
