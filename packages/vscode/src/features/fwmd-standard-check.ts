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

interface Slot {
  worker: CheckWorkerLike | undefined;
  job: { id: number; settle(r: StandardResult | undefined): void } | undefined;
}

/** One worker and one run in flight per key (per document): a check for one Guide never ends another's. */
export class StandardChecker {
  readonly #make: () => CheckWorkerLike;
  readonly #slots = new Map<string, Slot>();
  #next = 1;
  /** Workers started (the first for a key, and one more after each stopped run or crash). */
  workers = 0;
  /** Runs lost to a worker error: the host logs them. */
  failures: string[] = [];

  constructor(make: () => CheckWorkerLike) {
    this.#make = make;
  }

  /** The findings for `text` of the document `key`; undefined when a newer call for that key, the signal or a worker error ended this run. */
  check(text: string, signal?: AbortSignal, key = ""): Promise<StandardResult | undefined> {
    let slot = this.#slots.get(key);
    if (!slot) {
      slot = { worker: undefined, job: undefined };
      this.#slots.set(key, slot);
    }
    const s = slot;
    this.#stop(s);
    if (signal?.aborted) return Promise.resolve(undefined);
    const id = this.#next++;
    return new Promise((resolve) => {
      const settle = (r: StandardResult | undefined) => {
        if (s.job?.id === id) s.job = undefined;
        signal?.removeEventListener("abort", onAbort);
        resolve(r);
      };
      const onAbort = () => {
        if (s.job?.id === id) this.#stop(s);
      };
      signal?.addEventListener("abort", onAbort);
      s.job = { id, settle };
      const w = this.#start(s);
      w.postMessage({ id, text });
    });
  }

  #start(s: Slot): CheckWorkerLike {
    if (s.worker) return s.worker;
    const w = this.#make();
    this.workers++;
    w.on("message", (m) => {
      const job = s.job;
      if (!job || job.id !== m.id) return;
      if (m.ok) job.settle({ findings: m.findings, total: m.total });
      else {
        this.failures.push(m.error);
        job.settle(undefined);
      }
    });
    // A worker this checker has already stopped says nothing about the run that replaced it.
    w.on("error", (e) => {
      if (s.worker !== w) return;
      this.failures.push(e.message);
      s.worker = undefined;
      s.job?.settle(undefined);
    });
    w.on("exit", () => {
      if (s.worker !== w) return;
      s.worker = undefined;
      s.job?.settle(undefined);
    });
    s.worker = w;
    return w;
  }

  /** Ends the run in flight: its worker is stopped, its caller gets undefined. An idle worker is kept. */
  #stop(s: Slot): void {
    const job = s.job;
    if (!job) return;
    s.job = undefined;
    const w = s.worker;
    s.worker = undefined;
    w?.terminate();
    job.settle(undefined);
  }

  /** The document is closed: its run ends and its worker goes. */
  release(key: string): void {
    const s = this.#slots.get(key);
    if (!s) return;
    this.#stop(s);
    s.worker?.terminate();
    s.worker = undefined;
    this.#slots.delete(key);
  }

  dispose(): void {
    for (const k of [...this.#slots.keys()]) this.release(k);
  }
}
