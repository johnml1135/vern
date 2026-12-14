import { describe, expect, it } from "vitest";
import { TraceQueue } from "./trace-queue.ts";

// #284: row traces share the serve's FIFO with the next search's confirms, so a new search must cancel them.
describe("TraceQueue", () => {
  it("runs passes one after another", async () => {
    const q = new TraceQueue();
    const order: string[] = [];
    const a = q.run(async () => {
      await new Promise((r) => setTimeout(r, 10));
      order.push("a");
    });
    const b = q.run(async () => void order.push("b"));
    await Promise.all([a, b]);
    expect(order).toEqual(["a", "b"]);
  });

  it("cancel aborts the running pass's signal and skips every queued pass", async () => {
    const q = new TraceQueue();
    let seen: AbortSignal | undefined;
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const ran: string[] = [];
    const first = q.run(async (signal) => {
      seen = signal;
      await gate;
      ran.push("first");
    });
    const second = q.run(async () => void ran.push("second"));
    const third = q.run(async () => void ran.push("third"));
    await new Promise((r) => setTimeout(r, 5));
    // A new search starts: A's traces are cancelled before they can queue ahead of B's confirms.
    q.cancel();
    expect(seen?.aborted).toBe(true);
    release();
    await Promise.all([first, second, third]);
    expect(ran).toEqual(["first"]);
  });

  it("a pass asked after a cancel runs normally with a fresh signal", async () => {
    const q = new TraceQueue();
    q.cancel();
    let aborted: boolean | undefined;
    await q.run(async (signal) => {
      aborted = signal.aborted;
    });
    expect(aborted).toBe(false);
  });
});
