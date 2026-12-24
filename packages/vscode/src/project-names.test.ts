import { describe, expect, it } from "vitest";
import { type OpenProjectPaths, ProjectNames, toldApart } from "./project-names.ts";

describe("toldApart (#606)", () => {
  it("adds the folder only to names that are equal", () => {
    expect(
      toldApart([
        { name: "tam", source: "/a/one/tam.fwdata" },
        { name: "tam", source: "/a/two/tam.fwdata" },
        { name: "swh", source: "/a/one/swh.fwdata" },
      ]),
    ).toEqual(["tam (one)", "tam (two)", "swh"]);
  });

  it("gives the whole folder when the folders are named alike too", () => {
    expect(
      toldApart([
        { name: "tam", source: "/a/tam/tam.fwdata" },
        { name: "tam", source: "/b/tam/tam.fwdata" },
      ]),
    ).toEqual(["tam (/a/tam)", "tam (/b/tam)"]);
  });

  it("shows an unpacked backup by its file name, without the hash of its folder", () => {
    expect(
      toldApart([
        { name: "Tamil", source: "/fw/Projects/Tamil/Tamil.fwdata" },
        { name: "Tamil", source: "/s/backups/Tamil 2026-01-05 1030-0123456789ab/Tamil.fwdata" },
      ]),
    ).toEqual(["Tamil (Tamil)", "Tamil (Tamil 2026-01-05 1030)"]);
    const twins = toldApart([
      { name: "tam", source: "/s/backups/tam-0123456789ab/tam.fwdata" },
      { name: "tam", source: "/s/backups/tam-ba9876543210/tam.fwdata" },
    ]);
    expect(twins).toEqual(["tam (/s/backups/tam) 1", "tam (/s/backups/tam) 2"]);
  });
});

describe("ProjectNames (#677)", () => {
  const tam: OpenProjectPaths = { source: "/fw/tam/tam.fwdata", copy: "/s/1/tam.fwdata" };
  const old: OpenProjectPaths = { source: "/fw/tam-old/tam.fwdata", copy: "/s/2/tam.fwdata" };

  it("leaves one project, and different names, as they were", () => {
    let open = [tam];
    const names = new ProjectNames(() => open);
    expect(names.label("/s/1/tam.fwdata")).toBe("tam");
    expect(names.file(tam.source)).toBe("tam.fwdata");
    open = [tam, { source: "/fw/swh/swh.fwdata", copy: "/s/3/swh.fwdata" }];
    expect([names.label(tam.source), names.label("/s/3/swh.fwdata")]).toEqual(["tam", "swh"]);
  });

  it("follows a project that is added, removed or reloaded", () => {
    let open = [tam];
    const names = new ProjectNames(() => open);
    expect(names.label(tam.source)).toBe("tam");
    open = [tam, old];
    expect(names.label("/s/1/tam.fwdata")).toBe("tam (tam)");
    expect(names.file(old.source)).toBe("tam.fwdata (tam-old)");
    open = [tam, { ...old, copy: "/s/4/tam.fwdata" }];
    expect(names.label("/s/4/tam.fwdata")).toBe("tam (tam-old)");
    // Removed: it keeps what its results were called, by either of its copies.
    open = [tam];
    expect(names.label("/s/1/tam.fwdata")).toBe("tam");
    expect(names.label("/s/2/tam.fwdata")).toBe("tam (tam-old)");
    expect(names.label(old.source)).toBe("tam (tam-old)");
  });

  it("tells a closed project from an open one that took its name", () => {
    let open = [tam];
    const names = new ProjectNames(() => open);
    expect(names.label("/s/1/tam.fwdata")).toBe("tam");
    open = [old];
    expect(names.label("/s/2/tam.fwdata")).toBe("tam");
    expect(names.label("/s/1/tam.fwdata")).toBe("tam (tam)");
  });

  it("numbers two alike the same way whichever is the main project", () => {
    const [a, b] = [{ source: "/a/tam/tam.fwdata" }, { source: "/b/tam/tam.fwdata" }];
    let open = [a, b];
    const names = new ProjectNames(() => open);
    const first = [names.shared(a.source), names.shared(b.source)];
    open = [b, a];
    expect([names.shared(a.source), names.shared(b.source)]).toEqual(first);
  });

  it("never gives a whole path to copied text or reports", () => {
    const twins = [{ source: "/home/ana/tam/tam.fwdata" }, { source: "/home/ben/tam/tam.fwdata" }];
    const names = new ProjectNames(() => twins);
    expect(names.label(twins[0]?.source as string)).toBe("tam (/home/ana/tam)");
    expect(twins.map((t) => names.shared(t.source))).toEqual(["tam (tam) 1", "tam (tam) 2"]);
  });
});

describe("ProjectNames pending configured projects (#702)", () => {
  const a: OpenProjectPaths = { source: "/a/tam/tam.fwdata", copy: "/s/1/tam.fwdata" };
  const b: OpenProjectPaths = { source: "/b/tam/tam.fwdata", copy: "/s/2/tam.fwdata" };
  const c: OpenProjectPaths = { source: "/c/tam/tam.fwdata", copy: "/s/3/tam.fwdata" };

  it("disambiguates the open project while a same-name configured project is not yet open", () => {
    const names = new ProjectNames(
      () => [a],
      () => [b.source],
    );
    expect(names.label(a.copy as string)).toBe("tam (/a/tam)");
    expect(names.shared(a.copy as string)).toBe("tam (tam) 1");
    expect(names.file(a.source)).toBe("tam.fwdata (/a/tam)");
    expect(names.file(a.source, "shared")).toBe("tam.fwdata (tam) 1");
  });

  it("does not falsely disambiguate duplicates of the open project, different names, or folder paths", () => {
    const names = new ProjectNames(
      () => [a],
      () => [a.source, "/a/other/../tam/tam.fwdata", "/b/swh/swh.fwdata", "/b/tam", "", "   "],
    );
    expect(names.label(a.copy as string)).toBe("tam");
    expect(names.shared(a.copy as string)).toBe("tam");
    expect(names.file(a.source)).toBe("tam.fwdata");
  });

  it("cleans up when a pending project fails to open without keeping it as opened", () => {
    const swh: OpenProjectPaths = { source: "/d/swh/swh.fwdata", copy: "/s/4/swh.fwdata" };
    let open = [a];
    let pending = [b.source];
    const names = new ProjectNames(
      () => open,
      () => pending,
    );
    expect(names.label(a.copy as string)).toBe("tam (/a/tam)");
    expect(names.shared(a.copy as string)).toBe("tam (tam) 1");
    // Sync finishes and b failed to open.
    pending = [];
    expect(names.label(a.copy as string)).toBe("tam");
    expect(names.shared(a.copy as string)).toBe("tam");
    // With no colliding project open, never-opened b must not return a stale disambiguated name from #kept.
    open = [swh];
    expect(names.label(b.source)).toBe("tam");
    expect(names.shared(b.source)).toBe("tam");
    // Later c opens and is removed: c keeps its name as an opened project (#677, #708).
    open = [a, c];
    expect(names.label(a.copy as string)).toBe("tam (/a/tam)");
    expect(names.label(c.copy as string)).toBe("tam (/c/tam)");
    open = [a];
    expect(names.label(a.copy as string)).toBe("tam");
    expect(names.label(c.copy as string)).toBe("tam (/c/tam)");
    expect(names.label(c.source)).toBe("tam (/c/tam)");
  });

  it("keeps the remembered name of a previously opened project if it is re-listed as pending and fails", () => {
    const swh: OpenProjectPaths = { source: "/d/swh/swh.fwdata", copy: "/s/4/swh.fwdata" };
    let open = [a, b];
    let pending: string[] = [];
    const names = new ProjectNames(
      () => open,
      () => pending,
    );
    expect(names.label(b.copy as string)).toBe("tam (/b/tam)");
    expect(names.shared(b.copy as string)).toBe("tam (tam) 2");
    // b is removed, then re-listed as pending and fails to reopen.
    open = [a];
    pending = [b.source];
    expect(names.label(a.copy as string)).toBe("tam (/a/tam)");
    pending = [];
    open = [swh];
    expect(names.label(b.source)).toBe("tam (/b/tam)");
    expect(names.label(b.copy as string)).toBe("tam (/b/tam)");
    expect(names.shared(b.source)).toBe("tam (tam) 2");
  });

  it("preserves remembered names when a pending project opens and is later removed", () => {
    let open = [a];
    let pending = [b.source];
    const names = new ProjectNames(
      () => open,
      () => pending,
    );
    expect(names.label(a.copy as string)).toBe("tam (/a/tam)");
    open = [a, b];
    pending = [];
    expect(names.label(a.copy as string)).toBe("tam (/a/tam)");
    expect(names.label(b.copy as string)).toBe("tam (/b/tam)");
    open = [a];
    expect(names.label(a.copy as string)).toBe("tam");
    expect(names.label(b.copy as string)).toBe("tam (/b/tam)");
    expect(names.label(b.source)).toBe("tam (/b/tam)");
  });

  it("does not leak full paths in shared names when a pending project collides on folder name", () => {
    const ana = { source: "/home/ana/tam/tam.fwdata", copy: "/s/1/tam.fwdata" };
    const ben = "/home/ben/tam/tam.fwdata";
    const names = new ProjectNames(
      () => [ana],
      () => [ben],
    );
    expect(names.label(ana.copy)).toBe("tam (/home/ana/tam)");
    expect(names.shared(ana.copy)).toBe("tam (tam) 1");
    expect(names.shared(ana.copy)).not.toContain("/home/");
  });

  it("stops disambiguating when pending is cleared (for example when the project is closed)", () => {
    let pending = [b.source];
    const names = new ProjectNames(
      () => [a],
      () => pending,
    );
    expect(names.label(a.copy as string)).toBe("tam (/a/tam)");
    pending = [];
    expect(names.label(a.copy as string)).toBe("tam");
  });

  it("disambiguates an extra opening alongside another pending extra and deduplicates pending entries", () => {
    const names = new ProjectNames(
      () => [a],
      () => [b.source, "/b/other/../tam/tam.fwdata", c.source],
    );
    expect(names.file(b.source)).toBe("tam.fwdata (/b/tam)");
    expect(names.file(b.source, "shared")).toBe("tam.fwdata (tam) 2");
    expect(names.file(c.source)).toBe("tam.fwdata (/c/tam)");
  });
});
