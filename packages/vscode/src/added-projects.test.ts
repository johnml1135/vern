import { mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  AddedProjects,
  addedMessage,
  addedProjects,
  addProject,
  addsEntry,
  type ProjectListSetting,
} from "./added-projects.ts";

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
  it("adds to the list in force, never copying the user's list into the workspace", async () => {
    const user = setting({ global: ["/p/a.fwdata"] });
    expect(await user.added.add("/p/b.fwdata", "/p/c.fwdata")).toBe("added");
    expect(user.value).toEqual({ global: ["/p/a.fwdata", "/p/b.fwdata"] });
    const workspace = setting({ global: ["/p/a.fwdata"], workspace: [] });
    await workspace.added.add("/p/b.fwdata", undefined);
    expect(workspace.value).toEqual({ global: ["/p/a.fwdata"], workspace: ["/p/b.fwdata"] });
    const neither = setting({ global: [] });
    await neither.added.add("/p/b.fwdata", undefined);
    expect(neither.value).toEqual({ global: [], workspace: ["/p/b.fwdata"] });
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

  it("compares paths with links resolved", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vern-added-"));
    writeFileSync(join(dir, "a.fwdata"), "<x/>");
    symlinkSync(dir, join(dir, "link"));
    const s = setting({ workspace: [join(dir, "a.fwdata")] });
    expect(await s.added.add(join(dir, "link", "a.fwdata"), undefined)).toBe("already");
    expect(await addedProjects([join(dir, "link", "a.fwdata")], join(dir, "a.fwdata"))).toEqual([]);
  });

  it("takes out both of two entries that fail, and leaves no setting where there was none", async () => {
    const s = setting();
    await s.added.add("/p/x.fwdata", undefined);
    await s.added.add("/p/y.fwdata", undefined);
    await Promise.all([s.added.failed("/p/x.fwdata"), s.added.failed("/p/y.fwdata")]);
    expect(s.value).toEqual({});
  });

  it("writes nothing when the failed entry is already gone", async () => {
    const s = setting({ global: ["/p/a.fwdata"], workspace: ["/p/b.fwdata"] });
    await s.added.add("/p/bad.fwdata", undefined);
    delete s.value.workspace;
    await s.added.failed("/p/bad.fwdata");
    expect(s.value).toEqual({ global: ["/p/a.fwdata"] });
  });

  it("forgets an entry the settings refused to take", async () => {
    let refuse = true;
    const value: { workspace?: string[] } = {};
    const added = new AddedProjects({
      inspect: () => ({ ...value }),
      hasWorkspace: () => true,
      write: async (_scope, next) => {
        if (refuse) throw new Error("settings.json has unsaved changes");
        value.workspace = next ?? [];
      },
    });
    await expect(added.add("/p/b.fwdata", undefined)).rejects.toThrow("unsaved");
    refuse = false;
    value.workspace = ["/p/b.fwdata"];
    await added.failed("/p/b.fwdata");
    expect(value.workspace).toEqual(["/p/b.fwdata"]);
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
    expect(s.added.opened("/p/b.fwdata")).toBe("workspace");
    expect(s.added.opened("/p/b.fwdata")).toBeUndefined();
    await s.added.failed("/p/b.fwdata");
    expect(s.value).toEqual({ workspace: ["/p/old.fwdata", "/p/b.fwdata"] });
  });

  it("lists the added ones without the chosen project", async () => {
    expect(
      await addedProjects(["/p/a.fwdata", " ", "/p/c.fwdata", "/p/./a.fwdata"], "/p/c.fwdata"),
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

describe("Add Another FieldWorks Project (#607)", () => {
  function host(state: { chosen?: string; listed?: string[]; open?: string[]; pick?: string }) {
    const calls: unknown[] = [];
    return {
      calls,
      host: {
        isChosen: () => state.chosen !== undefined,
        chosen: () => state.chosen,
        pickProject: async () => {
          calls.push("pick project");
          return undefined;
        },
        listed: () => state.listed ?? [],
        open: () => state.open ?? [],
        choose: async (exclude: string[], unopened: string[]) => {
          calls.push({ exclude, unopened });
          return state.pick;
        },
        retry: () => void calls.push("retry"),
        label: (p: string) => `${p.split("/").at(-1)?.replace(".fwdata", "")} (p)`,
        say: (m: string) => void calls.push(m),
      },
    };
  }

  it("is Pick with no project chosen, as after Close, and writes nothing", async () => {
    const s = setting({ workspace: ["/p/a.fwdata"] });
    const h = host({});
    await addProject(h.host, s.added, "/p/b.fwdata");
    expect(h.calls).toEqual(["pick project"]);
    expect(s.value).toEqual({ workspace: ["/p/a.fwdata"] });
  });

  it("tries a listed project that did not open again, without a second entry", async () => {
    const list = ["/p/a.fwdata", "/p/bad.fwdata"];
    const s = setting({ workspace: list });
    const h = host({
      chosen: "/p/c.fwdata",
      listed: list,
      open: ["/p/a.fwdata"],
      pick: "/p/bad.fwdata",
    });
    expect(await addProject(h.host, s.added)).toBe("/p/bad.fwdata");
    expect(h.calls).toEqual([
      { exclude: ["/p/c.fwdata", "/p/a.fwdata"], unopened: ["/p/bad.fwdata"] },
      "retry",
    ]);
    expect(s.value).toEqual({ workspace: list });
  });

  it("says an open project is already open", async () => {
    const s = setting({ workspace: ["/p/a.fwdata"] });
    const h = host({ chosen: "/p/c.fwdata", listed: ["/p/a.fwdata"], open: ["/p/a.fwdata"] });
    await addProject(h.host, s.added, "/p/a.fwdata");
    expect(h.calls).toEqual(["Vern: a (p) is already open."]);
  });

  it("knows a removal from an addition", () => {
    expect(addsEntry(["/a", "/b"], ["/a"])).toBe(false);
    expect(addsEntry(["/a"], ["/a", "/b"])).toBe(true);
  });
});

describe("the message after a project is added (#612)", () => {
  const main = { name: "tam", project: "/c/tam.fwdata", vernacular: ["ta"] };
  const added = (...vernacular: string[]) => ({
    name: "second",
    project: "/c/second.fwdata",
    vernacular,
  });

  it("names the languages the project brought", () => {
    expect(addedMessage(added("sw"), main)).toBe(
      "Vern: added second, for Swahili. Vern now uses it too.",
    );
    expect(addedMessage(added("sw", "de"), undefined)).toBe(
      "Vern: added second, for Swahili and German. Vern now uses it too.",
    );
  });

  it("says which of them the main project already checks", () => {
    expect(addedMessage(added("ta", "sw"), main)).toBe(
      "Vern: added second, for Tamil and Swahili. Vern now uses it too. " +
        "Your main project, tam, already checks Tamil, so second is not used for Tamil.",
    );
    // An exact tag goes to the project that has it, so nothing is said.
    expect(addedMessage(added("ta-IN"), { ...main, vernacular: ["sw"] })).not.toContain("main");
  });

  it("does not say Vern uses a project whose every language is already checked", () => {
    expect(addedMessage(added("ta"), main)).toBe(
      "Vern: added second, for Tamil. " +
        "Your main project, tam, already checks Tamil, so second is not used for Tamil.",
    );
  });

  it("says where text of the plain language goes when the project is for one region's form", () => {
    expect(addedMessage(added("sw-TZ"), { ...main, vernacular: ["sw"] })).toBe(
      "Vern: added second, for Swahili (Tanzania). Vern now uses it too. " +
        "Text marked only as Swahili still goes to your main project, tam.",
    );
    // With the main project on another form of the language it is the same answer of the router.
    expect(addedMessage(added("sw-TZ"), { ...main, vernacular: ["sw-KE"] })).toContain(
      "Text marked only as Swahili still goes to your main project",
    );
  });

  it("leaves audio and phonetic writing systems out", () => {
    expect(addedMessage(added("sw", "sw-Zxxx-x-audio", "sw-fonipa-x-etic"), main)).toBe(
      "Vern: added second, for Swahili. Vern now uses it too.",
    );
  });

  it("says so when the project has no vernacular language", () => {
    expect(addedMessage(added(), main)).toBe(
      "Vern: added second. It names no language of its own. Vern now uses it too.",
    );
  });
});
