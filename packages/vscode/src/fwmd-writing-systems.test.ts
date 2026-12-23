import type { FwmdApi, WritingSystemProvider } from "@vern/extract/fwmd-api";
import type { WsInfo } from "@vern/fieldworks/types";
import { describe, expect, it } from "vitest";
import { type FwmdHost, FwmdWritingSystems, writingSystemMap } from "./fwmd-writing-systems.ts";

const ws = (id: string, more: Partial<WsInfo> = {}): WsInfo => ({
  id,
  kind: "vern",
  rtl: false,
  isDefault: false,
  ldml: "project",
  ...more,
});

function setup(extension: "good" | "absent" | "old" | "throws-on-activate" | "throws-on-register") {
  const state = {
    chosen: false,
    markdown: false,
    list: [ws("ta", { fontFamily: "Noto Sans Tamil" })],
    others: [] as WsInfo[][],
    names: [] as string[],
  };
  const seen = { activated: 0, changes: 0, disposed: 0, log: [] as string[] };
  let provider: WritingSystemProvider | undefined;
  let installed = extension !== "absent";
  const api: Pick<FwmdApi, "apiVersion" | "registerWritingSystems"> = {
    apiVersion: 1,
    registerWritingSystems: (p) => {
      if (extension === "throws-on-register") throw new Error("boom");
      provider = p;
      p.onDidChange?.(() => seen.changes++);
      return { dispose: () => void seen.disposed++ };
    },
  };
  const host: FwmdHost = {
    extension: () =>
      installed
        ? {
            activate: async () => {
              seen.activated++;
              if (extension === "throws-on-activate") throw new Error("boom");
              return extension === "old" ? {} : api;
            },
          }
        : undefined,
    markdownOpen: () => state.markdown,
    projectChosen: () => state.chosen,
    writingSystems: () => state.list,
    otherWritingSystems: () => state.others,
    projectNames: () => state.names,
    log: (line) => seen.log.push(line),
  };
  return {
    state,
    seen,
    link: new FwmdWritingSystems(host),
    get: () => provider?.getWritingSystems(),
    install: (on: boolean) => {
      installed = on;
    },
  };
}

describe("writingSystemMap", () => {
  it("sends only the font and direction the project declares", () => {
    expect(
      writingSystemMap([
        ws("ur", { rtl: true, direction: "rtl", fontFamily: "Awami Nastaliq" }),
        ws("ta", { direction: "ltr" }),
        ws("seh", { exemplar: ["a"] }),
        ws("xx", { ldml: "none" }),
      ]),
    ).toEqual({ ur: { font: "Awami Nastaliq", direction: "rtl" }, ta: { direction: "ltr" } });
  });

  it("sends no direction for a writing system whose LDML declares none", () => {
    expect(writingSystemMap([ws("ta", { fontFamily: "F" })])).toEqual({ ta: { font: "F" } });
  });
});

describe("the other grammar projects' writing systems (#567)", () => {
  it("merges them after the chosen project's, which wins for a tag both declare", () => {
    expect(
      writingSystemMap(
        [ws("ta", { fontFamily: "Chosen" }), ws("en")],
        [
          [ws("TA", { fontFamily: "Other", direction: "rtl" }), ws("en", { fontFamily: "Other" })],
          [ws("sw", { fontFamily: "Second" })],
          [ws("sw", { fontFamily: "Third" })],
        ],
      ),
    ).toEqual({ ta: { font: "Chosen" }, sw: { font: "Second" } });
  });

  it("follows a project added and removed, and sends nothing without a chosen project", async () => {
    const t = setup("good");
    t.state.chosen = true;
    t.state.markdown = true;
    await t.link.update();
    t.state.others = [[ws("sw", { fontFamily: "Other" })]];
    await t.link.update();
    expect(t.get()).toEqual({ ta: { font: "Noto Sans Tamil" }, sw: { font: "Other" } });
    t.state.others = [];
    await t.link.update();
    expect(t.get()).toEqual({ ta: { font: "Noto Sans Tamil" } });
    expect(t.seen.changes).toBe(2);
    t.state.others = [[ws("sw", { fontFamily: "Other" })]];
    t.state.chosen = false;
    await t.link.update();
    expect(t.get()).toBeUndefined();
  });
});

describe("FwmdWritingSystems", () => {
  it("wakes FWMD only with both a chosen project and a Markdown document", async () => {
    const t = setup("good");
    await t.link.update();
    t.state.chosen = true;
    await t.link.update();
    t.state.chosen = false;
    t.state.markdown = true;
    await t.link.update();
    expect(t.seen.activated).toBe(0);
    t.state.chosen = true;
    await Promise.all([t.link.update(), t.link.update()]);
    expect(t.seen.activated).toBe(1);
    expect(t.get()).toEqual({ ta: { font: "Noto Sans Tamil" } });
  });

  it("says when the project changes, is reloaded or is closed, and not otherwise", async () => {
    const t = setup("good");
    Object.assign(t.state, { chosen: true, markdown: true });
    await t.link.update();
    await t.link.update();
    expect(t.seen.changes).toBe(0);
    t.state.list = [ws("ar", { direction: "rtl" })];
    await t.link.update();
    expect(t.get()).toEqual({ ar: { direction: "rtl" } });
    t.state.chosen = false;
    await t.link.update();
    expect(t.get()).toBeUndefined();
    expect(t.seen.changes).toBe(2);
    expect(t.seen.activated).toBe(1);
  });

  it.each(["absent", "old", "throws-on-activate", "throws-on-register"] as const)(
    "carries on and logs once when FWMD is %s",
    async (kind) => {
      const t = setup(kind);
      Object.assign(t.state, { chosen: true, markdown: true });
      await t.link.update();
      await t.link.update();
      expect(t.seen.log).toHaveLength(1);
      expect(t.get()).toBeUndefined();
    },
  );

  it("connects to FWMD installed later, and lets go of one that is removed", async () => {
    const t = setup("good");
    t.install(false);
    Object.assign(t.state, { chosen: true, markdown: true });
    await t.link.update();
    t.install(true);
    await t.link.update();
    expect(t.get()).toBeDefined();
    t.state.markdown = false;
    t.install(false);
    await t.link.update();
    expect(t.seen.disposed).toBe(1);
  });

  it("releases its registration when disposed", async () => {
    const t = setup("good");
    Object.assign(t.state, { chosen: true, markdown: true });
    await t.link.update();
    t.link.dispose();
    expect(t.seen.disposed).toBe(1);
  });
});

describe("a tag two projects declare differently (#608)", () => {
  it("is logged once, naming both, and only then", async () => {
    const t = setup("good");
    t.state.chosen = true;
    t.state.names = ["tam", "tam (two)", "swh"];
    t.state.others = [
      [ws("TA", { fontFamily: "Other" }), ws("en", { direction: "ltr" })],
      [ws("ta", { fontFamily: "Noto Sans Tamil" }), ws("en", { direction: "rtl" })],
    ];
    await t.link.update();
    await t.link.update();
    expect(t.seen.log).toEqual([
      "FieldWorks Markdown draws TA as tam declares it; tam (two) declares another font or direction.",
      "FieldWorks Markdown draws en as tam (two) declares it; swh declares another font or direction.",
    ]);
  });
});
