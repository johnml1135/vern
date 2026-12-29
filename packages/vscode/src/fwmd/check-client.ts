import type { CheckReply, CheckRequest, Diagnostic } from "./check-protocol.js";

export interface CheckWorkerLike {
  postMessage(m: CheckRequest): void;
  on(event: "message", fn: (m: CheckReply) => void): unknown;
  on(event: "error", fn: (e: Error) => void): unknown;
  on(event: "exit", fn: (code: number) => void): unknown;
  terminate(): unknown;
}

interface Slot {
  worker: CheckWorkerLike | undefined;
  job: { id: number; settle(r: Diagnostic[] | undefined): void } | undefined;
}

/**
 * Manages one off-thread checker worker per document key.
 * A newer request for the same key terminates any in-flight run so stale replies never overwrite newer edits.
 */
export class FwmdCheckClient {
  readonly #make: () => CheckWorkerLike;
  readonly #slots = new Map<string, Slot>();
  #nextId = 1;
  workers = 0;
  failures: string[] = [];

  constructor(make: () => CheckWorkerLike) {
    this.#make = make;
  }

  check(text: string, signal?: AbortSignal, key = ""): Promise<Diagnostic[] | undefined> {
    let slot = this.#slots.get(key);
    if (!slot) {
      slot = { worker: undefined, job: undefined };
      this.#slots.set(key, slot);
    }
    this.#stop(slot);
    if (signal?.aborted) return Promise.resolve(undefined);

    const id = this.#nextId++;
    return new Promise((resolve) => {
      const settle = (result: Diagnostic[] | undefined) => {
        if (slot.job?.id === id) slot.job = undefined;
        signal?.removeEventListener("abort", onAbort);
        resolve(result);
      };
      const onAbort = () => {
        if (slot.job?.id === id) this.#stop(slot);
      };
      signal?.addEventListener("abort", onAbort);
      slot.job = { id, settle };
      try {
        const worker = this.#start(slot);
        worker.postMessage({ id, text });
      } catch (err) {
        this.failures.push(err instanceof Error ? err.message : String(err));
        const w = slot.worker;
        slot.worker = undefined;
        try {
          w?.terminate();
        } catch {
          // ignore cleanup failure
        }
        settle(undefined);
      }
    });
  }

  #start(slot: Slot): CheckWorkerLike {
    if (slot.worker) return slot.worker;
    const w = this.#make();
    this.workers++;
    w.on("message", (m) => {
      const job = slot.job;
      if (!job || job.id !== m.id) return;
      if (m.ok) job.settle(m.diagnostics);
      else {
        this.failures.push(m.error);
        job.settle(undefined);
      }
    });
    w.on("error", (e) => {
      if (slot.worker !== w) return;
      this.failures.push(e.message);
      slot.worker = undefined;
      slot.job?.settle(undefined);
    });
    w.on("exit", (code) => {
      if (slot.worker !== w) return;
      if (code !== 0) {
        this.failures.push(`checker worker exited with code ${code}`);
      }
      slot.worker = undefined;
      slot.job?.settle(undefined);
    });
    slot.worker = w;
    return w;
  }

  #stop(slot: Slot): void {
    const job = slot.job;
    if (!job) return;
    slot.job = undefined;
    const w = slot.worker;
    slot.worker = undefined;
    w?.terminate();
    job.settle(undefined);
  }

  release(key: string): void {
    const slot = this.#slots.get(key);
    if (!slot) return;
    this.#stop(slot);
    slot.worker?.terminate();
    slot.worker = undefined;
    this.#slots.delete(key);
  }

  dispose(): void {
    for (const key of [...this.#slots.keys()]) {
      this.release(key);
    }
  }
}
