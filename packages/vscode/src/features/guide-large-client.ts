import type { Project } from "@vern/fwmd";
import type { LargeGuideAnalysis, LargeReply, LargeRequest } from "./guide-large.ts";

/** The part of a worker the client uses (a `worker_threads` Worker, or a fake in tests). */
export interface WorkerLike {
  postMessage(m: LargeRequest): void;
  on(event: "message", fn: (m: LargeReply) => void): unknown;
  on(event: "error", fn: (e: Error) => void): unknown;
  on(event: "exit", fn: (code: number) => void): unknown;
  terminate(): unknown;
}

/** What a read that was lost to a crash or an error says: the host logs it and shows it. */
export type ReadFailure = (key: string, message: string) => void;

type Outcome =
  | { state: "done"; analysis: LargeGuideAnalysis }
  | { state: "aborted" }
  | { state: "failed"; error: string };

/**
 * Reads large Guides one at a time in a worker thread (#264), as an internal detail of the Guide's read. A signal that
 * aborts ends the worker, so the host never receives or decodes an answer nobody wants. A failed read (crash, missing
 * worker, a throw) is made once more on a new worker; a second failure is reported and the read is lost.
 */
export class LargeGuideWorker {
  readonly #make: () => WorkerLike;
  readonly #failed: ReadFailure;
  #worker: WorkerLike | undefined;
  #nextId = 1;
  #tail: Promise<unknown> = Promise.resolve();
  /** Reads started or queued and not yet finished. */
  #waiting = 0;
  #job: { id: number; settle(r: Outcome): void } | undefined;
  /** How many workers were started (the first, and one more after each crash or abort). */
  workers = 0;

  constructor(make: () => WorkerLike, failed: ReadFailure = () => {}) {
    this.#make = make;
    this.#failed = failed;
  }

  /** Reads one after another: a second document's read waits for the first, and is skipped if it was aborted meanwhile. */
  analyse(
    key: string,
    text: string,
    project: Project,
    signal: AbortSignal,
  ): Promise<LargeGuideAnalysis | undefined> {
    // An idle worker starts at once; a busy one takes the next in line.
    const run =
      this.#waiting === 0
        ? this.#read(key, text, project, signal)
        : this.#tail.then(() => this.#read(key, text, project, signal));
    this.#waiting++;
    this.#tail = run.finally(() => this.#waiting--);
    return run;
  }

  dispose(): void {
    void this.#worker?.terminate();
    this.#worker = undefined;
  }

  async #read(
    key: string,
    text: string,
    project: Project,
    signal: AbortSignal,
  ): Promise<LargeGuideAnalysis | undefined> {
    let message = "";
    for (let attempt = 0; attempt < 2; attempt++) {
      if (signal.aborted) return undefined;
      const outcome = await this.#once(text, project, signal);
      if (outcome.state === "done") return outcome.analysis;
      if (outcome.state === "aborted") return undefined;
      message = outcome.error;
    }
    this.#failed(key, message);
    return undefined;
  }

  #once(text: string, project: Project, signal: AbortSignal): Promise<Outcome> {
    return new Promise((resolve) => {
      const id = this.#nextId++;
      const w = this.#ensure();
      const settle = (r: Outcome) => {
        signal.removeEventListener("abort", onAbort);
        this.#job = undefined;
        // A worker that failed or was aborted may be mid-parse or broken: the next read starts a new one.
        if (r.state !== "done") this.#drop(w);
        resolve(r);
      };
      const onAbort = () => settle({ state: "aborted" });
      this.#job = { id, settle };
      signal.addEventListener("abort", onAbort, { once: true });
      w.postMessage({ id, text, project });
    });
  }

  #drop(w: WorkerLike): void {
    if (this.#worker === w) this.#worker = undefined;
    void w.terminate();
  }

  #ensure(): WorkerLike {
    if (this.#worker) return this.#worker;
    const w = this.#make();
    this.workers++;
    const fail = (error: string) => {
      if (this.#worker === w) this.#job?.settle({ state: "failed", error });
    };
    w.on("message", (m: LargeReply) => {
      if (this.#worker !== w || this.#job?.id !== m.id) return;
      this.#job.settle(
        m.ok ? { state: "done", analysis: m.analysis } : { state: "failed", error: m.error },
      );
    });
    w.on("error", (e: Error) => fail(e.message));
    // A worker that ends without an error leaves its job unanswered: that is a failure like a crash.
    w.on("exit", (code: number) => fail(`the worker exited (code ${code})`));
    this.#worker = w;
    return w;
  }
}
