import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createRouter,
  EnginePool,
  type EngineState,
  type PanGlossEngine,
  type PoolClock,
  type Result,
  ServeEngine,
} from "../src/index.ts";

const fake = fileURLToPath(new URL("../src/fake-pangloss.ts", import.meta.url));
const fixture = (name: string) =>
  fileURLToPath(new URL(`./fixtures/${name}.transcript.jsonl`, import.meta.url));

// The fixture path stands in for the project path (FakePangloss reads its transcript from --project).
const A = fixture("indonesian");
const B = fixture("states");
const C = fixture("crash");

class FakeClock implements PoolClock {
  t = 0;
  #timers = new Map<number, { at: number; fn: () => void }>();
  #next = 1;
  now() {
    return this.t;
  }
  setTimeout(fn: () => void, ms: number) {
    const id = this.#next++;
    this.#timers.set(id, { at: this.t + ms, fn });
    return id;
  }
  clearTimeout(h: unknown) {
    this.#timers.delete(h as number);
  }
  advance(ms: number) {
    this.t += ms;
    for (const [id, tm] of [...this.#timers]) {
      if (tm.at <= this.t) {
        this.#timers.delete(id);
        tm.fn();
      }
    }
  }
  get pending() {
    return this.#timers.size;
  }
}

const pools: EnginePool[] = [];
function setup(
  opts: { maxLoaded?: number; failDispose?: boolean; onLog?: (l: string) => void } = {},
) {
  const clock = new FakeClock();
  const created: string[] = [];
  const disposed: string[] = [];
  const pool = new EnginePool({
    clock,
    ...(opts.maxLoaded ? { maxLoaded: opts.maxLoaded } : {}),
    ...(opts.onLog ? { onLog: opts.onLog } : {}),
    create: (project) => {
      created.push(project);
      const e = new ServeEngine({
        command: process.execPath,
        prefixArgs: [fake],
        readyTimeoutMs: 10_000,
        requestTimeoutMs: 5_000,
      });
      const dispose = e.dispose.bind(e);
      e.dispose = async () => {
        disposed.push(project);
        await dispose();
        if (opts.failDispose) throw new Error("dispose boom");
      };
      return e;
    },
  });
  pools.push(pool);
  return { pool, clock, created, disposed };
}
afterEach(() => Promise.all(pools.splice(0).map((p) => p.dispose())));

const light = { detail: "light" } as const;

describe("EnginePool", () => {
  it("a released project keeps no memo: the next handle asks the serve again (#327 reload)", async () => {
    const { pool, created } = setup();
    const before = pool.engine(A);
    expect(await before.analyze("membaca", light)).toMatchObject({ ok: true });
    expect(await before.analyze("membaca", light)).toMatchObject({ ok: true });
    expect(created).toEqual([A]);
    await pool.release(A);
    const after = pool.engine(A);
    expect(after).not.toBe(before);
    expect(await after.analyze("membaca", light)).toMatchObject({ ok: true });
    expect(created).toEqual([A, A]);
  });

  it("starts nothing until the first request, then reports the grammarId from ready", async () => {
    const { pool, created } = setup();
    const e = pool.engine(B);
    expect(created).toEqual([]);
    expect(pool.loaded()).toEqual([]);
    expect(e.state.kind).toBe("idle");
    expect(await e.analyze("membacanya", light)).toMatchObject({ ok: true });
    expect(created).toEqual([B]);
    expect(pool.grammarId(B)).toMatch(/^pg1:/);
    expect(pool.loaded()).toEqual([{ project: B, grammarId: pool.grammarId(B) }]);
    expect(e.state.kind).toBe("ready");
  });

  it("reuses the one engine for repeated and concurrent requests", async () => {
    const { pool, created } = setup();
    const e = pool.engine(A);
    const rs = await Promise.all(["membaca", "waefrathi"].map((w) => e.analyze(w, light)));
    expect(rs.every((r) => r.ok)).toBe(true);
    expect(created).toEqual([A]);
  });

  it("keeps at most 2 loaded and stops the least recently used", async () => {
    const { pool, created, disposed } = setup();
    expect(await pool.engine(A).analyze("membaca", light)).toMatchObject({ ok: true });
    expect(await pool.engine(B).analyze("membacanya", light)).toMatchObject({ ok: true });
    // Touch A so B is the least recently used.
    expect(await pool.engine(A).analyze("waefrathi", light)).toMatchObject({ ok: true });
    expect(await pool.engine(C).analyze("ok1", light)).toMatchObject({ ok: true });
    expect(disposed).toEqual([B]);
    expect(pool.loaded().map((l) => l.project)).toEqual([A, C]);
    // B comes back lazily and pushes out the new least recently used, A.
    expect(await pool.engine(B).analyze("membacanya", light)).toMatchObject({ ok: true });
    expect(created).toEqual([A, B, C, B]);
    expect(disposed).toEqual([B, A]);
  });

  it("takes the limit from the constructor", async () => {
    const { pool, disposed } = setup({ maxLoaded: 1 });
    await pool.engine(A).analyze("membaca", light);
    await pool.engine(B).analyze("membacanya", light);
    expect(disposed).toEqual([A]);
    expect(pool.loaded().map((l) => l.project)).toEqual([B]);
  });

  it("stops an engine after 10 minutes idle and starts it again on the next request", async () => {
    const { pool, clock, created, disposed } = setup();
    const e = pool.engine(A);
    await e.analyze("membaca", light);
    clock.advance(9 * 60_000);
    expect(disposed).toEqual([]);
    // A request restarts the idle countdown.
    await e.analyze("waefrathi", light);
    clock.advance(9 * 60_000);
    expect(disposed).toEqual([]);
    clock.advance(60_000);
    expect(disposed).toEqual([A]);
    expect(pool.loaded()).toEqual([]);
    await vi.waitFor(() => expect(e.state.kind).toBe("idle"));
    expect(await e.analyze("membaca", light)).toMatchObject({ ok: true });
    expect(created).toEqual([A, A]);
  });

  it("does not stop an engine for idleness while a request is running", async () => {
    const { pool, clock, disposed } = setup();
    const gate = deferred<void>();
    const started = deferred<void>();
    const run = pool.use(A, async (e) => {
      started.resolve();
      await gate.promise;
      return e.analyze("membaca", light);
    });
    await started.promise;
    clock.advance(11 * 60_000);
    expect(disposed).toEqual([]);
    gate.resolve();
    expect(await run).toMatchObject({ ok: true });
    expect(clock.pending).toBe(1);
  });

  it("makes a request that arrives while the engine is stopping wait, then start a fresh one", async () => {
    const { pool, clock, created } = setup();
    const e = pool.engine(A);
    await e.analyze("membaca", light);
    clock.advance(10 * 60_000);
    // The idle stop has begun and is not finished; this request must not fail.
    const again = e.analyze("membaca", light);
    expect(await again).toMatchObject({ ok: true });
    expect(created).toEqual([A, A]);
  });

  it("makes concurrent requests for a starting engine share the start", async () => {
    const { pool, created } = setup();
    const rs = await Promise.all([
      pool.engine(B).analyze("membacanya", light),
      pool.engine(B).analyze("membacanya", light),
    ]);
    // The transcript has the word once, so the second may be unmatched; the point is one start.
    expect(rs[0]).toMatchObject({ ok: true });
    expect(created).toEqual([B]);
  });

  it("restarts a crashed engine on the next request", async () => {
    const { pool, created } = setup();
    const e = pool.engine(C);
    expect(await e.analyze("ok1", light)).toMatchObject({ ok: true });
    expect(await e.analyze("boom", light)).toMatchObject({ ok: false, error: { code: "exited" } });
    expect(e.state.kind).toBe("error");
    expect(await e.analyze("ok1", light)).toMatchObject({ ok: true });
    expect(e.state.kind).toBe("ready");
    expect(created).toEqual([C]);
  });

  it("forgets a failed start so the next request tries again", async () => {
    const { pool, created } = setup();
    const missing = fixture("fatal");
    const e = pool.engine(missing);
    expect(await e.analyze("x", light)).toMatchObject({ ok: false });
    expect(pool.loaded()).toEqual([]);
    expect(await e.analyze("x", light)).toMatchObject({ ok: false });
    expect(created).toEqual([missing, missing]);
  });

  it("disposes everything and then refuses requests", async () => {
    const { pool, clock, disposed } = setup();
    await pool.engine(A).analyze("membaca", light);
    await pool.engine(B).analyze("membacanya", light);
    await pool.dispose();
    expect(disposed.sort()).toEqual([A, B].sort());
    expect(pool.loaded()).toEqual([]);
    expect(clock.pending).toBe(0);
    expect(await pool.engine(A).analyze("membaca", light)).toMatchObject({
      ok: false,
      error: { code: "disposed" },
    });
  });

  it("logs a dispose that fails and still drops the engine", async () => {
    const lines: string[] = [];
    const { pool } = setup({ failDispose: true, onLog: (l) => lines.push(l) });
    await pool.engine(A).analyze("membaca", light);
    await pool.release(A);
    expect(pool.loaded()).toEqual([]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("dispose boom");
  });

  it("hands out one handle per project", () => {
    const { pool } = setup();
    expect(pool.engine(A)).toBe(pool.engine(A));
    expect(pool.engine(A)).not.toBe(pool.engine(B));
  });

  it("clears a project's memo when its serve stops, by release or by eviction", async () => {
    const { pool } = setup({ maxLoaded: 1 });
    const a = pool.engine(A);
    await a.loadProject(A); // an idle engine passes through uncached, so start it first
    await a.analyze("waefrathi", light);
    expect(a.peek("waefrathi", "light")).toBeDefined();
    await pool.release(A);
    // Restart on the same grammar: nothing was asked of the old handle while idle, so only an eager clear empties it.
    await pool.engine(A).loadProject(A);
    expect(a.peek("waefrathi", "light")).toBeUndefined();
    const b = pool.engine(A);
    await b.analyze("waefrathi", light);
    expect(b.peek("waefrathi", "light")).toBeDefined();
    await pool.engine(B).analyze("membacanya", light); // maxLoaded 1: evicts A
    await pool.engine(A).loadProject(A); // evicts B, restarts A
    expect(b.peek("waefrathi", "light")).toBeUndefined();
  });

  it("drops the handle of a released project", async () => {
    const { pool } = setup();
    const before = pool.engine(A);
    await pool.release(A);
    expect(pool.engine(A)).not.toBe(before);
  });

  it("refuses to load a different project through a project's engine", async () => {
    const { pool } = setup();
    expect(await pool.engine(A).loadProject(B)).toMatchObject({
      ok: false,
      error: { code: "bad_request" },
    });
  });
});

describe("createRouter", () => {
  it("returns the pool's engine for the project", () => {
    const { pool } = setup();
    const route = createRouter(pool);
    const a: PanGlossEngine = route({ project: A });
    expect(route({ project: B })).not.toBe(a);
  });
});

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

/** An engine whose load the test finishes by hand, so starts can overlap deterministically. */
class StubEngine implements PanGlossEngine {
  state: EngineState = { kind: "idle" };
  readonly load = deferred<Result<void>>();
  disposed = false;
  loadProject() {
    return this.load.promise;
  }
  onStateChange() {
    return () => {};
  }
  analyze(): never {
    throw new Error("not used");
  }
  readings(): never {
    throw new Error("not used");
  }
  screen(): never {
    throw new Error("not used");
  }
  segment(): never {
    throw new Error("not used");
  }
  check(): never {
    throw new Error("not used");
  }
  suggest(): never {
    throw new Error("not used");
  }
  stems(): never {
    throw new Error("not used");
  }
  inventory(): never {
    throw new Error("not used");
  }
  stemPreview(): never {
    throw new Error("not used");
  }
  lexicon(): never {
    throw new Error("not used");
  }
  async dispose() {
    this.disposed = true;
  }
}

function stubPool(maxLoaded: number) {
  const engines = new Map<string, StubEngine[]>();
  const pool = new EnginePool({
    clock: new FakeClock(),
    maxLoaded,
    create: (project) => {
      const e = new StubEngine();
      engines.set(project, [...(engines.get(project) ?? []), e]);
      return e;
    },
  });
  pools.push(pool);
  const ok = async () => ({ ok: true as const, value: 1 });
  return { pool, engines, ok };
}

const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

describe("EnginePool claims", () => {
  it("does not evict an engine a request is running on; it goes over the limit instead", async () => {
    const { pool, engines } = stubPool(1);
    const a = engines.get("A");
    expect(a).toBeUndefined();
    const gate = deferred<void>();
    const running = pool.use("A", async () => {
      await gate.promise;
      return { ok: true as const, value: 1 };
    });
    await flush();
    engines.get("A")?.[0]?.load.resolve({ ok: true, value: undefined });
    await flush();
    const other = pool.use("B", async () => ({ ok: true as const, value: 2 }));
    await flush();
    engines.get("B")?.[0]?.load.resolve({ ok: true, value: undefined });
    expect(await other).toEqual({ ok: true, value: 2 });
    expect(engines.get("A")?.[0]?.disposed).toBe(false);
    expect(pool.loaded().map((l) => l.project)).toEqual(["A", "B"]);
    gate.resolve();
    expect(await running).toEqual({ ok: true, value: 1 });
  });

  it("starts 3 cold projects at once with max 2 and nobody gets an error", async () => {
    const { pool, engines, ok } = stubPool(2);
    const runs = ["A", "B", "C"].map((p) => pool.use(p, ok));
    await flush();
    // All three are starting, so none may be evicted for another.
    for (const p of ["A", "B", "C"]) expect(engines.get(p)?.[0]?.disposed).toBe(false);
    for (const p of ["A", "B", "C"])
      engines.get(p)?.[0]?.load.resolve({ ok: true, value: undefined });
    expect(await Promise.all(runs)).toEqual([
      { ok: true, value: 1 },
      { ok: true, value: 1 },
      { ok: true, value: 1 },
    ]);
  });

  it("rejects every waiter on a failing start and leaves nothing hanging", async () => {
    const { pool, engines, ok } = stubPool(2);
    const a = pool.use("A", ok);
    const b = pool.use("A", ok);
    await flush();
    const error = { code: "fatal", message: "bad grammar" };
    engines.get("A")?.[0]?.load.resolve({ ok: false, error });
    expect(await Promise.all([a, b])).toEqual([
      { ok: false, error },
      { ok: false, error },
    ]);
    expect(pool.loaded()).toEqual([]);
  });

  it("survives an engine whose dispose rejects", async () => {
    const { pool, engines, ok } = stubPool(1);
    const first = pool.use("A", ok);
    await flush();
    const a = engines.get("A")?.[0];
    if (!a) throw new Error("no engine");
    a.dispose = () => Promise.reject(new Error("boom"));
    a.load.resolve({ ok: true, value: undefined });
    await first;
    const second = pool.use("B", ok);
    await flush();
    engines.get("B")?.[0]?.load.resolve({ ok: true, value: undefined });
    expect(await second).toEqual({ ok: true, value: 1 });
  });
});
