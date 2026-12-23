import type { WordAnalysis } from "@vern/engine";
import type { SelectionState } from "@vern/ui/host";
import { describe, expect, it } from "vitest";
import { type GrammarLookup, withProjects } from "./selection-projects.ts";

const a = {} as WordAnalysis;
const sel = (...projects: (string | undefined)[]): SelectionState => ({
  mode: "full",
  done: projects.length,
  total: projects.length,
  items: projects.map((project, i) => ({
    word: `w${i}`,
    analysis: a,
    ...(project ? { project } : {}),
  })),
});
const ws = [{ id: "x", kind: "vern", rtl: false, isDefault: true, ldml: "none" }] as const;
const lookup =
  (
    open: Record<string, string>,
    openName = "Open",
    sources: Record<string, string> = {},
  ): GrammarLookup =>
  (p) => {
    const name = p === undefined ? openName : open[p];
    const source = sources[p ?? ""] ?? p ?? `/open/${openName}.fwdata`;
    return name ? { name, source, index: { ws: () => [...ws] } } : undefined;
  };

describe("withProjects", () => {
  it("makes one entry per project and keys the open project as empty", () => {
    const r = withProjects(
      sel(undefined, "/a/P.fwdata", "/a/P.fwdata", undefined),
      lookup({ "/a/P.fwdata": "P" }),
    );
    expect(Object.keys(r.projects ?? {}).sort()).toEqual(["", "/a/P.fwdata"]);
    expect(r.projects?.[""]?.name).toBe("Open");
  });

  it("treats an explicit open-project path as the unset one", () => {
    const input = sel("/a/O.fwdata", undefined);
    const r = withProjects(input, lookup({ "/a/O.fwdata": "O" }), "/a/O.fwdata");
    expect(Object.keys(r.projects ?? {})).toEqual([""]);
    expect(r.items.every((it) => it.project === undefined)).toBe(true);
    expect(input.items[0]?.project).toBe("/a/O.fwdata");
  });

  it("marks a project that is no longer open as closed", () => {
    const r = withProjects(sel("/a/Gone.fwdata"), lookup({}));
    expect(r.projects?.["/a/Gone.fwdata"]).toEqual({ name: "Gone", ws: [], closed: true });
  });

  it("adds the folder when two projects share a name", () => {
    const r = withProjects(
      sel("/a/P.fwdata", "/b/P.fwdata"),
      lookup({ "/a/P.fwdata": "P", "/b/P.fwdata": "P" }),
    );
    expect(r.projects?.["/a/P.fwdata"]?.name).toBe("P (a)");
    expect(r.projects?.["/b/P.fwdata"]?.name).toBe("P (b)");
  });

  it("adds the project's own folder, not that of the copy Vern reads (#635)", () => {
    const r = withProjects(
      sel(undefined, "/cache/9f3a-2/P.fwdata"),
      lookup({ "/cache/9f3a-2/P.fwdata": "P" }, "P", {
        "": "/fw/north/P.fwdata",
        "/cache/9f3a-2/P.fwdata": "/fw/south/P.fwdata",
      }),
      "/cache/1b2c-1/P.fwdata",
    );
    expect(Object.values(r.projects ?? {}).map((p) => p.name)).toEqual(["P (north)", "P (south)"]);
  });

  it("does not change its input", () => {
    const input = sel("/a/P.fwdata");
    const before = JSON.stringify(input);
    withProjects(input, lookup({ "/a/P.fwdata": "P" }));
    expect(JSON.stringify(input)).toBe(before);
    expect(input.projects).toBeUndefined();
  });
});
