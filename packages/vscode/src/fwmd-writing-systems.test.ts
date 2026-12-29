import type { FwmdApi, WritingSystemProvider } from "@fwmd/editor/vscode-api";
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

function setup() {
  const state = {
    chosen: false,
    list: [ws("ta", { fontFamily: "Noto Sans Tamil" })],
    others: [] as WsInfo[][],
    names: [] as string[],
  };
  const seen = { registered: 0, changes: 0, disposed: 0, log: [] as string[] };
  let provider: WritingSystemProvider | undefined;
  const api: Pick<FwmdApi, "registerWritingSystems"> = {
    registerWritingSystems: (p) => {
      seen.registered++;
      provider = p;
      p.onDidChange?.(() => seen.changes++);
      return { dispose: () => void seen.disposed++ };
    },
  };
  const host: FwmdHost = {
    api,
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

  it("follows a project added and removed, and sends nothing without a chosen project", () => {
    const t = setup();
    t.state.chosen = true;
    t.link.update();
    t.state.others = [[ws("sw", { fontFamily: "Other" })]];
    t.link.update();
    expect(t.get()).toEqual({ ta: { font: "Noto Sans Tamil" }, sw: { font: "Other" } });
    t.state.others = [];
    t.link.update();
    expect(t.get()).toEqual({ ta: { font: "Noto Sans Tamil" } });
    expect(t.seen.changes).toBe(3);
    t.state.others = [[ws("sw", { fontFamily: "Other" })]];
    t.state.chosen = false;
    t.link.update();
    expect(t.get()).toBeUndefined();
  });
});

describe("FwmdWritingSystems", () => {
  it("registers in-process immediately and says when the project changes, is reloaded or is closed", () => {
    const t = setup();
    expect(t.seen.registered).toBe(1);
    expect(t.get()).toBeUndefined();
    t.state.chosen = true;
    t.link.update();
    t.link.update();
    expect(t.get()).toEqual({ ta: { font: "Noto Sans Tamil" } });
    expect(t.seen.changes).toBe(1);
    t.state.list = [ws("ar", { direction: "rtl" })];
    t.link.update();
    expect(t.get()).toEqual({ ar: { direction: "rtl" } });
    t.state.chosen = false;
    t.link.update();
    expect(t.get()).toBeUndefined();
    expect(t.seen.changes).toBe(3);
  });

  it("releases its registration when disposed", () => {
    const t = setup();
    t.state.chosen = true;
    t.link.update();
    t.link.dispose();
    expect(t.seen.disposed).toBe(1);
  });
});

describe("a tag two projects declare differently (#608)", () => {
  it("is logged once, naming both, and only then", () => {
    const t = setup();
    t.state.chosen = true;
    t.state.names = ["tam", "tam (two)", "swh"];
    t.state.others = [
      [ws("TA", { fontFamily: "Other" }), ws("en", { direction: "ltr" })],
      [ws("ta", { fontFamily: "Noto Sans Tamil" }), ws("en", { direction: "rtl" })],
    ];
    t.link.update();
    t.link.update();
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
