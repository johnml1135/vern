import type { Project } from "@vern/fwmd";
import type { LargeGuideAnalysis, LargeReply, LargeRequest } from "./guide-large.ts";

/** The part of a worker the client uses (a `worker_threads` Worker, or a fake in tests). */
export interface WorkerLike {
  postMessage(m: LargeRequest): void;
  on(event: "message", fn: (m: LargeReply) => void): unknown;
  on(event: "error", fn: (e: Error) => void): unknown;
  terminate(): unknown;
}

interface Job {
  key: string;
  version: number;
  text: string;
  project: Project;
  resolve(a: LargeGuideAnalysis | undefined): void;
}

/**
 * Reads large Guides one at a time in a worker. A request for a document that a newer one has replaced is dropped
 * before it starts (its promise resolves undefined) and, if it is already running, its answer is ignored.
 * At most one job runs and one waits per document, so work never queues up behind typing.
 */
export class LargeGuideReader {
  readonly #make: () => WorkerLike;
  #worker: WorkerLike | undefined;
  #nextId = 1;
  #running: { id: number; job: Job } | undefined;
  readonly #waiting = new Map<string, Job>();
  /** The newest version asked for, by document. */
  readonly #newest = new Map<string, number>();
  /** How many parses were started. */
  started = 0;

  constructor(make: () => WorkerLike) {
    this.#make = make;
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
      this.#waiting.set(key, { key, version, text, project, resolve });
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
    w.on("message", (m: LargeReply) => this.#finish(m.id, m.ok ? m.analysis : undefined));
    w.on("error", () => {
      // A crashed worker answers nothing for the job it had; the next request starts a new one.
      const id = this.#running?.id;
      this.#worker = undefined;
      if (id !== undefined) this.#finish(id, undefined);
    });
    this.#worker = w;
    return w;
  }
}
