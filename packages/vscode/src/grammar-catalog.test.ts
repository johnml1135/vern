import type { ProjectIndex } from "@vern/fieldworks";
import { describe, expect, it } from "vitest";
import { catalogOf, GrammarProjects, openSetChanges } from "./grammar-catalog.ts";

const index = (...vern: string[]) =>
  ({
    ws: () => [...vern.map((id) => ({ id, kind: "vern" })), { id: "en", kind: "analysis" }],
  }) as unknown as ProjectIndex;

function setup() {
  const stale = new Set<string>();
  const opened: string[] = [];
  const replaced: string[] = [];
  const errors: string[] = [];
  const removed: string[] = [];
  const refreshed: string[] = [];
  const projects = new GrammarProjects({
    open: async (source) => {
      if (source === "bad") throw new Error("nope");
      opened.push(source);
      let cached = `${source}#1`;
      return {
        handle: {
          get cachedPath() {
            return cached;
          },
          isStale: async () => stale.has(source),
          settled: async () => true,
          refresh: async () => {
            refreshed.push(source);
            stale.delete(source);
            cached = `${source}#2`;
            return true;
          },
        },
        index: index(source === "swh" ? "swh" : "id"),
      };
    },
    reindex: async () => index("swh", "swh-Latn"),
    onReplaced: (p) => void replaced.push(p),
    onRemoved: (p) => removed.push(p),
    onError: (s) => errors.push(s),
  });
  return { projects, stale, opened, replaced, errors, removed, refreshed };
}

describe("GrammarProjects", () => {
  it("opens each project once, in order, and reports one that fails without losing the rest", async () => {
    const t = setup();
    const a = await t.projects.sync(["swh", "bad", "ind", "swh"]);
    expect(a.map((p) => p.source)).toEqual(["swh", "ind"]);
    await t.projects.sync(["swh", "ind"]);
    expect(t.opened).toEqual(["swh", "ind"]);
    expect(t.errors).toEqual(["bad"]);
  });

  it("keeps the copy it opened when the source changes, whatever syncs it (#334)", async () => {
    const t = setup();
    await t.projects.sync(["swh"]);
    t.stale.add("swh");
    // Every later sync (a search, a settings change, a language-source refresh) must serve the old grammar.
    for (let i = 0; i < 3; i++) {
      const [p] = await t.projects.sync(["swh"]);
      expect(p?.handle.cachedPath).toBe("swh#1");
    }
    expect(t.replaced).toEqual([]);
    expect(t.refreshed).toEqual([]);
  });

  it("moves to a new copy only when reload asks, re-indexes it and tells which copy it replaced (#334)", async () => {
    const t = setup();
    await t.projects.sync(["swh"]);
    t.stale.add("swh");
    await t.projects.reloadProject("swh");
    const [p] = await t.projects.sync(["swh"]);
    expect(p?.handle.cachedPath).toBe("swh#2");
    expect(t.replaced).toEqual(["swh#1"]);
    expect(catalogOf(undefined, p ? [p] : [])).toEqual([
      { project: "swh#2", vernacular: ["swh", "swh-Latn"] },
    ]);
    // And the next sync keeps the new copy.
    expect((await t.projects.sync(["swh"]))[0]?.handle.cachedPath).toBe("swh#2");
  });

  it("reloads one project and leaves the others on their copy; a failed refresh is thrown, not swallowed (#336)", async () => {
    const t = setup();
    await t.projects.sync(["swh", "ind"]);
    await t.projects.reloadProject("ind");
    expect(t.refreshed).toEqual(["ind"]);
    expect(t.replaced).toEqual(["ind#1"]);
    await expect(t.projects.reloadProject("never-opened")).rejects.toThrow(/not open/);
  });

  it("drops a project removed from the setting", async () => {
    const t = setup();
    await t.projects.sync(["swh", "ind"]);
    expect((await t.projects.sync(["ind"])).map((p) => p.source)).toEqual(["ind"]);
    expect(t.removed).toEqual(["swh#1"]);
  });
});

describe("GrammarProjects.sync serialization", () => {
  it("runs a reload and syncs started with it one after the other, so a project is replaced once", async () => {
    const t = setup();
    await t.projects.sync(["swh"]);
    t.stale.add("swh");
    await Promise.all([
      t.projects.sync(["swh"]),
      t.projects.reloadProject("swh"),
      t.projects.sync(["swh"]),
    ]);
    expect(t.replaced).toEqual(["swh#1"]);
  });
});

describe("catalogOf", () => {
  it("puts the open project first and does not list a project twice", async () => {
    const t = setup();
    const extras = await t.projects.sync(["swh"]);
    const open = { cachedPath: "swh#1", index: index("id") };
    expect(catalogOf(open, extras)).toEqual([{ project: "swh#1", vernacular: ["id"] }]);
    expect(catalogOf({ cachedPath: "ind#1", index: index("id") }, extras)).toEqual([
      { project: "ind#1", vernacular: ["id"] },
      { project: "swh#1", vernacular: ["swh"] },
    ]);
  });

  it("prefers live wsOf over index.ws() when provided (#1745)", async () => {
    const t = setup();
    const extras = await t.projects.sync(["swh"]);
    const open = { cachedPath: "ind#1", index: index("id") };
    const wsOf = (p: string) =>
      p === "swh#1" ? [{ id: "sw-KE", kind: "vern" as const }] : undefined;
    expect(catalogOf(open, extras, wsOf)).toEqual([
      { project: "ind#1", vernacular: ["id"] },
      { project: "swh#1", vernacular: ["sw-KE"] },
    ]);
  });
});

describe("openSetChanges (#613)", () => {
  it("is true only when a project was added, removed or reloaded since it was last asked", () => {
    const changed = openSetChanges();
    const a = { index: {} };
    const b = { index: {} };
    expect(changed([])).toBe(false);
    expect(changed([a])).toBe(true);
    expect(changed([a])).toBe(false);
    expect(changed([a, b])).toBe(true);
    a.index = {};
    expect(changed([a, b])).toBe(true);
    expect(changed([b])).toBe(true);
  });
});
