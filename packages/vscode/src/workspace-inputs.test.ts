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

  it("handles zero loading engines, single loading engine, and rejected loading sends", async () => {
    const late: [string, boolean][] = [];
    const rejected: [unknown, boolean][] = [];
    const r = await dispatchReady(
      [{ id: "r", engine: fakeEngine("ready") }],
      async (e) => e.id,
      (a, last) => late.push([a, last]),
    );
    expect(r).toEqual(["r"]);
    expect(late).toEqual([]);

    let rejectLoading!: (err: Error) => void;
    let resolveLoading!: (v: string) => void;
    const answers = await dispatchReady(
      [
        { id: "bad", engine: fakeEngine("loading") },
        { id: "good", engine: fakeEngine("loading") },
      ],
      (e) =>
        new Promise<string>((ok, fail) => {
          if (e.id === "bad") rejectLoading = fail;
          else resolveLoading = ok;
        }),
      (a, last) => late.push([a, last]),
      (err, last) => rejected.push([err, last]),
    );
    expect(answers).toEqual([]);
    const boom = new Error("load failed");
    rejectLoading(boom);
    await Promise.resolve();
    expect(rejected).toEqual([[boom, false]]);
    resolveLoading("ok");
    await Promise.resolve();
    expect(late).toEqual([["ok", true]]);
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

  it("still runs a queued follow-up pass when pass 1 throws, and clears slot afterwards", async () => {
    const coalescer = new SerialCoalescer<string>();
    let release!: () => void;
    const gate = new Promise<void>((ok) => (release = ok));
    const order: string[] = [];
    let attempt = 0;
    const work = async () => {
      attempt++;
      order.push(`pass-${attempt}`);
      if (attempt === 1) {
        await gate;
        throw new Error("pass-1 failed");
      }
      return "pass-2 ok";
    };

    const p1 = coalescer.run("k", work);
    const p2 = coalescer.run("k", work);
    release();
    expect(await Promise.all([p1, p2])).toEqual(["pass-2 ok", "pass-2 ok"]);
    expect(order).toEqual(["pass-1", "pass-2"]);

    await expect(
      coalescer.run("boom", async () => {
        throw new Error("fail");
      }),
    ).rejects.toThrow("fail");
    expect(await coalescer.run("boom", async () => "ok")).toBe("ok");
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
    expect(inputs.listPathFor("v1", "/p/ta")).toBe(listFile);
    expect(inputs.isCurrent("word-lists", listFile, "v1")).toBe(true);
    expect(inputs.differs("word-lists", listFile, "v1")).toBe(false);
    expect(inputs.differs("word-lists", listFile, "v2")).toBe(true);
    expect(inputs.trackedKeys("word-lists")).toEqual([listFile]);

    // ENOENT clears the forward entry and detaches `/p/ta`'s reverse lookup.
    inputs.noteListSent(listFile, undefined, "/p/ta");
    expect(inputs.sentValue("word-lists", listFile)).toBeUndefined();
    expect(inputs.listPathFor("v1", "/p/ta")).toBeUndefined();
    expect(inputs.trackedKeys("word-lists")).toEqual([]);
    expect(inputs.differs("word-lists", listFile, undefined)).toBe(false);
  });

  it("scopes listPathFor by project so reloading A never drops B's in-flight refusal lookup", () => {
    const inputs = new WorkspaceInputs();
    const taFile = "/ws/.pangloss/word-lists.ta.toml";
    const swFile = "/ws/.pangloss/word-lists.sw.toml";
    const sharedFile = "/ws/.pangloss/word-lists.en.toml";

    inputs.noteListSent(taFile, "doc-ta", "/p/A");
    inputs.noteListSent(swFile, "doc-sw", "/p/B");
    inputs.noteListSent(sharedFile, "doc-shared", "/p/A");
    inputs.noteListSent(sharedFile, "doc-shared", "/p/B");

    inputs.clearProject("/p/A");

    expect(inputs.trackedKeys("word-lists")).toEqual([]);
    expect(inputs.listPathFor("doc-ta")).toBeUndefined();
    expect(inputs.listPathFor("doc-sw", "/p/B")).toBe(swFile);
    expect(inputs.listPathFor("doc-shared", "/p/B")).toBe(sharedFile);
    expect(inputs.listPathFor("doc-shared", "/p/A")).toBeUndefined();

    // Replacing B's document prunes the older one for B without touching another project's entry.
    inputs.noteListSent(swFile, "doc-sw-v2", "/p/B");
    expect(inputs.listPathFor("doc-sw", "/p/B")).toBeUndefined();
    expect(inputs.listPathFor("doc-sw-v2", "/p/B")).toBe(swFile);

    inputs.clearAll();
    expect(inputs.listPathFor("doc-sw-v2")).toBeUndefined();
    expect(inputs.listPathFor("doc-shared")).toBeUndefined();
  });

  it("clears per-project text-policy records and notifies collaborators on clearProject", () => {
    const rootsCache = { forget: vi.fn() };
    const listRefusals = { forget: vi.fn() };
    const lexiconNotices = { forget: vi.fn() };
    const inputs = new WorkspaceInputs(() => ({ rootsCache, listRefusals, lexiconNotices }));

    inputs.noteSent("text-policy", "/p/old|ta|ta", "tp-old", { project: "/p/old", isPath: false });
    inputs.noteSent("text-policy", "/p/other|sw|sw", "tp-other", {
      project: "/p/other",
      isPath: false,
    });
    inputs.noteSent("text-policy", "|shared|shared", "tp-untagged", { isPath: false });

    inputs.clearProject("/p/old");

    expect(inputs.sentValue("text-policy", "/p/old|ta|ta", false)).toBeUndefined();
    expect(inputs.sentValue("text-policy", "|shared|shared", false)).toBeUndefined();
    expect(inputs.sentValue("text-policy", "/p/other|sw|sw", false)).toBe("tp-other");
    expect(rootsCache.forget).toHaveBeenCalledWith("/p/old");
    expect(listRefusals.forget).toHaveBeenCalledWith("/p/old");
    expect(lexiconNotices.forget).toHaveBeenCalledWith("/p/old");

    inputs.clearAll();
    expect(inputs.sentValue("text-policy", "/p/other|sw|sw", false)).toBeUndefined();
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
    inputs.noteSent("text-policy", "/p/en|en|en", "snap-v1", { project: "/p/en", isPath: false });
    const tpOpts = inputs.textPolicyWatchOptions({
      folder: () => root,
      engines: () => [{ project: "/p/en", vernacular: ["en"], defaultTag: "en" }],
      keyOf: (tags, def, project) => `${project ?? ""}|${tags.join(",")}|${def}`,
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
