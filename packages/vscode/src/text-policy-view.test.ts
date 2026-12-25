import { FakeEngine, parseListDeltas, type TextPolicyOutcome } from "@vern/engine";
import { describe, expect, it } from "vitest";
import {
  equivalenceText,
  fileListRows,
  fileRuleRows,
  fileSummaryLine,
  infoRows,
  listMenu,
  listPlaceholder,
  listRowDescription,
  listRows,
  moveItem,
  ruleRows,
  summaryLine,
} from "./text-policy-view.ts";

async function outcome(document?: string): Promise<TextPolicyOutcome> {
  const e = new FakeEngine({ known: [], analyses: {} });
  await e.loadProject("/p");
  const r = await e.textPolicy(document === undefined ? {} : { mode: "set", document });
  if (!r.ok) throw new Error(r.error.message);
  return r.value;
}

describe("text policy view", () => {
  it("lists the eleven switches with their value and where it comes from", async () => {
    const rows = ruleRows(
      await outcome(
        'format = "pangloss-text-policy/v1"\n[non_word_rules]\nurls = true\nemails = false\n',
      ),
    );
    expect(rows.map((r) => r.key)).toEqual([
      "allCaps",
      "camelCase",
      "digitMixed",
      "emails",
      "emojiMixed",
      "hashtags",
      "mentions",
      "noLetter",
      "pathsAndDates",
      "snakeCase",
      "urls",
    ]);
    expect(rows.find((r) => r.key === "urls")).toMatchObject({
      on: true,
      origin: "workspace",
      description: "on · from this workspace's file",
    });
    expect(rows.find((r) => r.key === "emails")).toMatchObject({
      on: false,
      origin: "workspace",
      description: "off · from this workspace's file",
    });
    expect(rows.find((r) => r.key === "mentions")).toMatchObject({
      on: false,
      origin: "default",
      description: "off · from PanGloss's default",
    });
  });

  it("shows the parts it does not edit and a summary", async () => {
    const o = await outcome();
    expect(infoRows(o)).toContainEqual({ label: "Unicode form", value: "nfc", origin: "default" });
    expect(summaryLine(o, "swh")).toBe(
      "Text policy for swh: no workspace file (PanGloss's defaults).",
    );
    const set = await outcome(
      'format = "pangloss-text-policy/v1"\n[non_word_rules]\nurls = true\n',
    );
    expect(summaryLine(set, "swh")).toContain(".pangloss/text-policy.swh.toml is in force");
  });
});

describe("fileRuleRows (a language PanGloss does not hold in this session)", () => {
  it("shows what the file sets, and says 'not set in this file' for the rest without a value", () => {
    const rows = fileRuleRows({ urls: true, emails: false });
    expect(rows).toHaveLength(11);
    expect(rows.find((r) => r.key === "urls")?.description).toBe("on · set in this file");
    expect(rows.find((r) => r.key === "emails")?.description).toBe("off · set in this file");
    const unset = rows.filter((r) => r.unset);
    expect(unset).toHaveLength(9);
    expect(unset.every((r) => r.description === "not set in this file" && !r.on)).toBe(true);
  });

  it("says whether the file exists, and that PanGloss applies it once it has a session", () => {
    expect(fileSummaryLine("ngq", false)).toContain("no file yet");
    expect(fileSummaryLine("ngq", true)).toContain(".pangloss/text-policy.ngq.toml");
    expect(fileSummaryLine("ngq", true)).toContain("once it has a session for ngq");
  });
});

describe("list rows", () => {
  it("shows the effective lists with where each comes from, and leaves them out of the read-only rows", async () => {
    const o = await outcome();
    expect(infoRows(o).map((r) => r.label)).toEqual([
      "Language",
      "Unicode form",
      "Capital letters",
    ]);
    const rows = listRows(o, parseListDeltas(undefined));
    expect(rows.map((r) => [r.label, r.value])).toEqual([
      ["Word-joining characters", "none"],
      ["Equivalent spellings", "0 rules"],
      ["Other languages mixed in", "none"],
    ]);
    expect(listRowDescription(rows[0] as never)).toBe("none · from PanGloss's default");
  });

  it("shows what a language PanGloss does not hold gets from its file, marks full lists, and marks uneditable lists by hand", () => {
    const rows = fileListRows(
      parseListDeltas(
        'format = "pangloss-text-policy/v1"\n[segmentation.joiners]\nadd = ["\'"]\nremove = ["-"]\n\n[contact_languages]\nordered = ["en", "ta"]\n\n[normalization]\nequivalences = { add = [] }\n',
      ),
    );
    expect(rows[0]?.value).toBe("adds ' · removes -");
    expect(rows[1]?.byHand).toBe(true);
    expect(listRowDescription(rows[1] as never)).toContain("written by hand");
    expect(rows[2]?.value).toBe("en ta");
    expect(rows[2]?.fullList).toBe(true);
    expect(listRowDescription(rows[2] as never)).toBe("en ta · full list in this file");
  });
});

describe("listMenu", () => {
  const none = { add: [], remove: [] };

  it("offers add, each value of the list to take out, and a reset only when the file changes the list", () => {
    const menu = listMenu("joiners", { add: ["'"], remove: ["-"] }, ["'", "."]);
    expect(menu.map((m) => [m.label, m.action])).toEqual([
      ["$(arrow-left) Back to the text policy", "back"],
      ["$(add) Add a word-joining character…", "add"],
      ["$(close) '", "edit"],
      ["$(close) .", "edit"],
      ["$(circle-slash) -", "edit"],
      ["$(discard) Use the list from before", "edit"],
    ]);
    expect(menu[2]?.description).toContain("added in this file");
    expect(menu[3]?.description).toContain("from before");
    expect(menu[2]?.edit).toEqual({ list: "joiners", op: "remove", value: "'" });
    expect(menu[4]?.edit).toEqual({ list: "joiners", op: "add", value: "-" });
    expect(listMenu("joiners", none, []).some((m) => m.label.includes("Use the list"))).toBe(false);
  });

  it("without PanGloss's list (another language) lists the file's own changes and a way to type a removal", () => {
    const menu = listMenu("contactLanguages", { add: ["en"], remove: [] }, undefined);
    expect(menu.map((m) => m.action)).toEqual(["back", "add", "edit", "drop", "edit"]);
  });

  it("names a rule as id, spelling, replacement and note, removes it by id, and offers an Edit button (#552)", () => {
    const rule = { id: "saltillo", from: "ʼ", to: "'", note: "glottal" };
    expect(equivalenceText(rule)).toBe("saltillo: ʼ → ' (glottal)");
    const menu = listMenu("equivalences", none, [], [rule]);
    expect(menu[2]?.edit).toEqual({ list: "equivalences", op: "remove", id: "saltillo" });
    expect(menu[2]?.buttons).toEqual([
      {
        icon: "edit",
        tooltip: "Edit equivalent spelling",
        action: "editRule",
        rule,
      },
    ]);
  });

  it("adds Move Up / Move Down buttons with boundary clamping and replace-form notice on contactLanguages (#551)", () => {
    expect(moveItem(["en", "ta", "fr"], 0, -1)).toBeUndefined();
    expect(moveItem(["en", "ta", "fr"], 2, 1)).toBeUndefined();
    expect(moveItem(["en", "ta", "fr"], 0, 1)).toEqual(["ta", "en", "fr"]);
    expect(moveItem(["en", "ta", "fr"], 1, -1)).toEqual(["ta", "en", "fr"]);
    expect(moveItem(["en"], 0, 1)).toBeUndefined();

    // From effective list while file has delta form: button tooltips say it replaces the pack's list.
    const deltaMenu = listMenu("contactLanguages", none, ["en", "ta", "fr"]);
    expect(deltaMenu[2]?.buttons?.map((b) => [b.icon, b.tooltip])).toEqual([
      ["arrow-down", "Move down (replaces the pack's list)"],
    ]);
    expect(deltaMenu[2]?.buttons?.[0]?.edit).toEqual({
      list: "contactLanguages",
      op: "replace",
      values: ["ta", "en", "fr"],
    });
    expect(deltaMenu[3]?.buttons?.map((b) => b.icon)).toEqual(["arrow-up", "arrow-down"]);
    expect(deltaMenu[4]?.buttons?.map((b) => [b.icon, b.tooltip])).toEqual([
      ["arrow-up", "Move up (replaces the pack's list)"],
    ]);
    expect(listPlaceholder("contactLanguages", "ta", none, ["en", "ta"])).toContain(
      "replaces the pack's list",
    );

    // Single item: no move buttons.
    expect(listMenu("contactLanguages", none, ["en"])[2]?.buttons).toBeUndefined();

    // Full-list / replace form without effective list (another language): still shows items, arrows, and reset, and hides drop prompt (#551, #553).
    const fullDelta = { add: [], remove: [], replace: ["en", "ta"], form: "array" as const };
    const fullMenu = listMenu("contactLanguages", fullDelta, undefined);
    expect(fullMenu.map((m) => m.action)).toEqual(["back", "add", "edit", "edit", "edit"]);
    expect(fullMenu[2]?.buttons?.[0]?.tooltip).toBe("Move down");
    expect(fullMenu[3]?.buttons?.[0]?.tooltip).toBe("Move up");
    expect(fullMenu[4]?.edit).toEqual({ list: "contactLanguages", op: "reset" });
    expect(listPlaceholder("contactLanguages", "ngq", fullDelta, undefined)).toContain(
      "full list (replaces the pack's list)",
    );
  });
});
