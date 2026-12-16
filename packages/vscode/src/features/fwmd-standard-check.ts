// The standard's `check()` for the live editor (#319), vscode-free. One worker thread runs it; a newer text ends the
// run in progress (the worker is stopped and a fresh one made), so the answer is always for the text asked about and a
// large Guide never queues runs behind each other.
import type { CheckReply, CheckRequest, StandardFinding } from "./fwmd-standard-findings.ts";

export interface CheckWorkerLike {
  postMessage(m: CheckRequest): void;
  on(event: "message", fn: (m: CheckReply) => void): unknown;
  on(event: "error", fn: (e: Error) => void): unknown;
  on(event: "exit", fn: (code: number) => void): unknown;
  terminate(): unknown;
}

export interface StandardResult {
  /** The findings vern does not report itself, capped. */
  findings: StandardFinding[];
  /** How many `check()` found before the filter and the cap. */
  total: number;
}

export class StandardChecker {
  readonly #make: () => CheckWorkerLike;
  #worker: CheckWorkerLike | undefined;
  #next = 1;
  #job: { id: number; settle(r: StandardResult | undefined): void } | undefined;
  /** Workers started (the first, and one more after each stopped run or crash). */
  workers = 0;
  /** Runs lost to a worker error: the host logs them. */
  failures: string[] = [];

  constructor(make: () => CheckWorkerLike) {
    this.#make = make;
  }

  /** The findings for `text`; undefined when a newer call, the signal or a worker error ended this run. */
  check(text: string, signal?: AbortSignal): Promise<StandardResult | undefined> {
    this.#stop();
    if (signal?.aborted) return Promise.resolve(undefined);
    const id = this.#next++;
    return new Promise((resolve) => {
      const settle = (r: StandardResult | undefined) => {
        if (this.#job?.id === id) this.#job = undefined;
        signal?.removeEventListener("abort", onAbort);
        resolve(r);
      };
      const onAbort = () => {
        if (this.#job?.id === id) this.#stop();
      };
      signal?.addEventListener("abort", onAbort);
      this.#job = { id, settle };
      const w = this.#start();
      w.postMessage({ id, text });
    });
  }

  #start(): CheckWorkerLike {
    if (this.#worker) return this.#worker;
    const w = this.#make();
    this.workers++;
    w.on("message", (m) => {
      const job = this.#job;
      if (!job || job.id !== m.id) return;
      if (m.ok) job.settle({ findings: m.findings, total: m.total });
      else {
        this.failures.push(m.error);
        job.settle(undefined);
      }
    });
    // A worker this checker has already stopped says nothing about the run that replaced it.
    w.on("error", (e) => {
      if (this.#worker !== w) return;
      this.failures.push(e.message);
      this.#worker = undefined;
      this.#job?.settle(undefined);
    });
    w.on("exit", () => {
      if (this.#worker !== w) return;
      this.#worker = undefined;
      this.#job?.settle(undefined);
    });
    this.#worker = w;
    return w;
  }

  /** Ends the run in progress: its worker is stopped, its caller gets undefined. */
  #stop(): void {
    const w = this.#worker;
    this.#worker = undefined;
    const job = this.#job;
    this.#job = undefined;
    w?.terminate();
    job?.settle(undefined);
  }

  dispose(): void {
    this.#stop();
  }
}
