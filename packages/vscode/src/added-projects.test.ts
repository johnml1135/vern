import { describe, expect, it } from "vitest";
import { AddedProjects, addedProjects, type ProjectListSetting } from "./added-projects.ts";

function setting(start: { global?: string[]; workspace?: string[] } = {}, folder = true) {
  const value = { ...start };
  const port: ProjectListSetting = {
    inspect: () => ({ ...value }),
    hasWorkspace: () => folder,
    write: async (scope, next) => {
      if (next === undefined) delete value[scope];
      else value[scope] = next;
    },
  };
  return { value, added: new AddedProjects(port) };
}

describe("the added FieldWorks projects (#607)", () => {
  it("adds to the workspace when a folder is open, keeping the entries that are there", async () => {
    const s = setting({ global: ["/p/a.fwdata"] });
    expect(await s.added.add("/p/b.fwdata", "/p/c.fwdata")).toBe("added");
    expect(s.value).toEqual({
      global: ["/p/a.fwdata"],
      workspace: ["/p/a.fwdata", "/p/b.fwdata"],
    });
  });

  it("adds to the user settings when no folder is open", async () => {
    const s = setting({}, false);
    await s.added.add("/p/b.fwdata", undefined);
    expect(s.value).toEqual({ global: ["/p/b.fwdata"] });
  });

  it("never writes the same project twice, however its path is spelled, nor the chosen one", async () => {
    const s = setting({ workspace: ["/p/a.fwdata"] });
    expect(await s.added.add("/p/x/../a.fwdata", "/p/c.fwdata")).toBe("already");
    expect(await s.added.add("/p/./c.fwdata", "/p/c.fwdata")).toBe("already");
    expect(s.value).toEqual({ workspace: ["/p/a.fwdata"] });
  });

  it("takes out an entry it just wrote when that project cannot be opened", async () => {
    const s = setting({ global: ["/p/a.fwdata"] });
    await s.added.add("/p/bad.fwdata", undefined);
    await s.added.failed("/p/bad.fwdata");
    expect(s.value).toEqual({ global: ["/p/a.fwdata"] });
  });

  it("leaves an entry that was there before, or that opened once", async () => {
    const s = setting({ workspace: ["/p/old.fwdata"] });
    await s.added.failed("/p/old.fwdata");
    await s.added.add("/p/b.fwdata", undefined);
    expect(s.added.opened("/p/b.fwdata")).toBe(true);
    expect(s.added.opened("/p/b.fwdata")).toBe(false);
    await s.added.failed("/p/b.fwdata");
    expect(s.value).toEqual({ workspace: ["/p/old.fwdata", "/p/b.fwdata"] });
  });

  it("lists the added ones without the chosen project", () => {
    expect(
      addedProjects(["/p/a.fwdata", " ", "/p/c.fwdata", "/p/./a.fwdata"], "/p/c.fwdata"),
    ).toEqual(["/p/a.fwdata"]);
  });

  it("removes an entry from the settings it is in, and leaves no empty list behind", async () => {
    const workspace = setting({ workspace: ["/p/a.fwdata", "/p/b.fwdata"] });
    await workspace.added.remove("/p/a.fwdata");
    expect(workspace.value).toEqual({ workspace: ["/p/b.fwdata"] });
    await workspace.added.remove("/p/b.fwdata");
    expect(workspace.value).toEqual({});
    const global = setting({ global: ["/p/a.fwdata"] });
    await global.added.remove("/p/a.fwdata");
    expect(global.value).toEqual({});
  });

  it("keeps an empty workspace list where the user settings would bring the project back", async () => {
    const s = setting({ global: ["/p/a.fwdata"], workspace: ["/p/a.fwdata"] });
    await s.added.remove("/p/a.fwdata");
    expect(s.value).toEqual({ global: ["/p/a.fwdata"], workspace: [] });
  });
});
