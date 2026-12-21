import { FakeEngine, parseListDeltas, type TextPolicyOutcome } from "@vern/engine";
import { describe, expect, it } from "vitest";
import {
  equivalenceText,
  fileListRows,
  fileRuleRows,
  fileSummaryLine,
  infoRows,
  listMenu,
  listRowDescription,
  listRows,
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

  it("says what a language PanGloss does not hold gets from its file, and marks a list written by hand", () => {
    const rows = fileListRows(
      parseListDeltas(
        'format = "pangloss-text-policy/v1"\n[segmentation.joiners]\nadd = ["\'"]\nremove = ["-"]\n\n[contact_languages]\nordered = ["en"]\n',
      ),
    );
    expect(rows[0]?.value).toBe("adds ' · removes -");
    expect(rows[1]?.value).toBe("not set in this file");
    expect(rows[2]?.byHand).toBe(true);
    expect(listRowDescription(rows[2] as never)).toContain("written by hand");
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

  it("names a rule as id, spelling, replacement and note, and removes it by id", () => {
    const rule = { id: "saltillo", from: "ʼ", to: "'", note: "glottal" };
    expect(equivalenceText(rule)).toBe("saltillo: ʼ → ' (glottal)");
    const menu = listMenu("equivalences", none, [], [rule]);
    expect(menu[2]?.edit).toEqual({ list: "equivalences", op: "remove", id: "saltillo" });
  });
});
