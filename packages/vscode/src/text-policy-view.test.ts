import { FakeEngine, type TextPolicyOutcome } from "@vern/engine";
import { describe, expect, it } from "vitest";
import { infoRows, ruleRows, summaryLine } from "./text-policy-view.ts";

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
