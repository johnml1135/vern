import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LatestOnly } from "./latest-only.ts";

describe("LatestOnly", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("starts only the last of a burst, after the pause", async () => {
    const started: number[] = [];
    const l = new LatestOnly(150);
    for (let i = 0; i < 5; i++) {
      l.run(async () => void started.push(i));
      await vi.advanceTimersByTimeAsync(40);
    }
    expect(started).toEqual([]);
    await vi.advanceTimersByTimeAsync(150);
    expect(started).toEqual([4]);
  });

  it("aborts the read in flight when the next request arrives", async () => {
    const signals: AbortSignal[] = [];
    const l = new LatestOnly(150);
    const slow = async (s: AbortSignal) => {
      signals.push(s);
      await new Promise(() => {});
    };
    l.run(slow);
    await vi.advanceTimersByTimeAsync(150);
    l.run(slow);
    expect(signals[0]?.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(150);
    expect(signals).toHaveLength(2);
    expect(signals[1]?.aborted).toBe(false);
    l.cancel();
    expect(signals[1]?.aborted).toBe(true);
  });

  it("swallows a throw from the work", async () => {
    const l = new LatestOnly(10);
    l.run(async () => {
      throw new Error("boom");
    });
    await vi.advanceTimersByTimeAsync(20);
  });
});
