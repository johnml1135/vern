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

  it("defers generator cleanup when abort() fires synchronously inside steps.next()", async () => {
    const clock = { now: 0 };
    let closed = false;
    let abortThrew: unknown;
    const scheduler = new SliceScheduler({
      now: () => clock.now,
      yieldTurn: async () => {},
    });

    const ac = new AbortController();
    const gen = (function* () {
      try {
        try {
          ac.abort();
        } catch (err) {
          abortThrew = err;
        }
        yield;
        return "unreachable";
      } finally {
        closed = true;
      }
    })();

    const result = await scheduler.run(gen, { signal: ac.signal });
    expect(abortThrew).toBeUndefined();
    expect(result).toBeUndefined();
    expect(closed).toBe(true);
  });

  it("yields after resolving nextTurn when another task is queued so callers do not share a slice", async () => {
    const clock = { now: 0 };
    const log: string[] = [];
    let yields = 0;
    const scheduler = new SliceScheduler({
      sliceMs: 4.5,
      now: () => clock.now,
      // Mimic setTimeout(0): run the yield on the next tick after already-queued microtasks.
      yieldTurn: () =>
        new Promise<void>((r) =>
          queueMicrotask(() => {
            yields++;
            log.push(`yield:${yields}`);
            r();
          }),
        ),
    });

    const turn = scheduler.nextTurn("background").then((ok) => {
      log.push(`turn:${ok}`);
      return ok;
    });
    const bg = scheduler.run(stepper("bg", 1, log, 1, clock), { priority: "background" });

    expect(await turn).toBe(true);
    expect(await bg).toBe("bg");
    // yield:1 admits `turn`; yield:2 separates `turn`'s continuation from `bg`.
    expect(log).toEqual(["yield:1", "turn:true", "yield:2", "bg:0"]);
  });

  it("resets sliceStart after yieldTurn so arriving interactive work gets a full slice budget", async () => {
    const clock = { now: 0 };
    const log: string[] = [];
    let injected = false;
    let fgPromise: Promise<string | undefined> | undefined;
    const scheduler = new SliceScheduler({
      sliceMs: 4.5,
      now: () => clock.now,
      yieldTurn: async () => {
        log.push(`yield@${clock.now}`);
        if (!injected) {
          injected = true;
          // Simulate a long idle yield (> sliceMs) before interactive work arrives.
          clock.now += 10;
          fgPromise = scheduler.run(stepper("fg", 2, log, 1, clock), { priority: "interactive" });
        }
      },
    });

    const ok = await scheduler.nextTurn("background");
    expect(ok).toBe(true);
    expect(await fgPromise).toBe("fg");
    // Both fg:0 and fg:1 run inside one fresh slice after the 10 ms yield, without yielding after fg:0.
    expect(log).toEqual(["yield@0", "fg:0", "fg:1", "yield@12"]);
  });

  it("promote() upgrades a queued background task to interactive ahead of other background tasks", async () => {
    const clock = { now: 0 };
    const log: string[] = [];
    const scheduler = new SliceScheduler({
      sliceMs: 4.5,
      now: () => clock.now,
      yieldTurn: async () => {},
    });

    const firstBg = scheduler.run(stepper("bg1", 2, log, 1, clock), { priority: "background" });
    const secondBg = scheduler.schedule(stepper("bg2", 2, log, 1, clock), {
      priority: "background",
    });
    secondBg.promote("interactive");

    expect(await Promise.all([firstBg, secondBg.promise])).toEqual(["bg1", "bg2"]);
    expect(log).toEqual(["bg2:0", "bg2:1", "bg1:0", "bg1:1"]);
  });

  it("dispose() cancels queued generator and turn entries cleanly", async () => {
    const clock = { now: 0 };
    const scheduler = new SliceScheduler({
      now: () => clock.now,
      yieldTurn: async () => {},
    });

    const genPromise = scheduler.run(stepper("bg", 2, [], 1, clock), { priority: "background" });
    const turnPromise = scheduler.nextTurn("background");
    scheduler.dispose();

    expect(await genPromise).toBeUndefined();
    expect(await turnPromise).toBe(false);
    expect(scheduler.pending).toBe(0);
  });
});
