import { join } from "node:path";
import type { PanGlossEngine } from "@vern/engine";
import { describe, expect, it, vi } from "vitest";
import {
  dispatchReady,
  RefusalDedupe,
  SerialCoalescer,
  WorkspaceInputs,
} from "./workspace-inputs.ts";

function fakeEngine(kind: "ready" | "loading" | "idle"): PanGlossEngine {
  return { state: { kind } } as unknown as PanGlossEngine;
}

describe("dispatchReady", () => {
  it("awaits ready/idle engines concurrently and delivers loading answers to late with last flag", async () => {
    const resolves: ((v: string) => void)[] = [];
    const engines = [
      { id: "r1", engine: fakeEngine("ready") },
      { id: "l1", engine: fakeEngine("loading") },
      { id: "i1", engine: fakeEngine("idle") },
      { id: "l2", engine: fakeEngine("loading") },
    ];
    const late: [string, boolean][] = [];
    const answers = await dispatchReady(
      engines,
      (e) => {
        if (e.engine.state.kind === "loading")
          return new Promise<string>((ok) => void resolves.push((v) => ok(`${e.id}:${v}`)));
        return Promise.resolve(`${e.id}:ok`);
      },
      (answer, last) => late.push([answer, last]),
    );
    expect(answers).toEqual(["r1:ok", "i1:ok"]);
    expect(late).toEqual([]);
    expect(resolves).toHaveLength(2);

    // Resolve second loading engine first to prove `last` tracks remaining count, not array index.
    resolves[1]?.("done");
    await Promise.resolve();
    expect(late).toEqual([["l2:done", false]]);

    resolves[0]?.("done");
    await Promise.resolve();
    expect(late).toEqual([
      ["l2:done", false],
      ["l1:done", true],
    ]);
  });

  it("handles zero loading engines and single loading engine", async () => {
    const late: [string, boolean][] = [];
    const r = await dispatchReady(
      [{ id: "r", engine: fakeEngine("ready") }],
      async (e) => e.id,
      (a, last) => late.push([a, last]),
    );
    expect(r).toEqual(["r"]);
    expect(late).toEqual([]);

    let done: (v: string) => void = () => {};
    const onlyLoading = await dispatchReady(
      [{ id: "l", engine: fakeEngine("loading") }],
      () => new Promise<string>((ok) => (done = ok)),
      (a, last) => late.push([a, last]),
    );
    expect(onlyLoading).toEqual([]);
    done("late");
    await Promise.resolve();
    expect(late).toEqual([["late", true]]);
  });
});

describe("SerialCoalescer", () => {
  it("runs one pass at a time per key and coalesces concurrent callers into one follow-up pass", async () => {
    const coalescer = new SerialCoalescer<number>();
    let release!: () => void;
    const gate = new Promise<void>((ok) => (release = ok));
    let runs = 0;
    let active = 0;
    let maxActive = 0;

    const work = async () => {
      runs++;
      active++;
      maxActive = Math.max(maxActive, active);
      if (runs === 1) await gate;
      active--;
      return runs;
    };

    const p1 = coalescer.run("a", work);
    const p2 = coalescer.run("a", work);
    const p3 = coalescer.run("a", work);
    release();
    const results = await Promise.all([p1, p2, p3]);
    expect(runs).toBe(2);
    expect(maxActive).toBe(1);
    expect(results).toEqual([2, 2, 2]);
  });

  it("runs independent keys concurrently and clears slot after a throw", async () => {
    const coalescer = new SerialCoalescer<string>();
    const order: string[] = [];
    await expect(
      coalescer.run("boom", async () => {
        order.push("boom");
        throw new Error("fail");
      }),
    ).rejects.toThrow("fail");
    expect(
      await coalescer.run("boom", async () => {
        order.push("retry");
        return "ok";
      }),
    ).toBe("ok");
    expect(order).toEqual(["boom", "retry"]);
  });
});

describe("RefusalDedupe", () => {
  it("suppresses told documents until pruned, and suppresses undone documents only while unheld", () => {
    const d = new RefusalDedupe();
    expect(d.isSuppressed("docA", true)).toBe(false);
    d.markTold("docA", "ta");
    expect(d.isSuppressed("docA", true)).toBe(true);
    expect(d.toldCount).toBe(1);

    // Fix removes docA from disk: pruning forgets it so re-introducing warns again.
    d.prune(() => false);
    expect(d.toldCount).toBe(0);
    expect(d.isSuppressed("docA", true)).toBe(false);

    // Undone doc stays suppressed while unheld, speaks again if put back on disk, or when re-armed.
    d.markUndone("docB");
    expect(d.isSuppressed("docB", false)).toBe(true);
    expect(d.isSuppressed("docB", true)).toBe(false);
    d.rearm("docB");
    expect(d.isSuppressed("docB", false)).toBe(false);
  });
});

describe("WorkspaceInputs", () => {
  it("tracks last-sent snapshots, detects diffs, and clears cleanly on ENOENT", () => {
    const inputs = new WorkspaceInputs();
    const listFile = "/ws/.pangloss/word-lists.ta.toml";
    expect(inputs.differs("word-lists", listFile, "v1")).toBe(false);
    expect(inputs.trackedKeys("word-lists")).toEqual([]);

    inputs.noteListSent(listFile, "v1", "/p/ta");
    expect(inputs.sentValue("word-lists", listFile)).toBe("v1");
    expect(inputs.listPathFor("v1")).toBe(listFile);
    expect(inputs.isCurrent("word-lists", listFile, "v1")).toBe(true);
    expect(inputs.differs("word-lists", listFile, "v1")).toBe(false);
    expect(inputs.differs("word-lists", listFile, "v2")).toBe(true);
    expect(inputs.trackedKeys("word-lists")).toEqual([listFile]);

    // ENOENT clears the forward entry so an unseen file triggers no spurious delete diff.
    inputs.noteListSent(listFile, undefined);
    expect(inputs.sentValue("word-lists", listFile)).toBeUndefined();
    expect(inputs.trackedKeys("word-lists")).toEqual([]);
    expect(inputs.differs("word-lists", listFile, undefined)).toBe(false);
  });

  it("clears per-project records and notifies collaborators on clearProject", () => {
    const rootsCache = { forget: vi.fn() };
    const listRefusals = { forget: vi.fn() };
    const lexiconNotices = { forget: vi.fn() };
    const inputs = new WorkspaceInputs({ rootsCache, listRefusals, lexiconNotices });

    inputs.noteListSent("/ws/.pangloss/word-lists.ta.toml", "list-v1", "/p/old");
    inputs.noteSent("roots", "/ws/.pangloss/roots.ta.json", "r-old", { project: "/p/old" });
    inputs.noteSent("roots", "/ws/.pangloss/roots.sw.json", "r-other", { project: "/p/other" });
    inputs.noteSent("text-policy", "ta|ta", "tp-old", { project: "/p/old", isPath: false });
    inputs.noteSent("text-policy", "sw|sw", "tp-other", { project: "/p/other", isPath: false });
    inputs.noteSent("text-policy", "shared|shared", "tp-untagged", { isPath: false });

    inputs.clearProject("/p/old");

    expect(inputs.trackedKeys("word-lists")).toEqual([]);
    expect(inputs.listPathFor("list-v1")).toBeUndefined();
    expect(inputs.sentValue("roots", "/ws/.pangloss/roots.ta.json")).toBeUndefined();
    expect(inputs.sentValue("roots", "/ws/.pangloss/roots.sw.json")).toBe("r-other");
    expect(inputs.sentValue("text-policy", "ta|ta", false)).toBeUndefined();
    expect(inputs.sentValue("text-policy", "shared|shared", false)).toBeUndefined();
    expect(inputs.sentValue("text-policy", "sw|sw", false)).toBe("tp-other");
    expect(rootsCache.forget).toHaveBeenCalledWith("/p/old");
    expect(listRefusals.forget).toHaveBeenCalledWith("/p/old");
    expect(lexiconNotices.forget).toHaveBeenCalledWith("/p/old");
  });

  it("builds watchPangloss options consistently for word-lists, text-policy, and roots", () => {
    const inputs = new WorkspaceInputs();
    const root = "/ws";

    // word-lists
    const wlFile = join(root, ".pangloss", "word-lists.en.toml");
    inputs.noteListSent(wlFile, "v2");
    const wlOpts = inputs.wordListsWatchOptions(
      (p) => /word-lists\.(.+)\.toml$/.exec(p)?.[1],
      (tag) => `empty:${tag}`,
    );
    expect(wlOpts.extraPaths?.()).toEqual([wlFile]);
    expect(wlOpts.differs?.(wlFile, "v2")).toBe(false);
    expect(wlOpts.differs?.(wlFile, "v1")).toBe(true);
    expect(wlOpts.differs?.(wlFile, undefined)).toBe(true);
    expect(wlOpts.differs?.("/ws/.pangloss/other.toml", "x")).toBe(false);

    // text-policy
    let snap = "snap-v1";
    inputs.noteSent("text-policy", "en|en", "snap-v1", { isPath: false });
    const tpOpts = inputs.textPolicyWatchOptions({
      folder: () => root,
      engines: () => [{ vernacular: ["en"], defaultTag: "en" }],
      keyOf: (tags, def) => `${tags.join(",")}|${def}`,
      snapshotFor: () => snap,
    });
    expect(tpOpts.extraPaths?.()).toEqual([join(root, ".pangloss", "text-policy.en.toml")]);
    expect(tpOpts.differs?.("", undefined)).toBe(false);
    snap = "snap-v2";
    expect(tpOpts.differs?.("", undefined)).toBe(true);

    // roots
    const fileDiffers = vi.fn(() => true);
    const rootsOpts = inputs.rootsWatchOptions({
      folder: () => root,
      startedProjects: () => ["/p/ta"],
      langOf: () => "ta",
      fileDiffers,
    });
    expect(rootsOpts.extraPaths?.()).toEqual([join(root, ".pangloss", "roots.ta.json")]);
    expect(rootsOpts.differs?.(join(root, ".pangloss", "other.json"), undefined)).toBe(false);
    expect(fileDiffers).not.toHaveBeenCalled();
    expect(rootsOpts.differs?.(join(root, ".pangloss", "roots.ta.json"), undefined)).toBe(true);
    expect(fileDiffers).toHaveBeenCalledWith(root, join(root, ".pangloss", "roots.ta.json"));
  });
});
