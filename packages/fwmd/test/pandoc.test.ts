// The export read by real Pandoc (#333): every pointer resolves to the number the Guide gives its example. Skipped
// where Pandoc is not installed, unless VERN_REQUIRE_PANDOC is set (CI sets it).
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { exportExamples, numberExamples, parse } from "../src/index.ts";

const have = spawnSync("pandoc", ["--version"]).status === 0;
if (!have && process.env.VERN_REQUIRE_PANDOC)
  throw new Error("VERN_REQUIRE_PANDOC is set but pandoc is not installed");

const FM = "---\nfwmd: 1\nvernacular: seh\nanalysis: en\n---\n\n";
const G = (id: string) => `\`\`\`{.gloss #${id}}\n\\tx-seh  ndapalita\n\\ft-en   'x'\n\`\`\``;

describe.skipIf(!have)("the Pandoc export read by Pandoc", () => {
  const quoted = G("q")
    .split("\n")
    .map((l) => `> ${l}`)
    .join("\n");
  const inItem = G("li").split("\n").join("\n  ");
  const text = `${FM}Before: [(1)](#first), [(2)](#li), [(3)](#q), [(4)](#late).\n\n${G("first")}\n\n- Item:\n\n  ${inItem}\n\n${quoted}\n\n${G("late")}\n\nAfter: [(1)](#first), [(2)](#li), [(3)](#q), [(4)](#late).\n`;
  it("prints each pointer, before or after its example, as the Guide's number", () => {
    const doc = parse(text);
    const n = numberExamples(doc);
    const out = spawnSync("pandoc", ["-f", "markdown", "-t", "plain", "--wrap=none"], {
      input: exportExamples(doc),
      encoding: "utf8",
    });
    expect(out.status).toBe(0);
    const want = ["first", "li", "q", "late"].map((id) => `(${n.byId.get(id)})`).join(", ");
    expect(out.stdout).toContain(`Before: ${want}.`);
    expect(out.stdout).toContain(`After: ${want}.`);
  });
  it("prints a pointer to a group member as its number and letter, and ids Pandoc cannot use as numbers", () => {
    const t = `${FM}::: {.example #grp}\n\n${G("m1")}\n\n${G("m2")}\n\n:::\n\n${G("a.b")}\n\n${G("é1")}\n\nSee [(1b)](#m2), [(2)](#a.b), [(3)](#é1).\n`;
    const doc = parse(t);
    const n = numberExamples(doc);
    const out = spawnSync("pandoc", ["-f", "markdown", "-t", "plain", "--wrap=none"], {
      input: exportExamples(doc),
      encoding: "utf8",
    });
    expect(out.status).toBe(0);
    const want = ["m2", "a.b", "é1"].map((id) => `(${n.byId.get(id)})`).join(", ");
    expect(out.stdout).toContain(`See ${want}.`);
  });
});
