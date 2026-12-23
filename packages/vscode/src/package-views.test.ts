import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(readFileSync(join(here, "..", "package.json"), "utf8")) as {
  extensionPack?: string[];
  extensionDependencies?: string[];
  contributes: {
    viewsContainers: { activitybar: { id: string; title: string; icon: string }[] };
    views: Record<string, { id: string; name: string; type?: string }[]>;
    commands: { command: string }[];
    menus: Record<string, { command: string; when?: string }[]>;
  };
};
const c = pkg.contributes;

// A pack member can be removed and vern still runs; a dependency could not (#573).
describe("installing vern also installs FieldWorks Markdown (#573)", () => {
  it("names it in the extension pack, not as a dependency", () => {
    expect(pkg.extensionPack).toEqual(["johnml1135.fwmd"]);
    expect(pkg.extensionDependencies).toBeUndefined();
  });
});

describe("the Vern sidebar contribution (#135)", () => {
  it("is one activity-bar container with Search, Words, the Root finder, and Build a Word, in that order", () => {
    expect(c.viewsContainers.activitybar.map((x) => x.id)).toEqual(["vern"]);
    expect(c.views.vern?.map((v) => [v.id, v.type ?? "tree"])).toEqual([
      ["vern.searchView", "webview"],
      ["vern.words", "tree"],
      ["vern.rootFinder", "webview"],
      ["vern.buildWord", "webview"],
    ]);
  });

  it("keeps nothing in the Explorer and keeps no editor panel for search", () => {
    expect(c.views.explorer).toBeUndefined();
    const allViews = Object.values(c.views).flat();
    expect(allViews.some((v) => v.id === "vern.search")).toBe(false);
    // The panel type is gone from the code too: no alias.
    const search = readFileSync(join(here, "features", "search.ts"), "utf8");
    expect(search).not.toContain("createWebviewPanel");
    expect(search).not.toContain('"vern.search"');
  });

  it("registers every contributed view in code", () => {
    const code = [
      readFileSync(join(here, "features", "search.ts"), "utf8"),
      readFileSync(join(here, "features", "words.ts"), "utf8"),
      readFileSync(join(here, "features", "root-finder.ts"), "utf8"),
      readFileSync(join(here, "features", "build-word.ts"), "utf8"),
    ].join("\n");
    expect(code).toContain("registerWebviewViewProvider(SEARCH_VIEW");
    expect(code).toContain('SEARCH_VIEW = "vern.searchView"');
    expect(code).toContain('WORDS_VIEW = "vern.words"');
    expect(code).toContain("createTreeView<Node>(WORDS_VIEW");
    expect(code).toContain("registerWebviewViewProvider(ROOT_FINDER_VIEW");
    expect(code).toContain('ROOT_FINDER_VIEW = "vern.rootFinder"');
    expect(code).toContain("registerWebviewViewProvider(BUILD_WORD_VIEW");
    expect(code).toContain('BUILD_WORD_VIEW = "vern.buildWord"');
  });

  it("declares every command the Words view's menus and code use", () => {
    const declared = new Set(c.commands.map((x) => x.command));
    for (const m of Object.values(c.menus).flat())
      expect(declared.has(m.command) || m.command.startsWith("vern.")).toBe(true);
    for (const id of [
      "vern.words.filter",
      "vern.words.clearFilter",
      "vern.words.language",
      "vern.words.copyReason",
      "vern.words.refresh",
      "vern.words.open",
      "vern.words.reveal",
      "vern.words.addWord",
      "vern.words.ignoreWord",
      "vern.words.addRoot",
      "vern.words.editPolicyRule",
      "vern.words.fixScript",
    ])
      expect(declared.has(id), id).toBe(true);
    const words = readFileSync(join(here, "features", "words.ts"), "utf8");
    for (const id of declared)
      if (id.startsWith("vern.words.")) expect(words, id).toContain(`"${id}"`);
  });

  it("offers the word report (#25) as a Words title-bar action and an Explorer item, and registers it in code", () => {
    expect(c.commands.some((x) => x.command === "vern.wordReport")).toBe(true);
    expect(
      c.menus["view/title"]?.some(
        (m) => m.command === "vern.wordReport" && m.when === "view == vern.words",
      ),
    ).toBe(true);
    expect(c.menus["explorer/context"]?.some((m) => m.command === "vern.wordReport")).toBe(true);
    expect(readFileSync(join(here, "features", "word-report.ts"), "utf8")).toContain(
      '"vern.wordReport"',
    );
  });

  // FieldWorks Markdown's README names the clause (#569); vern adds its own project condition.
  it("offers Show Analysis in the Rich editor's context menu, and only with a project chosen", () => {
    expect(c.menus["webview/context"]).toEqual([
      {
        command: "vern.showAnalysis",
        when: "webviewId =~ /^fwmd\\.liveEditor/ && webviewSection == 'fwmdEditor' && vern.projectChosen",
      },
    ]);
  });

  it("points the container at an icon that ships", () => {
    const icon = c.viewsContainers.activitybar[0]?.icon ?? "";
    expect(readFileSync(join(here, "..", icon), "utf8")).toContain("<svg");
  });
});

describe("adding and removing a FieldWorks project (#607)", () => {
  it("has both commands, and offers Remove only while there is something to remove", () => {
    expect(c.commands).toContainEqual({
      command: "vern.addProject",
      title: "Vern: Add Another FieldWorks Project",
    });
    expect(c.commands).toContainEqual({
      command: "vern.removeProject",
      title: "Vern: Remove a FieldWorks Project",
    });
    expect(c.menus.commandPalette).toContainEqual({
      command: "vern.removeProject",
      when: "vern.hasAddedProjects",
    });
  });
});

describe("Vern: Open Refused File (#602)", () => {
  it("is in the Command Palette only while a file is refused", () => {
    expect(c.commands).toContainEqual({
      command: "vern.openRefusedFile",
      title: "Vern: Open Refused File",
    });
    expect(c.menus.commandPalette).toContainEqual({
      command: "vern.openRefusedFile",
      when: "vern.hasRefusedFile",
    });
  });
});
