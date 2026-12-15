// #333: the examples exported as Pandoc example lists, with the pointers to them.
import { describe, expect, it } from "vitest";
import { exportExamples, parse } from "../src/index.ts";

const FM = "---\nfwmd: 1\nvernacular: seh\nanalysis: en\n---\n\n";
const NOFW = (t: string) => t.replace("fwmd: 1\n", "");
const G = (id: string) =>
  `\`\`\`{.gloss #${id}}\n\\tx-seh  ndapalita\n\\ft-en   'I bought (it).'\n\`\`\``;

describe("exportExamples", () => {
  it("writes a gloss as an example item and a pointer to it as (@id)", () => {
    const t = `${FM}See [(1)](#one) and [(2)](#two).\n\n${G("one")}\n\nText.\n\n${G("two")}\n`;
    const out = exportExamples(parse(t));
    expect(out).toBe(
      `${NOFW(FM)}See (@one) and (@two).\n\n(@one)\n\n    ${G("one").split("\n").join("\n    ")}\n\nText.\n\n(@two)\n\n    ${G("two").split("\n").join("\n    ")}\n`,
    );
  });
  it("writes a group as one item holding its lettered members, and a pointer to a member as its number", () => {
    const t = `${FM}::: {.example #grp}\n\n${G("a1")}\n\n${G("b1")}\n\n:::\n\nSee [(1b)](#b1).\n`;
    const out = exportExamples(parse(t));
    expect(out).toContain("(@grp)\n\n    a.\n\n    ```{.gloss #a1}");
    expect(out).toContain("    b.\n\n    ```{.gloss #b1}");
    expect(out).toContain("See (1b).");
  });
  it("writes a gloss in a list item as an example item inside it, so the numbers stay the Guide's", () => {
    const g = G("in").split("\n").join("\n  ");
    const t = `${FM}- An item:\n\n  ${g}\n\n${G("top")}\n\nSee [(2)](#top).\n`;
    const out = exportExamples(parse(t));
    expect(out).toContain("  (@in)\n\n      ```{.gloss #in}\n      \\tx-seh  ndapalita");
    expect(out).toContain("(@top)\n\n    ```{.gloss #top}");
    expect(out).toContain("See (@top).");
  });
  it("drops the fwmd key so the export is not read as a Guide, and keeps the rest of the front matter", () => {
    const out = exportExamples(parse(`${FM}${G("one")}\n`));
    expect(out.startsWith("---\nvernacular: seh\nanalysis: en\n---\n")).toBe(true);
    expect(out).not.toMatch(/^fwmd:/m);
    expect(parse(out).frontMatter?.fwmd).not.toBe(1);
  });
  it("leaves an invalid gloss and a document with no example as they are, but for the fwmd key", () => {
    const bad = `${FM}\`\`\`{.gloss #x}\n\\tx-seh  a b\n\\xx-en   c\n\`\`\`\n`;
    expect(exportExamples(parse(bad))).toBe(NOFW(bad));
    const plain = `${FM}Just text.\n`;
    expect(exportExamples(parse(plain))).toBe(NOFW(plain));
  });
  it("numbers the same as the Guide view when every example is at the top", () => {
    const t = `${FM}${G("a")}\n\n${G("b")}\n\n${G("c")}\n`;
    const out = exportExamples(parse(t));
    expect([...out.matchAll(/^\(@(\w+)\)$/gm)].map((m) => m[1])).toEqual(["a", "b", "c"]);
  });
});
