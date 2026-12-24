import { describe, expect, it, vi } from "vitest";
import {
  type GrammarChange,
  GrammarChangeSet,
  GrammarChangeTracker,
  type ReloadAttempt,
  reloadChanged,
  reloadProblems,
} from "./grammar-change.ts";

function setup(over: { stale?: boolean; settled?: boolean } = {}) {
  const calls = { settled: [] as number[], changes: [] as GrammarChange[] };
  const s = { stale: over.stale ?? false, settled: over.settled ?? true, now: 1000 };
  const t = new GrammarChangeTracker({
    isStale: async () => s.stale,
    settled: async (ms) => {
      calls.settled.push(ms);
      return s.settled;
    },
    now: () => s.now,
    settleMs: 750,
    onChange: (c) => calls.changes.push(c),
  });
  return { t, s, calls };
}

describe("GrammarChangeTracker (#327)", () => {
  it("says nothing while the files are as Vern read them", async () => {
    const { t, calls } = setup();
    await t.check();
    expect(t.state).toEqual({ kind: "current" });
    expect(calls.changes).toEqual([]);
  });

  it("notes a change once, with the time it was first seen", async () => {
    const { t, s, calls } = setup({ stale: true });
    await t.check();
    s.now = 5000;
    await t.check();
    expect(t.state).toEqual({ kind: "changed", since: 1000 });
    expect(calls.changes).toEqual([{ kind: "changed", since: 1000 }]);
  });

  it("a file that is briefly missing is not a change", async () => {
    const t = new GrammarChangeTracker({
      isStale: async () => {
        throw new Error("ENOENT");
      },
      settled: async () => true,
      now: () => 1,
      settleMs: 1,
      onChange: () => {},
    });
    await t.check();
    expect(t.state.kind).toBe("current");
  });

  it("never loads while FieldWorks is still writing, and says so", async () => {
    const { t, calls } = setup({ stale: true, settled: false });
    await t.check();
    const reload = vi.fn(async () => true);
    expect(await t.reload(reload)).toBe("writing");
    expect(reload).not.toHaveBeenCalled();
    expect(calls.settled).toEqual([750]);
    expect(t.state).toEqual({ kind: "writing", since: 1000 });
  });

  it("reloads once the files have settled and then is current again", async () => {
    const { t, s } = setup({ stale: true, settled: false });
    await t.check();
    await t.reload(async () => true);
    s.settled = true;
    const reload = vi.fn(async () => true);
    expect(await t.reload(reload)).toBe("reloaded");
    expect(reload).toHaveBeenCalledOnce();
    expect(t.state).toEqual({ kind: "current" });
  });

  it("a failed reload leaves the change showing", async () => {
    const { t } = setup({ stale: true });
    await t.check();
    expect(await t.reload(async () => false)).toBe("failed");
    expect(t.state.kind).toBe("changed");
  });

  it("opening another project forgets the change", async () => {
    const { t, calls } = setup({ stale: true });
    await t.check();
    t.reset();
    expect(t.state).toEqual({ kind: "current" });
    expect(calls.changes.at(-1)).toEqual({ kind: "current" });
  });

  it("two clicks while a reload runs start one reload (#327)", async () => {
    const { t } = setup({ stale: true });
    await t.check();
    let release: (ok: boolean) => void = () => {};
    const reload = vi.fn(() => new Promise<boolean>((r) => (release = r)));
    const first = t.reload(reload);
    const second = t.reload(reload);
    await new Promise((r) => setTimeout(r, 0));
    release(true);
    expect(await Promise.all([first, second])).toEqual(["reloaded", "reloaded"]);
    expect(reload).toHaveBeenCalledOnce();
  });
});

function projects() {
  const disk = new Map<string, { stale: boolean; settled: boolean }>();
  const settledAsked: string[] = [];
  let notified = 0;
  const set = new GrammarChangeSet({ now: () => 1000, settleMs: 750, onChange: () => notified++ });
  const track = (...sources: string[]) => {
    for (const s of sources) disk.set(s, disk.get(s) ?? { stale: false, settled: true });
    set.sync(
      sources.map((source) => ({
        source,
        isStale: async () => disk.get(source)?.stale ?? false,
        settled: async () => {
          settledAsked.push(source);
          return disk.get(source)?.settled ?? true;
        },
      })),
    );
  };
  return { set, disk, track, settledAsked, notified: () => notified };
}

describe("GrammarChangeSet: every open grammar project is watched (#336)", () => {
  it("notes which project changed, and only that one", async () => {
    const w = projects();
    w.track("/p/swh/swh.fwdata", "/p/ind/ind.fwdata");
    await w.set.check();
    expect(w.set.changes).toEqual([]);
    const ind = w.disk.get("/p/ind/ind.fwdata");
    if (ind) ind.stale = true;
    await w.set.check();
    expect(w.set.changes).toEqual([
      { source: "/p/ind/ind.fwdata", change: { kind: "changed", since: 1000 } },
    ]);
    expect(w.notified()).toBe(1);
  });

  it("forgets a project that left the setting and keeps what it noted of the others", async () => {
    const w = projects();
    w.track("a", "b");
    for (const d of w.disk.values()) d.stale = true;
    await w.set.check();
    w.track("b", "c");
    expect(w.set.changes.map((c) => c.source)).toEqual(["b"]);
  });

  it("a project the set does not know reloads as nothing open", async () => {
    const w = projects();
    expect(await w.set.reload("zzz", async () => true)).toBe("nothing-open");
  });
});

describe("reloadChanged: one click reloads every changed project, each on its own (#336)", () => {
  function candidate(
    source: string,
    state: GrammarChange,
    reload: () => Promise<ReloadAttempt>,
  ): { source: string; state: GrammarChange; reload: () => Promise<ReloadAttempt> } {
    return { source, state, reload };
  }
  const changed: GrammarChange = { kind: "changed", since: 1 };

  it("reloads the changed ones and leaves a current project alone", async () => {
    const done: string[] = [];
    const run = (s: string) => async (): Promise<ReloadAttempt> => {
      done.push(s);
      return "reloaded";
    };
    const reports = await reloadChanged([
      candidate("open", changed, run("open")),
      candidate("swh", { kind: "current" }, run("swh")),
      candidate("ind", changed, run("ind")),
    ]);
    expect(done).toEqual(["open", "ind"]);
    expect(reports).toEqual([
      { source: "open", attempt: "reloaded" },
      { source: "ind", attempt: "reloaded" },
    ]);
  });

  it("with nothing noted, the command still reloads every project (the owner's rule: rebuild everything)", async () => {
    const done: string[] = [];
    const run = (s: string) => async (): Promise<ReloadAttempt> => {
      done.push(s);
      return "reloaded";
    };
    await reloadChanged([
      candidate("a", { kind: "current" }, run("a")),
      candidate("b", { kind: "current" }, run("b")),
    ]);
    expect(done).toEqual(["a", "b"]);
  });

  it("a project that fails or throws does not skip the others, and is named", async () => {
    const reports = await reloadChanged([
      candidate("open", changed, async () => "failed"),
      candidate("swh", changed, async () => {
        throw new Error("disk");
      }),
      candidate("ind", changed, async () => "reloaded"),
    ]);
    expect(reports.map((r) => r.attempt)).toEqual(["failed", "failed", "reloaded"]);
    const said = reloadProblems(reports);
    expect(said).toContain("open");
    expect(said).toContain("swh");
    expect(said).not.toContain("ind");
  });

  it("names each project not reloaded as the rest of the window does (#677)", () => {
    const said = reloadProblems(
      [{ source: "/fw/tam-old/tam.fwdata", attempt: "failed" }],
      () => "tam (tam-old)",
    );
    expect(said).toBe("Vern: not reloaded: tam (tam-old) (it could not be reloaded).");
  });

  it("each project waits for its own files to settle", async () => {
    const w = projects();
    w.track("a", "b");
    for (const d of w.disk.values()) d.stale = true;
    const b = w.disk.get("b");
    if (b) b.settled = false;
    await w.set.check();
    const loaded: string[] = [];
    const step = (source: string) =>
      candidate(source, changed, () =>
        w.set.reload(source, async () => {
          loaded.push(source);
          return true;
        }),
      );
    const reports = await reloadChanged([step("a"), step("b")]);
    expect(reports).toEqual([
      { source: "a", attempt: "reloaded" },
      { source: "b", attempt: "writing" },
    ]);
    expect(loaded).toEqual(["a"]);
    expect(w.settledAsked).toEqual(["a", "b"]);
    expect(w.set.changes).toEqual([{ source: "b", change: { kind: "writing", since: 1000 } }]);
    expect(reloadProblems(reports)).toContain("b");
  });

  it("says nothing when every project reloaded", () => {
    expect(reloadProblems([{ source: "a", attempt: "reloaded" }])).toBeUndefined();
  });
});
