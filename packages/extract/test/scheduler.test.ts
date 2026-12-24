import { describe, expect, it } from "vitest";
import { DEFAULT_SLICE_MS, drive, SliceScheduler } from "../src/index.ts";

function stepper(
  label: string,
  count: number,
  log: string[],
  stepCostMs: number,
  clock: { now: number },
  onStep?: (i: number) => void,
): Generator<void, string> {
  return (function* () {
    for (let i = 0; i < count; i++) {
      log.push(`${label}:${i}`);
      clock.now += stepCostMs;
      onStep?.(i);
      yield;
    }
    return label;
  })();
}

describe("SliceScheduler", () => {
  it("defaults to ADR 0005's 4.5 ms slice budget and yields when budget is reached", async () => {
    const clock = { now: 0 };
    const yields: number[] = [];
    const log: string[] = [];
    const scheduler = new SliceScheduler({
      now: () => clock.now,
      yieldTurn: async () => {
        yields.push(clock.now);
      },
    });
    expect(scheduler.sliceMs).toBe(DEFAULT_SLICE_MS);

    const result = await scheduler.run(stepper("work", 6, log, 2, clock));
    expect(result).toBe("work");
    expect(log).toEqual(["work:0", "work:1", "work:2", "work:3", "work:4", "work:5"]);
    // 2 ms per step: steps 0..2 take 6 ms (>= 4.5 ms) -> yield; steps 3..5 take 6 ms -> yield before return.
    expect(yields).toEqual([6, 12]);
  });

  it("runs interactive tasks ahead of queued background tasks", async () => {
    const clock = { now: 0 };
    const log: string[] = [];
    const scheduler = new SliceScheduler({
      sliceMs: 4.5,
      now: () => clock.now,
      yieldTurn: async () => {},
    });

    const bg = scheduler.run(stepper("bg", 3, log, 1, clock), { priority: "background" });
    const fg = scheduler.run(stepper("fg", 3, log, 1, clock), { priority: "interactive" });
    const results = await Promise.all([bg, fg]);
    expect(results).toEqual(["bg", "fg"]);
    expect(log).toEqual(["fg:0", "fg:1", "fg:2", "bg:0", "bg:1", "bg:2"]);
  });

  it("preempts a running background task on the very next step when interactive work arrives", async () => {
    const clock = { now: 0 };
    const log: string[] = [];
    const scheduler = new SliceScheduler({
      sliceMs: 100,
      now: () => clock.now,
      yieldTurn: async () => {},
    });

    let fgPromise: Promise<string | undefined> | undefined;
    const bg = scheduler.run(
      stepper("bg", 4, log, 1, clock, (i) => {
        if (i === 1) {
          fgPromise = scheduler.run(stepper("fg", 2, log, 1, clock), { priority: "interactive" });
        }
      }),
      { priority: "background" },
    );

    expect(await bg).toBe("bg");
    expect(await fgPromise).toBe("fg");
    expect(log).toEqual(["bg:0", "bg:1", "fg:0", "fg:1", "bg:2", "bg:3"]);
  });

  it("round-robins multiple background tasks across slices", async () => {
    const clock = { now: 0 };
    const log: string[] = [];
    const scheduler = new SliceScheduler({
      sliceMs: 4,
      now: () => clock.now,
      yieldTurn: async () => {},
    });

    const a = scheduler.run(stepper("a", 4, log, 2, clock), { priority: "background" });
    const b = scheduler.run(stepper("b", 4, log, 2, clock), { priority: "background" });
    expect(await Promise.all([a, b])).toEqual(["a", "b"]);
    expect(log).toEqual(["a:0", "a:1", "b:0", "b:1", "a:2", "a:3", "b:2", "b:3"]);
  });

  it("nextTurn yields to the host and holds background callers behind interactive work", async () => {
    const clock = { now: 0 };
    const log: string[] = [];
    let yields = 0;
    const scheduler = new SliceScheduler({
      sliceMs: 4,
      now: () => clock.now,
      yieldTurn: async () => {
        yields++;
        log.push(`yield:${yields}`);
      },
    });

    let bgDone = false;
    const bgTurn = scheduler.nextTurn("background").then((ok) => {
      bgDone = ok;
      log.push(`bgTurn:${ok}`);
      return ok;
    });
    const fg = scheduler.run(stepper("fg", 2, log, 1, clock), { priority: "interactive" });

    expect(await fg).toBe("fg");
    expect(bgDone).toBe(false);
    expect(await bgTurn).toBe(true);
    expect(log).toEqual(["fg:0", "fg:1", "yield:1", "bgTurn:true"]);
  });

  it("nextTurn re-yields to interactive work arriving during a background yield", async () => {
    const clock = { now: 0 };
    const log: string[] = [];
    let fgInjected = false;
    let fgPromise: Promise<string | undefined> | undefined;
    const scheduler = new SliceScheduler({
      sliceMs: 10,
      now: () => clock.now,
      yieldTurn: async () => {
        if (!fgInjected) {
          fgInjected = true;
          fgPromise = scheduler.run(stepper("fg", 1, log, 1, clock), { priority: "interactive" });
        }
      },
    });

    const ok = await scheduler.nextTurn("background");
    expect(ok).toBe(true);
    log.push("bg-resumed");
    expect(await fgPromise).toBe("fg");
    expect(log).toEqual(["fg:0", "bg-resumed"]);
  });

  it("cancels queued and running tasks on AbortSignal and closes generators", async () => {
    const clock = { now: 0 };
    let closedA = false;
    let closedB = false;
    const scheduler = new SliceScheduler({
      sliceMs: 1,
      now: () => clock.now,
      yieldTurn: async () => {},
    });

    const abortA = new AbortController();
    const abortB = new AbortController();
    const genA = (function* () {
      try {
        for (;;) {
          clock.now += 2;
          yield;
        }
      } finally {
        closedA = true;
      }
    })();
    const genB = (function* () {
      try {
        yield;
        return "b";
      } finally {
        closedB = true;
      }
    })();

    const pA = scheduler.run(genA, { priority: "interactive", signal: abortA.signal });
    const pB = scheduler.run(genB, { priority: "background", signal: abortB.signal });
    try {
      abortB.abort();
      expect(await pB).toBeUndefined();
      // A generator aborted before its first step never entered try/finally, so closedB stays false.
      expect(closedB).toBe(false);
    } finally {
      abortA.abort();
    }
    expect(await pA).toBeUndefined();
    expect(closedA).toBe(true);
  });

  it("isolates thrown errors to the failing task and continues running remaining tasks", async () => {
    const clock = { now: 0 };
    const scheduler = new SliceScheduler({
      now: () => clock.now,
      yieldTurn: async () => {},
    });

    const bad = scheduler.run(
      (function* () {
        yield;
        throw new Error("boom");
      })(),
    );
    const good = scheduler.run(
      (function* () {
        yield;
        return "ok";
      })(),
    );

    await expect(bad).rejects.toThrow("boom");
    expect(await good).toBe("ok");
  });

  it("routes drive() through the supplied SliceScheduler", async () => {
    const clock = { now: 0 };
    const log: string[] = [];
    const scheduler = new SliceScheduler({
      now: () => clock.now,
      yieldTurn: async () => {},
    });

    const bg = drive(stepper("bg", 2, log, 1, clock), { scheduler, priority: "background" });
    const fg = drive(stepper("fg", 2, log, 1, clock), { scheduler, priority: "interactive" });
    expect(await Promise.all([bg, fg])).toEqual(["bg", "fg"]);
    expect(log).toEqual(["fg:0", "fg:1", "bg:0", "bg:1"]);
  });
});
