import type { FwmdApi, WritingSystemProvider } from "@vern/extract/fwmd-api";
import type { WsInfo } from "@vern/fieldworks/types";
import { describe, expect, it } from "vitest";
import {
  type FwmdHost,
  FwmdWritingSystems,
  writingSystemClashes,
  writingSystemMap,
} from "./fwmd-writing-systems.ts";

const ws = (id: string, more: Partial<WsInfo> = {}): WsInfo => ({
  id,
  kind: "vern",
  rtl: false,
  isDefault: false,
  ldml: "project",
  ...more,
});

function setup(
  extension:
    | "good"
    | "absent"
    | "old"
    | "v1"
    | "v0"
    | "missing-version"
    | "throws-on-activate"
    | "throws-on-register",
) {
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
    apiVersion: 2,
    registerWritingSystems: (p) => {
      if (extension === "throws-on-register") throw new Error("boom");
      provider = p;
      p.onDidChange?.(() => seen.changes++);
      return { dispose: () => void seen.disposed++ };
    },
  };
  const returned = () => {
    switch (extension) {
      case "old":
        return {};
      case "v1":
        return { ...api, apiVersion: 1 };
      case "v0":
        return { ...api, apiVersion: 0 };
      case "missing-version":
        return { registerWritingSystems: api.registerWritingSystems };
      default:
        return api;
    }
  };
  const host: FwmdHost = {
    extension: () =>
      installed
        ? {
            activate: async () => {
              seen.activated++;
              if (extension === "throws-on-activate") throw new Error("boom");
              return returned();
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

  it.each([
    "absent",
    "old",
    "v0",
    "missing-version",
    "throws-on-activate",
    "throws-on-register",
  ] as const)("carries on and logs once when FWMD is %s", async (kind) => {
    const t = setup(kind);
    Object.assign(t.state, { chosen: true, markdown: true });
    await t.link.update();
    await t.link.update();
    expect(t.seen.log).toHaveLength(1);
    expect(t.get()).toBeUndefined();
  });

  it("connects to both FwmdApi 2 and FwmdApi 1", async () => {
    for (const kind of ["good", "v1"] as const) {
      const t = setup(kind);
      Object.assign(t.state, { chosen: true, markdown: true });
      await t.link.update();
      expect(t.seen.log).toEqual([]);
      expect(t.get()).toEqual({ ta: { font: "Noto Sans Tamil" } });
    }
  });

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

describe("implied-script and region tags (#684)", () => {
  it("keeps the chosen project's ta-Taml over another project's ta and logs the clash", () => {
    const chosen = [ws("ta-Taml", { fontFamily: "A" })];
    const other = [ws("ta", { fontFamily: "B" })];
    expect(writingSystemMap(chosen, [other])).toEqual({ "ta-Taml": { font: "A" } });
    expect(writingSystemClashes([chosen, other], ["chosen", "other"])).toEqual([
      "FieldWorks Markdown draws ta as chosen declares ta-Taml; other declares another font or direction.",
    ]);
  });

  it("keeps the chosen project's ta over another project's ta-Taml and logs the clash", () => {
    const chosen = [ws("ta", { fontFamily: "A" })];
    const other = [ws("ta-Taml", { fontFamily: "B" })];
    expect(writingSystemMap(chosen, [other])).toEqual({ ta: { font: "A" } });
    expect(writingSystemClashes([chosen, other], ["chosen", "other"])).toEqual([
      "FieldWorks Markdown draws ta-Taml as chosen declares ta; other declares another font or direction.",
    ]);
  });

  it("logs no clash when implied-script tags declare the same font and direction", () => {
    const chosen = [ws("ta-Taml", { fontFamily: "A" })];
    const other = [ws("ta", { fontFamily: "A", direction: "ltr" })];
    expect(writingSystemMap(chosen, [other])).toEqual({ "ta-Taml": { font: "A" } });
    expect(writingSystemClashes([chosen, other], ["chosen", "other"])).toEqual([]);
  });

  it("logs a clash when implied-script tags differ only in direction", () => {
    const chosen = [ws("ta-Taml", { fontFamily: "A" })];
    const other = [ws("ta", { fontFamily: "A", direction: "rtl" })];
    expect(writingSystemClashes([chosen, other], ["chosen", "other"])).toEqual([
      "FieldWorks Markdown draws ta as chosen declares ta-Taml; other declares another font or direction.",
    ]);
  });

  it("protects an earlier project's bare declaration from a later implied-script tag", () => {
    const chosen = [ws("ta-Taml")];
    const other = [ws("ta", { fontFamily: "B" })];
    expect(writingSystemMap(chosen, [other])).toEqual({});
    expect(writingSystemClashes([chosen, other], ["chosen", "other"])).toEqual([
      "FieldWorks Markdown draws ta as chosen declares ta-Taml; other declares another font or direction.",
    ]);
  });

  it("keeps distinct region tags instead of folding them under region-ignored matching", () => {
    const chosen = [ws("en-US", { fontFamily: "A" })];
    const other = [ws("en-GB", { fontFamily: "B" })];
    expect(writingSystemMap(chosen, [other])).toEqual({
      "en-US": { font: "A" },
      "en-GB": { font: "B" },
    });
    expect(writingSystemClashes([chosen, other], ["chosen", "other"])).toEqual([]);

    const plain = [ws("en", { fontFamily: "A" })];
    expect(writingSystemMap(plain, [other])).toEqual({
      en: { font: "A" },
      "en-GB": { font: "B" },
    });
    expect(writingSystemClashes([plain, other], ["plain", "other"])).toEqual([]);
  });

  it("keeps both ta and ta-Taml within the same project without self-clashing", () => {
    const chosen = [ws("ta", { fontFamily: "A" }), ws("ta-Taml", { fontFamily: "B" })];
    const sameOther = [ws("ta-Taml", { fontFamily: "B" })];
    const diffOther = [ws("ta-Taml", { fontFamily: "C" })];
    expect(writingSystemMap(chosen)).toEqual({
      ta: { font: "A" },
      "ta-Taml": { font: "B" },
    });
    expect(writingSystemClashes([chosen], ["chosen"])).toEqual([]);
    expect(writingSystemClashes([chosen, sameOther], ["chosen", "other"])).toEqual([]);
    expect(writingSystemClashes([chosen, diffOther], ["chosen", "other"])).toEqual([
      "FieldWorks Markdown draws ta-Taml as chosen declares it; other declares another font or direction.",
    ]);
  });
});
