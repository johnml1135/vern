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
  /** When this document first waited for a read (kept when a newer version replaces the job). */
  since: number;
  /** Started although typing continued, because it had waited the maximum: typing does not cancel it. */
  forced?: boolean;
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

  /** How many workers were started (the first, and one more after each crash or cancel). */
  workers = 0;
  /** How many running reads were cancelled (the worker ended) because the document changed or a newer version was asked for. */
  cancelled = 0;
  /** How many reads started on the maximum wait while typing continued. */
  forced = 0;
  /** How many finished reads the host received although a newer version had replaced them (decoded, then thrown away). */
  staleDecoded = 0;

  readonly #settleMs: number;
  readonly #maxWaitMs: number;
  /** When each document last changed. A read starts only after `settleMs` without a change (#433). */
  readonly #touched = new Map<string, number>();
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    make: () => WorkerLike,
    failed: ReadFailure = () => {},
    settleMs = 0,
    maxWaitMs = Number.POSITIVE_INFINITY,
  ) {
    this.#make = make;
    this.#failed = failed;
    this.#settleMs = settleMs;
    this.#maxWaitMs = maxWaitMs;
  }

  /**
   * The document changed. A read of an older version that is running is cancelled (its worker ends, so the host never
   * receives or decodes it), and a waiting read starts only after the quiet time.
   */
  touch(key: string): void {
    this.#touched.set(key, Date.now());
    // A read started on the maximum wait is kept: typing that never pauses would otherwise never get a read.
    if (this.#running?.job.key === key && !this.#running.job.forced) this.#cancelRunning();
  }

  #cancelRunning(): void {
    const run = this.#running;
    if (!run) return;
    this.#running = undefined;
    this.cancelled++;
    const old = this.#worker;
    this.#worker = undefined;
    void old?.terminate();
    run.job.resolve(undefined);
  }

  analyse(
    key: string,
    version: number,
    text: string,
    project: Project,
  ): Promise<LargeGuideAnalysis | undefined> {
    // A request for a version older than one already asked for is answered at once: it must not replace or cancel the newer.
    const asked = this.#newest.get(key);
    if (asked !== undefined && version < asked) return Promise.resolve(undefined);
    this.#newest.set(key, version);
    return new Promise((resolve) => {
      const run = this.#running;
      // A running read of an older version of this document is cancelled: its answer would be thrown away.
      if (run?.job.key === key && run.job.version !== version && !run.job.forced)
        this.#cancelRunning();
      const old = this.#waiting.get(key);
      old?.resolve(undefined);
      this.#waiting.set(key, {
        key,
        version,
        text,
        project,
        retries: 0,
        since: old?.since ?? Date.now(),
        resolve,
      });
      this.#pump();
    });
  }

  forget(key: string): void {
    this.#newest.delete(key);
    this.#touched.delete(key);
    this.#waiting.get(key)?.resolve(undefined);
    this.#waiting.delete(key);
  }

  dispose(): void {
    for (const j of this.#waiting.values()) j.resolve(undefined);
    this.#waiting.clear();
    this.#running?.job.resolve(undefined);
    this.#running = undefined;
    clearTimeout(this.#timer);
    this.#timer = undefined;
    void this.#worker?.terminate();
    this.#worker = undefined;
  }

  #pump(): void {
    if (this.#running) return;
    clearTimeout(this.#timer);
    this.#timer = undefined;
    const now = Date.now();
    let wait = Number.POSITIVE_INFINITY;
    let ready: [string, Job] | undefined;
    for (const entry of this.#waiting) {
      const quietAt = (this.#touched.get(entry[0]) ?? Number.NEGATIVE_INFINITY) + this.#settleMs;
      const dueAt = entry[1].since + this.#maxWaitMs;
      if (quietAt <= now || dueAt <= now) {
        ready = entry;
        entry[1].forced = quietAt > now;
        break;
      }
      wait = Math.min(wait, quietAt - now, dueAt - now);
    }
    if (!ready) {
      if (wait !== Number.POSITIVE_INFINITY) this.#timer = setTimeout(() => this.#pump(), wait);
      return;
    }
    const [key, job] = ready;
    this.#waiting.delete(key);
    if (job.forced) this.forced++;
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
    // A forced read is answered although typing has gone on: its callers compare the version they asked for.
    if (!current && !run.job.forced) this.staleDecoded++;
    run.job.resolve(current || run.job.forced ? analysis : undefined);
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
