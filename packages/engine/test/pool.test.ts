import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  createRouter,
  EnginePool,
  type PanGlossEngine,
  type PoolClock,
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
function setup(opts: { maxLoaded?: number } = {}) {
  const clock = new FakeClock();
  const created: string[] = [];
  const disposed: string[] = [];
  const pool = new EnginePool({
    clock,
    ...opts,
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
    await settle();
    expect(disposed).toEqual([A]);
    expect(pool.loaded()).toEqual([]);
    expect(e.state.kind).toBe("idle");
    expect(await e.analyze("membaca", light)).toMatchObject({ ok: true });
    expect(created).toEqual([A, A]);
  });

  it("does not stop an engine for idleness while a request is running", async () => {
    const { pool, clock, disposed } = setup();
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const run = pool.use(A, async (e) => {
      await gate;
      return e.analyze("membaca", light);
    });
    await settle(50);
    clock.advance(11 * 60_000);
    expect(disposed).toEqual([]);
    release();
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
    expect(route({ project: A, language: "swh" })).toBe(a);
    expect(route({ project: B })).not.toBe(a);
  });
});

/** Lets pending promise chains (a stop that awaits a child exit) settle. */
const settle = (ms = 300) => new Promise((r) => setTimeout(r, ms));
