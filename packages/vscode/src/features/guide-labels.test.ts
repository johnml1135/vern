import { exportExamples, numberExamples, parse } from "@vern/fwmd";
import { describe, expect, it } from "vitest";
import { glossLabelLines } from "./guide-labels.ts";

const G = (id: string) => `\`\`\`{.gloss #${id}}\n\\tx-seh  ndapalita\n\\ft-en   'x'\n\`\`\``;
const BAD = "```{.gloss #bad}\n\\tx-seh  a b\n\\xx-en   c\n```";
const fm = "---\nfwmd: 1\nvernacular: seh\nanalysis: en\n---\n\n";

describe("the gloss numbers the live editor draws (#330, #264)", () => {
  it("numbers the fences in order, skips an invalid gloss, letters a group's members, and names each fence's line", () => {
    const indent = (g: string, p: string) => g.split("\n").join(`\n${p}`);
    const quoted = G("c")
      .split("\n")
      .map((l) => `> ${l}`)
      .join("\n");
    const doc = `${fm}${G("a")}\n\n${BAD}\n\n- Item:\n\n  ${indent(G("b"), "  ")}\n\n${quoted}\n\n::: {.example #grp}\n\n${G("m1")}\n\n${G("m2")}\n\n:::\n\n${G("d")}\n`;
    const got = glossLabelLines(parse(doc), doc);
    expect(got.map((g) => g.label)).toEqual(["1", "2", "3", "4a", "4b", "5"]);
    // Each line is the line its fence opens on (the quoted one starts after its "> ").
    const lines = doc.split("\n");
    for (const g of got) expect(lines[g.line]).toMatch(/`{3}\{\.gloss/);
    // The Guide view's numbering (by id) and the Pandoc export agree with the live numbers.
    const preview = numberExamples(parse(doc));
    expect(["a", "b", "c", "grp", "m1", "m2", "d"].map((id) => preview.byId.get(id))).toEqual([
      "1",
      "2",
      "3",
      "4",
      "4a",
      "4b",
      "5",
    ]);
    const items = [...exportExamples(parse(doc)).matchAll(/^[ >]*\(@(\w+)\)$/gm)].map((m) => m[1]);
    expect(items).toEqual(["a", "b", "c", "grp", "d"]);
  });
  it("is linear in the text: 5 MB of fences are labelled well under a second", () => {
    const doc = `${fm}${Array.from({ length: 30_000 }, (_, i) => `${G(`g${i}`)}\n\ntext ${i}\n`).join("\n")}`;
    const read = parse(doc);
    const t0 = performance.now();
    const got = glossLabelLines(read, doc);
    expect(got).toHaveLength(30_000);
    expect(performance.now() - t0).toBeLessThan(1000);
  }, 60_000);
});
