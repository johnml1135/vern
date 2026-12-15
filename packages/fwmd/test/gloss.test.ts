// FWMD L2: the gloss fence, example groups and numbering (#317), read against the vendored l2 fixtures
// (fwmd-fixtures/VENDORED.md). Spec: spec/fwmd.md, "L2. Gloss", rules R-L2-1 to R-L2-11.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  alignGloss,
  type Block,
  type ExampleBlock,
  type FwmdDocument,
  type GlossBlock,
  glossBlocks,
  glossWords,
  type ListBlock,
  numberExamples,
  parse,
  serialize,
} from "../src/index.ts";

const dir = join(dirname(fileURLToPath(import.meta.url)), "fwmd-fixtures");
const input = (name: string) => readFileSync(join(dir, name, "input.md"), "utf8");
const glosses = (doc: FwmdDocument): GlossBlock[] =>
  doc.blocks.flatMap((b: Block) =>
    b.kind === "gloss"
      ? [b]
      : b.kind === "example"
        ? b.children.filter((c): c is GlossBlock => c.kind === "gloss")
        : [],
  );
const FM = "---\nfwmd: 1\nvernacular: seh\nanalysis: en\n---\n\n";

describe("the gloss fence is a block with tier lines (R-L2-1, R-L2-3)", () => {
  it("l2-gloss-basic: id, tiers with their tags, and no finding", () => {
    const doc = parse(input("l2-gloss-basic"));
    expect(doc.findings).toEqual([]);
    expect(doc.blocks).toHaveLength(1);
    const g = doc.blocks[0] as GlossBlock;
    expect(g).toMatchObject({ kind: "gloss", id: "ex-palit" });
    expect(g.lines.map((l) => [l.marker, l.tag, l.text])).toEqual([
      ["tx", "seh", "ndapalita"],
      ["mb", "seh", "nda-  pa-   lit  -a"],
      ["ge", "en", "1SG-  PST-  buy  -FV"],
      ["ft", "en", "'I bought (it).'"],
    ]);
  });
  it("l2-gloss-tiers: ps, lt and nt are tiers too", () => {
    const g = glosses(parse(input("l2-gloss-tiers")))[0] as GlossBlock;
    expect(g.lines.map((l) => l.marker)).toEqual(["tx", "mb", "ge", "ps", "lt", "ft", "nt"]);
  });
  it("l2-gloss-default-lang: a tier with no suffix has no tag of its own", () => {
    const doc = parse(input("l2-gloss-default-lang"));
    const g = glosses(doc)[0] as GlossBlock;
    expect(g.lines.map((l) => l.tag)).toEqual([undefined, undefined, "en", undefined]);
    expect(doc.findings).toEqual([]);
  });
  it("a gloss fence is no longer 'code has no counterpart'", () => {
    const doc = parse(input("l2-gloss-basic"));
    expect(doc.findings.map((f) => f.id)).not.toContain("fwmd.syntax.unsupported-markup");
  });
});

describe("alignment (R-L2-4)", () => {
  it("`nda-pa-lit-a` and `nda- pa- lit -a` are one word of four morphemes", () => {
    expect(glossWords("nda-pa-lit-a")).toHaveLength(1);
    expect(glossWords("nda-pa-lit-a")[0]).toHaveLength(4);
    expect(glossWords("nda-  pa-   lit  -a")).toHaveLength(1);
    expect(glossWords("nda-  pa-   lit  -a")[0]).toHaveLength(4);
    expect(glossWords("nda-pa-lit-a mw-ana").map((w) => w.length)).toEqual([4, 2]);
  });
  it("l2-gloss-multiword: two words, each with its morphemes in tx, mb, ge", () => {
    const g = glosses(parse(input("l2-gloss-multiword")))[0] as GlossBlock;
    const a = alignGloss(g);
    expect(a?.words.map((w) => w.text)).toEqual(["ndapalita", "mwana"]);
    expect(a?.words.map((w) => w.morphs.map((m) => m.ge))).toEqual([
      ["1SG-", "PST-", "buy-", "FV"],
      ["CL1-", "child"],
    ]);
  });
  it("l2-gloss-tiers: ps is morpheme-level, one cell per morpheme", () => {
    const g = glosses(parse(input("l2-gloss-tiers")))[0] as GlossBlock;
    expect(alignGloss(g)?.words[0]?.morphs.map((m) => m.ps)).toEqual(["1SG-", "PST-", "V", "-FV"]);
  });
  it("l2-gloss-no-morphemes: tx words only", () => {
    const g = glosses(parse(input("l2-gloss-no-morphemes")))[0] as GlossBlock;
    const a = alignGloss(g);
    expect(a?.words.map((w) => [w.text, w.morphs.length])).toEqual([
      ["ndapalita", 0],
      ["mwana", 0],
    ]);
  });
  it("a misaligned gloss has no alignment (R-L2-5)", () => {
    const g = glosses(parse(input("l2-check-gloss-misaligned")))[0] as GlossBlock;
    expect(alignGloss(g)).toBeNull();
  });
  it("ps with another morpheme count than mb is misaligned on the ps line", () => {
    const doc = parse(input("l2-check-gloss-ps-misaligned"));
    expect(
      doc.findings.map((f) => [f.id, f.range.start.line + 1, f.range.start.character + 1]),
    ).toEqual([["fwmd.gloss.misaligned", 11, 0 + 1]]);
  });
});

describe("example groups and numbering (R-L2-7, R-L2-8, R-L2-10)", () => {
  it("l2-example-group: a div .example holds three gloss members", () => {
    const doc = parse(input("l2-example-group"));
    expect(doc.findings).toEqual([]);
    const kinds = doc.blocks.map((b) => b.kind);
    expect(kinds.slice(0, 2)).toEqual(["gloss", "example"]);
    const ex = doc.blocks[1] as ExampleBlock;
    expect(ex.id).toBe("ex-group");
    expect(ex.children.map((c) => c.kind)).toEqual(["gloss", "gloss", "gloss"]);
    expect(ex.children.map((c) => (c as GlossBlock).id)).toEqual(["ex-a", "ex-b", undefined]);
  });
  it("numbers examples from 1 and letters the members of a group", () => {
    const n = numberExamples(parse(input("l2-example-group")));
    expect(Object.fromEntries(n.byId)).toEqual({
      "ex-single": "1",
      "ex-group": "2",
      "ex-a": "2a",
      "ex-b": "2b",
    });
    expect(n.blocks).toEqual(["1", "2"]);
    expect(n.members[1]).toEqual(["a", "b", "c"]);
  });
  it("an invalid gloss takes no number and the next valid one takes its place", () => {
    const doc = parse(input("l2-check-gloss-invalid-no-number"));
    expect(Object.fromEntries(numberExamples(doc).byId)).toEqual({ "ex-ok": "1" });
    expect(doc.findings.map((f) => f.id)).toEqual(["fwmd.gloss.misaligned"]);
  });
  it("an invalid member takes no letter; a link to the next member is (1a)", () => {
    const doc = parse(input("l2-check-example-invalid-member"));
    expect(Object.fromEntries(numberExamples(doc).byId)).toEqual({
      "ex-group": "1",
      "ex-good": "1a",
    });
    expect(doc.findings.map((f) => f.id)).toEqual(["fwmd.gloss.misaligned"]);
  });
  it("a group with no valid member takes no number, and a group with no gloss is empty", () => {
    expect(numberExamples(parse(input("l2-check-example-empty"))).byId.size).toBe(0);
  });
  it("members are lettered a to z, then aa", () => {
    const members = Array.from({ length: 28 }, (_, i) => `\`\`\`{.gloss}\n\\tx-seh  w${i}\n\`\`\``);
    const doc = parse(`${FM}::: {.example #g}\n\n${members.join("\n\n")}\n\n:::\n`);
    const letters = numberExamples(doc).members[0] ?? [];
    expect([letters[0], letters[25], letters[26], letters[27]]).toEqual(["a", "z", "aa", "ab"]);
  });
});

describe("a gloss fence in a list item (#331)", () => {
  const t = `${FM}1. First item.\n\n2. Second item:\n\n   \`\`\`{.gloss #in-item}\n   \\tx-seh  ndapalita\n   \\ft-en   'I bought (it).'\n   \`\`\`\n\n\`\`\`{.gloss #after}\n\\tx-seh  ndapalita\n\\ft-en   'again'\n\`\`\`\n`;
  it("is read into the item, not reported as unsupported markup", () => {
    const doc = parse(t);
    expect(doc.findings.map((f) => f.id)).not.toContain("fwmd.syntax.unsupported-markup");
    const list = doc.blocks[0] as ListBlock;
    expect(list.items[1]?.glosses?.[0]?.id).toBe("in-item");
  });
  it("is numbered in document order with the glosses around it", () => {
    const n = numberExamples(parse(t));
    expect([...n.byId]).toEqual([
      ["in-item", "1"],
      ["after", "2"],
    ]);
  });
  it("is read when the fence is the first child of the item (no text of its own)", () => {
    const doc = parse(
      `${FM}- \`\`\`{.gloss #first}\n  \\tx-seh  ndapalita\n  \\ft-en   'x'\n  \`\`\`\n`,
    );
    expect(doc.findings.map((f) => f.id)).not.toContain("fwmd.syntax.unsupported-markup");
    expect((doc.blocks[0] as ListBlock).items[0]?.glosses?.[0]?.id).toBe("first");
  });
  it("is found by glossBlocks with its item", () => {
    const found = glossBlocks(parse(t));
    expect(found.map((g) => g.item)).toEqual([{ item: 1, gloss: 0 }, undefined]);
  });
  it("is kept when the list is rewritten", () => {
    const doc = parse(t);
    (doc.blocks[0] as ListBlock).items[0]?.runs.push({ ws: "en", text: " More." });
    const out = serialize(doc);
    expect(out).toContain("   ```{.gloss #in-item}\n   \\tx-seh  ndapalita");
    expect(parse(out).findings.map((f) => f.id)).not.toContain("fwmd.syntax.unsupported-markup");
    expect(glossBlocks(parse(out)).length).toBe(2);
  });
});

describe("what is written (R-L2-5, R-L2-6) and the old syntax", () => {
  it("every l2 fixture comes back byte for byte", () => {
    for (const n of [
      "l2-gloss-basic",
      "l2-gloss-tiers",
      "l2-gloss-rtl",
      "l2-example-group",
      "l2-check-gloss-bad-line",
      "l2-check-gloss-in-blockquote",
      "l2-check-gloss-in-list-item",
      "l2-check-gloss-misaligned",
    ]) {
      const t = input(n);
      expect(serialize(parse(t)), n).toBe(t);
    }
  });
  it("editing one tier rewrites only that gloss, keeping the author's spacing and the other blocks", () => {
    const t = input("l2-example-group");
    const doc = parse(t);
    const ex = doc.blocks[1] as ExampleBlock;
    const a = ex.children[0] as GlossBlock;
    const ft = a.lines.find((l) => l.marker === "ft");
    if (ft) ft.text = "'I bought it.'";
    expect(serialize(doc)).toBe(t.replace("'I bought (it).'", "'I bought it.'"));
  });
  it("a gloss added to the model is written as a fence with its id and tiers", () => {
    const doc = parse(`${FM}Text.\n`);
    doc.blocks.push({
      kind: "gloss",
      id: "ex-new",
      lines: [
        { marker: "tx", tag: "seh", text: "mwana" },
        { marker: "ft", tag: "en", text: "'child'" },
      ],
    });
    expect(serialize(doc)).toBe(
      `${FM}Text.\n\n\`\`\`{.gloss #ex-new}\n\\tx-seh  mwana\n\\ft-en   'child'\n\`\`\`\n`,
    );
  });
  it("{.interlinear} has no alias: it is reported, kept as written and never converted", () => {
    const t = `${FM}::: {.interlinear}\nword: a b\nmorphemes: a b\ngloss: X Y\n:::\n`;
    const doc = parse(t);
    expect(doc.findings.map((f) => f.id)).toContain("vern.interlinear.removed");
    expect(doc.blocks.some((b) => b.kind === "gloss")).toBe(false);
    expect(serialize(doc)).toBe(t);
    expect(serialize(doc, { canonical: true })).toContain("{.interlinear}");
  });
  it("the finding says what to write", () => {
    const f = parse(`${FM}::: {.interlinear}\nword: a\n:::\n`).findings.find(
      (x) => x.id === "vern.interlinear.removed",
    );
    expect(f?.message).toMatch(/gloss/);
    expect(f?.range.start.line).toBe(6);
  });
});

describe("a gloss in a larger document", () => {
  it("fifty gloss fences, groups and references read in one pass with no error", () => {
    const parts: string[] = [];
    for (let i = 0; i < 50; i++) {
      parts.push(
        `\`\`\`{.gloss #ex${i}}\n\\tx-seh  ndapalita mwana\n\\mb-seh  nda-pa-lit-a mw-ana\n\\ge-en   1SG-PST-buy-FV CL1-child\n\\ft-en   'I bought a child ${i}.'\n\`\`\``,
      );
      if (i % 10 === 0) parts.push(`See [(${i + 1})](#ex${i}).`);
    }
    const t = FM + parts.join("\n\n") + "\n";
    const doc = parse(t);
    expect(doc.findings.filter((f) => f.severity === "error")).toEqual([]);
    expect(glosses(doc)).toHaveLength(50);
    expect(numberExamples(doc).byId.get("ex49")).toBe("50");
    expect(serialize(doc)).toBe(t);
  });
});

describe("glossWordSpans and tierWordSpans", () => {
  it("group tokens as glossWords does and give offsets", async () => {
    const { glossWordSpans, tierWordSpans } = await import("../src/index.ts");
    for (const t of ["nda-pa-lit-a x", "nda- pa- lit -a y", "a b c", ""]) {
      const spans = glossWordSpans(t);
      expect(spans.length).toBe(glossWords(t).length);
    }
    expect(glossWordSpans("nda- pa- lit -a y").map((s) => [s.start, s.end])).toEqual([
      [0, 15],
      [16, 17],
    ]);
    expect(tierWordSpans("tx", "a-b c").length).toBe(2);
  });
});
