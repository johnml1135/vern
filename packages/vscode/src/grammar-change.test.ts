import { describe, expect, it, vi } from "vitest";
import { type GrammarChange, GrammarChangeTracker } from "./grammar-change.ts";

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
