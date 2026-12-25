import type { ProjectIndex } from "@vern/fieldworks";
import { describe, expect, it, vi } from "vitest";
import type { GrammarChange, ReloadAttempt } from "./grammar-change.ts";
import {
  type PrimaryProjectHandle,
  type ProjectEvent,
  ProjectRegistry,
} from "./project-registry.ts";

function fakeIndex(tags: string[]): ProjectIndex {
  return {
    ws: () =>
      tags.map((id, i) => ({
        id,
        kind: "vern" as const,
        isDefault: i === 0,
        name: id,
        abbr: id,
        rtl: false,
      })),
    entry: () => undefined,
    problems: () => [],
  } as unknown as ProjectIndex;
}

interface FakeFileSpec {
  copyPrefix: string;
  tags: string[];
  failOpen?: Error;
}

function makeRig(opts: {
  files: Record<string, FakeFileSpec>;
  initialClosed?: boolean;
  initialListed?: string[];
  rawConfigured?: string[];
  wsOf?: (project: string) => readonly { id: string; kind: "vern" | "analysis" }[] | undefined;
}) {
  let seq = 0;
  const copyOf = (source: string) => {
    const spec = opts.files[source];
    if (!spec) throw new Error(`missing spec for ${source}`);
    return `${spec.copyPrefix}/${++seq}/${source.split("/").at(-1)}`;
  };

  let closed = opts.initialClosed ?? false;
  let savedProject: string | undefined;
  let listed: string[] = [...(opts.initialListed ?? [])];
  let rawConfigured: string[] = [...(opts.rawConfigured ?? listed)];

  let primaryHandle: PrimaryProjectHandle | undefined;
  let primaryIndex: ProjectIndex | undefined;
  let primaryChange: GrammarChange = { kind: "current" };
  let beforePrimaryOpen: ((source: string) => void | Promise<void>) | undefined;
  let beforeExtraOpen: ((source: string) => void | Promise<void>) | undefined;
  let onRememberOpen: ((source: string) => Promise<void>) | undefined;
  let onRememberClosed: (() => Promise<void>) | undefined;
  let reopenCount = 0;

  const extraHandles = new Map<
    string,
    {
      cachedPath: string;
      refresh: () => Promise<boolean>;
      isStale: () => Promise<boolean>;
      settled: () => Promise<boolean>;
    }
  >();

  const calls: string[] = [];
  const events: ProjectEvent[] = [];
  const clearedProjects: string[] = [];
  let clearAllCount = 0;
  const released: string[] = [];
  const invalidations: { reason: "reload" | "close"; oldCopy?: string }[] = [];
  let scopedStarts = 0;
  let scopedStops = 0;
  let engineStops = 0;
  let engineResumes = 0;

  let registry!: ProjectRegistry;
  registry = new ProjectRegistry({
    ...(opts.wsOf ? { wsOf: opts.wsOf } : {}),
    primary: {
      get project() {
        return primaryHandle;
      },
      get index() {
        return primaryIndex;
      },
      get change() {
        return primaryChange;
      },
      async open(source) {
        await beforePrimaryOpen?.(source);
        const spec = opts.files[source];
        if (!spec || spec.failOpen) return false;
        if (primaryHandle?.sourcePath === source && primaryChange.kind === "current") return true;
        primaryHandle = { sourcePath: source, cachedPath: copyOf(source) };
        primaryIndex = fakeIndex(spec.tags);
        primaryChange = { kind: "current" };
        return true;
      },
      close() {
        calls.push("primary.close");
        primaryHandle = undefined;
        primaryIndex = undefined;
      },
      async tryReload(): Promise<ReloadAttempt> {
        if (!primaryHandle) return "nothing-open";
        const prev = primaryHandle.cachedPath;
        const spec = opts.files[primaryHandle.sourcePath];
        if (!spec) return "failed";
        primaryHandle = {
          sourcePath: primaryHandle.sourcePath,
          cachedPath: copyOf(primaryHandle.sourcePath),
        };
        primaryIndex = fakeIndex(spec.tags);
        await registry.invalidate(prev, {
          newCopy: primaryHandle.cachedPath,
          source: primaryHandle.sourcePath,
        });
        return "reloaded";
      },
    },
    extras: {
      async open(source) {
        await beforeExtraOpen?.(source);
        const spec = opts.files[source];
        if (!spec) throw new Error(`missing ${source}`);
        if (spec.failOpen) throw spec.failOpen;
        const handle = {
          cachedPath: copyOf(source),
          async refresh() {
            handle.cachedPath = copyOf(source);
            return true;
          },
          isStale: async () => false,
          settled: async () => true,
        };
        extraHandles.set(source, handle);
        return { handle, index: fakeIndex(spec.tags) };
      },
      async reindex(cachedPath) {
        const entry = Object.entries(opts.files).find(([, s]) =>
          cachedPath.startsWith(s.copyPrefix),
        );
        return fakeIndex(entry?.[1].tags ?? []);
      },
      onError: () => {
        calls.push("extras.onError");
      },
    },
    engine: {
      async release(project) {
        calls.push(`engine.release:${project}`);
        released.push(project);
      },
      async stop() {
        calls.push("engine.stop");
        engineStops++;
      },
      resume() {
        calls.push("engine.resume");
        engineResumes++;
      },
    },
    workspaceInputs: {
      clearProject(project) {
        calls.push(`inputs.clearProject:${project}`);
        clearedProjects.push(project);
      },
      clearAll() {
        calls.push("inputs.clearAll");
        clearAllCount++;
      },
    },
    state: {
      isChosen: () =>
        !closed && (savedProject !== undefined || listed.some((p) => p.trim() !== "")),
      isClosed: () => closed,
      listed: () => (closed ? [] : listed),
      configuredRaw: () => rawConfigured,
      async rememberOpen(source) {
        calls.push(`state.open:${source}`);
        await onRememberOpen?.(source);
        savedProject = source;
        closed = false;
      },
      async rememberClosed() {
        calls.push("state.close");
        await onRememberClosed?.();
        savedProject = undefined;
        closed = true;
      },
    },
    onReopened() {
      reopenCount++;
    },
    startScoped(add) {
      scopedStarts++;
      add({
        dispose() {
          scopedStops++;
        },
      });
    },
  });

  registry.onEvent((e) => events.push(e));
  registry.onInvalidate((ctx) => {
    calls.push(`invalidate:${ctx.reason}:${ctx.oldCopy ?? ""}`);
    invalidations.push(ctx);
  });

  return {
    registry,
    calls,
    events,
    clearedProjects,
    released,
    invalidations,
    get clearAllCount() {
      return clearAllCount;
    },
    get scopedStarts() {
      return scopedStarts;
    },
    get scopedStops() {
      return scopedStops;
    },
    get engineStops() {
      return engineStops;
    },
    get engineResumes() {
      return engineResumes;
    },
    setListed(next: string[]) {
      listed = [...next];
      rawConfigured = [...next];
    },
    setRawConfigured(next: string[]) {
      rawConfigured = [...next];
    },
    setBeforePrimaryOpen(fn: typeof beforePrimaryOpen) {
      beforePrimaryOpen = fn;
    },
    setBeforeExtraOpen(fn: typeof beforeExtraOpen) {
      beforeExtraOpen = fn;
    },
    setOnRememberOpen(fn: typeof onRememberOpen) {
      onRememberOpen = fn;
    },
    setOnRememberClosed(fn: typeof onRememberClosed) {
      onRememberClosed = fn;
    },
    get reopenCount() {
      return reopenCount;
    },
    get isClosed() {
      return closed;
    },
  };
}

describe("ProjectRegistry project set and lifecycle events", () => {
  const tam = "/fw/tam/tam.fwdata";
  const tamOld = "/fw/tam-old/tam.fwdata";
  const swh = "/fw/swh/swh.fwdata";

  it("models open projects as one ordered project set with default first", async () => {
    const r = makeRig({
      files: {
        [tam]: { copyPrefix: "/cache/tam", tags: ["ta"] },
        [swh]: { copyPrefix: "/cache/swh", tags: ["sw"] },
        [tamOld]: { copyPrefix: "/cache/tam-old", tags: ["ta"] },
      },
    });
    expect(await r.registry.openPrimary(tam)).toBe(true);
    r.setListed([swh, tamOld]);
    await r.registry.syncExtras();

    const snap = r.registry.snapshot();
    expect(snap.entries.map((e) => [e.source, e.isDefault, e.vernacular])).toEqual([
      [tam, true, ["ta"]],
      [swh, false, ["sw"]],
      [tamOld, false, ["ta"]],
    ]);
    expect(snap.defaultSource).toBe(tam);
    expect(snap.defaultCopy).toBe(snap.entries[0]?.copy);
    expect(r.registry.sourceOf(snap.entries[1]?.copy as string)).toBe(swh);
    expect(r.registry.catalog().map((c) => c.project)).toEqual(snap.entries.map((e) => e.copy));
    expect(r.events.map((e) => e.kind)).toEqual(["opened", "set-changed"]);
  });

  it("prefers live wsOf over index.ws() in catalog() and snapshot() (#1745)", async () => {
    const r = makeRig({
      files: {
        [tam]: { copyPrefix: "/cache/tam", tags: ["ta"] },
        [swh]: { copyPrefix: "/cache/swh", tags: ["sw"] },
      },
      wsOf: (copy) =>
        copy.includes("/cache/tam/")
          ? [{ id: "ta-Taml", kind: "vern" }]
          : copy.includes("/cache/swh/")
            ? [{ id: "sw-KE", kind: "vern" }]
            : undefined,
    });
    expect(await r.registry.openPrimary(tam)).toBe(true);
    r.setListed([swh]);
    await r.registry.syncExtras();

    expect(r.registry.catalog().map((c) => c.vernacular)).toEqual([["ta-Taml"], ["sw-KE"]]);
    expect(r.registry.snapshot().entries.map((e) => e.vernacular)).toEqual([
      ["ta-Taml"],
      ["sw-KE"],
    ]);
  });

  it("does not emit opened when re-picking the already open current primary project", async () => {
    const r = makeRig({
      files: { [tam]: { copyPrefix: "/cache/tam", tags: ["ta"] } },
    });
    await r.registry.openPrimary(tam);
    r.events.length = 0;

    await r.registry.openPrimary(tam);
    expect(r.events).toEqual([]);
  });

  it("emits opened synchronously with oldCopy/oldSource/newCopy/source when switching A -> B (#718)", async () => {
    const r = makeRig({
      files: {
        [tam]: { copyPrefix: "/cache/tam", tags: ["ta"] },
        [swh]: { copyPrefix: "/cache/swh", tags: ["sw"] },
      },
    });
    await r.registry.openPrimary(tam);
    const oldCopy = r.registry.defaultCopy();
    r.events.length = 0;

    await r.registry.openPrimary(swh);
    const newCopy = r.registry.defaultCopy();
    expect(r.events).toHaveLength(1);
    expect(r.events[0]).toMatchObject({
      kind: "opened",
      oldCopy,
      oldSource: tam,
      newCopy,
      source: swh,
    });
    expect(r.events[0]?.set.defaultSource).toBe(swh);
  });

  it("disambiguates same-name projects and keeps removed names (#677)", async () => {
    const r = makeRig({
      files: {
        [tam]: { copyPrefix: "/cache/tam", tags: ["ta"] },
        [tamOld]: { copyPrefix: "/cache/tam-old", tags: ["ta"] },
      },
    });
    await r.registry.openPrimary(tam);
    r.setListed([tamOld]);
    await r.registry.syncExtras();
    const tamCopy = r.registry.defaultCopy() as string;
    const oldCopy = r.registry.extras()[0]?.handle.cachedPath as string;

    expect(r.registry.names.label(tamCopy)).toBe("tam (tam)");
    expect(r.registry.names.label(oldCopy)).toBe("tam (tam-old)");

    r.setListed([]);
    await r.registry.syncExtras();
    expect(r.registry.names.label(tamCopy)).toBe("tam");
    expect(r.registry.names.label(oldCopy)).toBe("tam (tam-old)");
    expect(r.registry.names.label(tamOld)).toBe("tam (tam-old)");
  });

  it("disambiguates pending configured extras at startup and cleans up failures without polluting #kept (#702)", async () => {
    const r = makeRig({
      files: {
        [tam]: { copyPrefix: "/cache/tam", tags: ["ta"] },
        [tamOld]: { copyPrefix: "/cache/tam-old", tags: ["ta"], failOpen: new Error("boom") },
        [swh]: { copyPrefix: "/cache/swh", tags: ["sw"] },
      },
      initialListed: [tamOld],
    });
    await r.registry.restorePrimary(tam);
    // Before first syncExtras completes, pending configured tamOld disambiguates tam.
    expect(r.registry.names.label(tam)).toBe("tam (tam)");

    await r.registry.syncExtras();
    expect(r.calls).toContain("extras.onError");
    // After failure, tam is no longer disambiguated and tamOld was not kept.
    expect(r.registry.names.label(tam)).toBe("tam");
    await r.registry.openPrimary(swh);
    expect(r.registry.names.label(tamOld)).toBe("tam");
  });

  it("disambiguates raw vern.grammarProjects while reopening from closed and cleans up on failed pick (#702)", async () => {
    const r = makeRig({
      files: {
        [tam]: { copyPrefix: "/cache/tam", tags: ["ta"], failOpen: new Error("nope") },
        [tamOld]: { copyPrefix: "/cache/tam-old", tags: ["ta"] },
      },
      initialClosed: true,
      initialListed: [],
      rawConfigured: [tamOld],
    });
    let labelDuringPick = "";
    r.setBeforePrimaryOpen(() => {
      labelDuringPick = r.registry.names.label(tam);
    });

    expect(await r.registry.openPrimary(tam)).toBe(false);
    expect(labelDuringPick).toBe("tam (tam)");
    // After failed open, no project is chosen so engines stop again and pending is cleared.
    expect(r.engineStops).toBe(1);
    expect(r.registry.names.label(tam)).toBe("tam");
  });

  it("keeps pending configured extras after reopening from closed until syncExtras finishes (#702)", async () => {
    const r = makeRig({
      files: {
        [tam]: { copyPrefix: "/cache/tam", tags: ["ta"] },
        [tamOld]: { copyPrefix: "/cache/tam-old", tags: ["ta"] },
      },
      initialClosed: true,
      initialListed: [tamOld],
      rawConfigured: [tamOld],
    });
    expect(await r.registry.openPrimary(tam)).toBe(true);
    // Reopen succeeded: extrasSynced was reset to false until syncExtras runs.
    expect(r.registry.names.label(tam)).toBe("tam (tam)");
    await r.registry.syncExtras();
    expect(r.registry.extras()).toHaveLength(1);
    expect(r.registry.names.label(tam)).toBe("tam (tam)");
  });
});

describe("ProjectRegistry eviction and close contract (#327, #336, #697, #494)", () => {
  const tam = "/fw/tam/tam.fwdata";
  const swh = "/fw/swh/swh.fwdata";

  it("orders reload eviction: engine.release -> workspaceInputs.clearProject -> invalidators -> reloaded event", async () => {
    const r = makeRig({
      files: { [tam]: { copyPrefix: "/cache/tam", tags: ["ta"] } },
    });
    await r.registry.openPrimary(tam);
    const oldCopy = r.registry.defaultCopy() as string;
    r.calls.length = 0;
    r.events.length = 0;

    expect(await r.registry.reloadPrimary()).toBe("reloaded");
    const newCopy = r.registry.defaultCopy() as string;
    expect(newCopy).not.toBe(oldCopy);
    expect(r.calls).toEqual([
      `engine.release:${oldCopy}`,
      `inputs.clearProject:${oldCopy}`,
      `invalidate:reload:${oldCopy}`,
    ]);
    expect(r.events).toHaveLength(1);
    expect(r.events[0]).toMatchObject({
      kind: "reloaded",
      oldCopy,
      newCopy,
      source: tam,
    });
  });

  it("reloads an extra project with source and newCopy on the emitted event (#336, #652)", async () => {
    const r = makeRig({
      files: {
        [tam]: { copyPrefix: "/cache/tam", tags: ["ta"] },
        [swh]: { copyPrefix: "/cache/swh", tags: ["sw"] },
      },
    });
    await r.registry.openPrimary(tam);
    r.setListed([swh]);
    await r.registry.syncExtras();
    const oldExtra = r.registry.extras()[0]?.handle.cachedPath as string;
    r.events.length = 0;
    r.clearedProjects.length = 0;

    await r.registry.reloadExtra(swh);
    const newExtra = r.registry.extras()[0]?.handle.cachedPath as string;
    expect(newExtra).not.toBe(oldExtra);
    expect(r.released).toContain(oldExtra);
    expect(r.clearedProjects).toEqual([oldExtra]);
    expect(r.events).toEqual([
      expect.objectContaining({
        kind: "reloaded",
        oldCopy: oldExtra,
        newCopy: newExtra,
        source: swh,
      }),
    ]);
  });

  it("clears workspaceInputs for a removed extra project without running reload invalidators (#697)", async () => {
    const r = makeRig({
      files: {
        [tam]: { copyPrefix: "/cache/tam", tags: ["ta"] },
        [swh]: { copyPrefix: "/cache/swh", tags: ["sw"] },
      },
    });
    await r.registry.openPrimary(tam);
    r.setListed([swh]);
    await r.registry.syncExtras();
    const oldExtra = r.registry.extras()[0]?.handle.cachedPath as string;
    r.events.length = 0;
    r.clearedProjects.length = 0;
    r.invalidations.length = 0;

    r.setListed([]);
    await r.registry.syncExtras();
    expect(r.clearedProjects).toEqual([oldExtra]);
    expect(r.released).toContain(oldExtra);
    expect(r.invalidations).toEqual([]);
    expect(r.events).toHaveLength(1);
    expect(r.events[0]).toMatchObject({ kind: "removed", oldCopy: oldExtra, source: swh });
    expect(r.events[0]?.set.sources).toEqual([tam]);
  });

  it("emits set-changed when extras are reordered without removals", async () => {
    const ceb = "/fw/ceb/ceb.fwdata";
    const r = makeRig({
      files: {
        [tam]: { copyPrefix: "/cache/tam", tags: ["ta"] },
        [swh]: { copyPrefix: "/cache/swh", tags: ["sw"] },
        [ceb]: { copyPrefix: "/cache/ceb", tags: ["ceb"] },
      },
    });
    await r.registry.openPrimary(tam);
    r.setListed([swh, ceb]);
    await r.registry.syncExtras();
    r.events.length = 0;

    r.setListed([ceb, swh]);
    await r.registry.syncExtras();
    expect(r.events.map((e) => e.kind)).toEqual(["set-changed"]);
    expect(r.events[0]?.set.sources).toEqual([tam, ceb, swh]);
  });

  it("closes cleanly: remembers closed, stops scoped, clearsAll + clearProject, emits one closed event (#494, #697)", async () => {
    const r = makeRig({
      files: {
        [tam]: { copyPrefix: "/cache/tam", tags: ["ta"] },
        [swh]: { copyPrefix: "/cache/swh", tags: ["sw"] },
      },
    });
    await r.registry.openPrimary(tam);
    r.setListed([swh]);
    await r.registry.syncExtras();
    const closingCopy = r.registry.defaultCopy() as string;
    expect(r.scopedStarts).toBe(1);
    r.events.length = 0;
    r.calls.length = 0;
    r.clearedProjects.length = 0;

    expect(await r.registry.close()).toBe(true);
    expect(r.scopedStops).toBe(1);
    expect(r.engineStops).toBe(1);
    expect(r.clearAllCount).toBe(1);
    expect(r.clearedProjects).toContain(closingCopy);
    expect(r.invalidations).toEqual([{ reason: "close", oldCopy: closingCopy }]);
    expect(r.events).toHaveLength(1);
    expect(r.events[0]).toMatchObject({ kind: "closed", oldCopy: closingCopy, source: tam });
    expect(r.events[0]?.set.entries).toEqual([]);
    // Second close is a no-op.
    expect(await r.registry.close()).toBe(false);
  });

  it("never overlaps openPrimary and close, and stops cleanly on dispose", async () => {
    const r = makeRig({
      files: {
        [tam]: { copyPrefix: "/cache/tam", tags: ["ta"] },
        [swh]: { copyPrefix: "/cache/swh", tags: ["sw"] },
      },
    });
    await r.registry.openPrimary(tam);
    const order: string[] = [];
    const listener = r.registry.onEvent((e) => order.push(e.kind));
    const closePromise = r.registry.close();
    const openPromise = r.registry.openPrimary(swh);
    await Promise.all([closePromise, openPromise]);
    expect(order).toEqual(["closed", "opened"]);
    expect(r.registry.defaultSource()).toBe(swh);

    const disposeSpy = vi.spyOn(r.registry.scoped, "dispose");
    r.registry.dispose();
    listener.dispose();
    expect(disposeSpy).toHaveBeenCalledTimes(1);
  });

  it("reports live isChosen() inside opened (while rememberOpen is pending) and closed listeners", async () => {
    const r = makeRig({
      files: {
        [tam]: { copyPrefix: "/cache/tam", tags: ["ta"] },
        [swh]: { copyPrefix: "/cache/swh", tags: ["sw"] },
      },
    });
    await r.registry.openPrimary(tam);
    const seen: [ProjectEvent["kind"], boolean][] = [];
    r.registry.onEvent((e) => {
      seen.push([e.kind, r.registry.isChosen()]);
    });

    await r.registry.close();
    let releaseRemember!: () => void;
    r.setOnRememberOpen(
      () =>
        new Promise<void>((resolve) => {
          releaseRemember = resolve;
        }),
    );
    const reopening = r.registry.openPrimary(swh);
    await vi.waitFor(() => expect(releaseRemember).toBeDefined());
    expect(seen).toEqual([
      ["closed", false],
      ["opened", true],
    ]);
    expect(r.registry.isChosen()).toBe(true);
    releaseRemember();
    expect(await reopening).toBe(true);
    expect(r.registry.isChosen()).toBe(true);
  });

  it("emits opened immediately before rememberOpen resolves so listeners never see half-mutated state", async () => {
    const r = makeRig({
      files: { [tam]: { copyPrefix: "/cache/tam", tags: ["ta"] } },
    });
    let releaseRemember!: () => void;
    let seenBeforeRemember = false;
    r.setOnRememberOpen(
      () =>
        new Promise<void>((resolve) => {
          releaseRemember = resolve;
        }),
    );
    r.registry.onEvent((e) => {
      if (e.kind === "opened") seenBeforeRemember = true;
    });

    const pending = r.registry.openPrimary(tam);
    await vi.waitFor(() => expect(releaseRemember).toBeDefined());
    expect(seenBeforeRemember).toBe(true);
    expect(r.registry.defaultSource()).toBe(tam);

    releaseRemember();
    expect(await pending).toBe(true);
  });

  it("detects wasClosed inside openPrimary during overlapping close -> openPrimary and invokes onReopened (#494, #702)", async () => {
    const r = makeRig({
      files: {
        [tam]: { copyPrefix: "/cache/tam", tags: ["ta"] },
        [swh]: { copyPrefix: "/cache/swh", tags: ["sw"] },
      },
    });
    await r.registry.openPrimary(tam);
    expect(r.isClosed).toBe(false);

    let releaseClose!: () => void;
    r.setOnRememberClosed(
      () =>
        new Promise<void>((resolve) => {
          releaseClose = resolve;
        }),
    );
    const closing = r.registry.close();
    // openPrimary is queued while close() has NOT yet set closed = true.
    const reopening = r.registry.openPrimary(swh);
    await vi.waitFor(() => expect(releaseClose).toBeDefined());
    releaseClose();
    await Promise.all([closing, reopening]);

    expect(r.reopenCount).toBe(1);
    expect(r.registry.defaultSource()).toBe(swh);
  });

  it("emits set-changed when startup pending extras all fail to open (#702)", async () => {
    const tamOld = "/fw/tam-old/tam.fwdata";
    const r = makeRig({
      files: {
        [tam]: { copyPrefix: "/cache/tam", tags: ["ta"] },
        [tamOld]: { copyPrefix: "/cache/tam-old", tags: ["ta"], failOpen: new Error("boom") },
      },
      initialListed: [tamOld],
    });
    await r.registry.restorePrimary(tam);
    r.events.length = 0;

    await r.registry.syncExtras();
    expect(r.events.map((e) => e.kind)).toEqual(["set-changed"]);
    expect(r.registry.names.label(tam)).toBe("tam");
  });

  it("attributes concurrent reloadExtra calls to their own source and newCopy", async () => {
    const ceb = "/fw/ceb/ceb.fwdata";
    const r = makeRig({
      files: {
        [tam]: { copyPrefix: "/cache/tam", tags: ["ta"] },
        [swh]: { copyPrefix: "/cache/swh", tags: ["sw"] },
        [ceb]: { copyPrefix: "/cache/ceb", tags: ["ceb"] },
      },
    });
    await r.registry.openPrimary(tam);
    r.setListed([swh, ceb]);
    await r.registry.syncExtras();
    const [swhExtra, cebExtra] = r.registry.extras();
    const oldSwh = swhExtra?.handle.cachedPath as string;
    const oldCeb = cebExtra?.handle.cachedPath as string;
    r.events.length = 0;

    await Promise.all([r.registry.reloadExtra(swh), r.registry.reloadExtra(ceb)]);
    const reloaded = r.events.filter((e) => e.kind === "reloaded");
    expect(reloaded).toHaveLength(2);
    expect(reloaded).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "reloaded",
          source: swh,
          oldCopy: oldSwh,
          newCopy: swhExtra?.handle.cachedPath,
        }),
        expect.objectContaining({
          kind: "reloaded",
          source: ceb,
          oldCopy: oldCeb,
          newCopy: cebExtra?.handle.cachedPath,
        }),
      ]),
    );
  });
});
