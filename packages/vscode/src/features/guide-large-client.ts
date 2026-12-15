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

interface Job {
  key: string;
  version: number;
  text: string;
  project: Project;
  /** How many times a failed read was started again. */
  retries: number;
  resolve(a: LargeGuideAnalysis | undefined): void;
}

/** What a read that was lost to a crash or an error says: the host logs it and shows it. */
export type ReadFailure = (key: string, message: string) => void;

/**
 * Reads large Guides one at a time in a worker. A request for a document that a newer one has replaced is dropped
 * before it starts (its promise resolves undefined) and, if it is already running, its answer is ignored.
 * At most one job runs and one waits per document, so work never queues up behind typing.
 */
export class LargeGuideReader {
  readonly #make: () => WorkerLike;
  readonly #failed: ReadFailure;
  #worker: WorkerLike | undefined;
  #nextId = 1;
  #running: { id: number; job: Job } | undefined;
  readonly #waiting = new Map<string, Job>();
  /** The newest version asked for, by document. */
  readonly #newest = new Map<string, number>();
  /** How many parses were started. */
  started = 0;

  /** How many workers were started (the first, and one more after each crash). */
  workers = 0;

  constructor(make: () => WorkerLike, failed: ReadFailure = () => {}) {
    this.#make = make;
    this.#failed = failed;
  }

  analyse(
    key: string,
    version: number,
    text: string,
    project: Project,
  ): Promise<LargeGuideAnalysis | undefined> {
    this.#newest.set(key, version);
    return new Promise((resolve) => {
      this.#waiting.get(key)?.resolve(undefined);
      this.#waiting.set(key, { key, version, text, project, retries: 0, resolve });
      this.#pump();
    });
  }

  forget(key: string): void {
    this.#newest.delete(key);
    this.#waiting.get(key)?.resolve(undefined);
    this.#waiting.delete(key);
  }

  dispose(): void {
    for (const j of this.#waiting.values()) j.resolve(undefined);
    this.#waiting.clear();
    this.#running?.job.resolve(undefined);
    this.#running = undefined;
    void this.#worker?.terminate();
    this.#worker = undefined;
  }

  #pump(): void {
    if (this.#running) return;
    const next = this.#waiting.entries().next();
    if (next.done) return;
    const [key, job] = next.value;
    this.#waiting.delete(key);
    const id = this.#nextId++;
    this.#running = { id, job };
    this.started++;
    this.#ensure().postMessage({ id, text: job.text, project: job.project });
  }

  /**
   * A read that failed (the worker crashed, was missing, or threw): the worker is started again and the read made once
   * more; a second failure is reported and the read is lost.
   */
  #fail(id: number, message: string): void {
    const run = this.#running;
    if (!run || run.id !== id) return;
    this.#running = undefined;
    const { job } = run;
    const old = this.#worker;
    this.#worker = undefined;
    void old?.terminate();
    const stale = this.#newest.get(job.key) !== job.version;
    if (stale) {
      job.resolve(undefined);
    } else if (job.retries < 1) {
      job.retries++;
      // A newer request for the document may be waiting: it replaces the retry.
      if (this.#waiting.has(job.key)) job.resolve(undefined);
      else this.#waiting.set(job.key, job);
    } else {
      this.#failed(job.key, message);
      job.resolve(undefined);
    }
    this.#pump();
  }

  #finish(id: number, analysis: LargeGuideAnalysis | undefined): void {
    const run = this.#running;
    if (!run || run.id !== id) return;
    this.#running = undefined;
    const current = this.#newest.get(run.job.key) === run.job.version;
    run.job.resolve(current ? analysis : undefined);
    this.#pump();
  }

  #ensure(): WorkerLike {
    if (this.#worker) return this.#worker;
    const w = this.#make();
    this.workers++;
    w.on("message", (m: LargeReply) => {
      if (m.ok) this.#finish(m.id, m.analysis);
      else this.#fail(m.id, m.error);
    });
    w.on("error", (e: Error) => {
      // A crashed worker answers nothing for the job it had.
      const id = this.#running?.id;
      if (id !== undefined && this.#worker === w) this.#fail(id, e.message);
      else if (this.#worker === w) this.#worker = undefined;
    });
    // A worker that ends without an error leaves its job unanswered: that is a failure like a crash.
    w.on("exit", (code: number) => {
      const id = this.#running?.id;
      if (id !== undefined && this.#worker === w)
        this.#fail(id, `the worker exited (code ${code})`);
      else if (this.#worker === w) this.#worker = undefined;
    });
    this.#worker = w;
    return w;
  }
}
