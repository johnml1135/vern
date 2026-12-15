import { Text } from "@codemirror/state";
import { analyseGloss, glossBlocks, parse, serialize } from "@vern/fwmd";
import { describe, expect, it } from "vitest";
import {
  glossChanges,
  glossSiteAt,
  linkAt,
  linkChange,
  linkRefusal,
  type TextChange,
} from "./pickers.ts";

const FM = "---\nfwmd: 1\nvernacular: ta\nanalysis: en\n---\n\n";
const apply = (text: string, changes: TextChange[]) => {
  let out = text;
  for (const c of [...changes].sort((a, b) => b.from - a.from))
    out = out.slice(0, c.from) + c.insert + out.slice(c.to);
  return out;
};
const roundTrips = (text: string) => expect(serialize(parse(text))).toBe(text);
const alignedGlosses = (text: string) => {
  const gs = glossBlocks(parse(text));
  expect(gs.length).toBeGreaterThan(0);
  for (const g of gs)
    expect(analyseGloss(g.gloss, { vernacular: "ta", analysis: "en" }).alignment).not.toBeNull();
};
const TIERS = { mb: "nda-pa-lit-a", ge: "1SG-PST-eat-FV", ps: "pro-t-v-fv" };
const TAGS = { vernacular: "ta", analysis: "en" };

describe("link picker edits", () => {
  const md = `${FM}See [palit](/lexicon/palit(2)){.name guid=7d2c} and more.\n`;
  const doc = Text.of(md.split("\n"));
  const markup = "[run](/lexicon/run){guid=11111111-2222-3333-4444-555555555555}";
  it("finds the link under the caret, parentheses in the url included", () => {
    const at = md.indexOf("palit]") + 2;
    const l = linkAt(doc, at);
    expect(md.slice(l?.from, l?.to)).toBe("[palit](/lexicon/palit(2)){.name guid=7d2c}");
    expect(linkAt(doc, md.indexOf("more"))).toBeUndefined();
  });
  it("changes a link in place, inserts at a bare caret, replaces a selection", () => {
    const at = md.indexOf("palit]") + 2;
    const changed = apply(md, [linkChange(doc, at, at, markup)]);
    expect(changed).toContain(`See ${markup} and more.`);
    roundTrips(changed);
    const bare = md.indexOf("more");
    expect(apply(md, [linkChange(doc, bare, bare, markup)])).toContain(`and ${markup}more`);
    expect(apply(md, [linkChange(doc, bare, bare + 4, markup)])).toContain(`and ${markup}.`);
  });
});

describe("link picker: whole-document results", () => {
  const md = `${FM}See [palit](/lexicon/palit(2)){.name guid=7d2c} and more.\n`;
  const doc = Text.of(md.split("\n"));
  const markup = "[run](/lexicon/run){guid=11111111-2222-3333-4444-555555555555}";
  it("a changed link differs from the old document only where the old link was", () => {
    const at = md.indexOf("palit]") + 2;
    expect(apply(md, [linkChange(doc, at, at, markup)])).toBe(`${FM}See ${markup} and more.\n`);
  });
  it("an inserted link and a replaced selection change only that spot", () => {
    const bare = md.indexOf("more");
    expect(apply(md, [linkChange(doc, bare, bare, markup)])).toBe(
      `${FM}See [palit](/lexicon/palit(2)){.name guid=7d2c} and ${markup}more.\n`,
    );
    expect(apply(md, [linkChange(doc, bare, bare + 4, markup)])).toBe(
      `${FM}See [palit](/lexicon/palit(2)){.name guid=7d2c} and ${markup}.\n`,
    );
  });
  it("finds a link whose text holds an escaped ]", () => {
    const esc = `${FM}A [a \\] b](/lexicon/x){.name} z.\n`;
    const d = Text.of(esc.split("\n"));
    const l = linkAt(d, esc.indexOf("b]"));
    expect(esc.slice(l?.from, l?.to)).toBe("[a \\] b](/lexicon/x){.name}");
    expect(apply(esc, [linkChange(d, l?.from ?? 0, l?.from ?? 0, markup)])).toBe(
      `${FM}A ${markup} z.\n`,
    );
  });
  it("is refused inside a gloss tier or any fence, and allowed after it", () => {
    const g = `${FM}Before.\n\n\`\`\`{.gloss #g1}\n\\tx-ta  a b\n\\ft-en  free\n\`\`\`\n\nAfter.\n`;
    const d = Text.of(g.split("\n"));
    expect(linkRefusal(d, g.indexOf("Before"))).toBeUndefined();
    expect(linkRefusal(d, g.indexOf("a b"))).toMatch(/gloss line or a code block/);
    expect(linkRefusal(d, g.indexOf("{.gloss"))).toBeDefined();
    expect(linkRefusal(d, g.lastIndexOf("```"))).toBeDefined();
    expect(linkRefusal(d, g.indexOf("After"))).toBeUndefined();
    const code = `${FM}\`\`\`\nx\n\`\`\`\n`;
    expect(linkRefusal(Text.of(code.split("\n")), code.indexOf("x"))).toBeDefined();
  });
});

describe("interlinear picker edits", () => {
  const block = (lines: string[]) => `${FM}\`\`\`{.gloss #g1}\n${lines.join("\n")}\n\`\`\`\n`;
  const at = (text: string, needle: string, shift = 0) => text.indexOf(needle) + shift;
  it("replaces the word in mb, ge and ps and keeps the fence aligned and lossless", () => {
    const text = block([
      "\\tx-ta  வந்தான் சென்றான்",
      "\\mb-ta  vantu-aan sel-ntu-aan",
      "\\ge-en  come-3SG go-PST-3SG",
      "\\ps-en  v-sfx v-v-sfx",
      "\\ft-en  he came, he went",
    ]);
    const found = glossSiteAt(Text.of(text.split("\n")), at(text, "சென்றான்", 3));
    expect("site" in found).toBe(true);
    if (!("site" in found)) return;
    expect(found.site.k).toBe(1);
    expect(found.site.word).toBe("சென்றான்");
    const out = apply(text, glossChanges(found.site, TIERS, TAGS));
    expect(out).toContain("\\mb-ta  vantu-aan nda-pa-lit-a");
    expect(out).toContain("\\ge-en  come-3SG 1SG-PST-eat-FV");
    expect(out).toContain("\\ps-en  v-sfx pro-t-v-fv");
    roundTrips(out);
    alignedGlosses(out);
  });
  it("works from the mb line, from the end of a line, and in a list item", () => {
    const text = block(["\\tx-ta  a b", "\\mb-ta  a b", "\\ge-en  x y"]);
    const inMb = glossSiteAt(Text.of(text.split("\n")), at(text, "\\mb-ta  a b", 11));
    expect("site" in inMb && inMb.site.k).toBe(1);
    const endOfTx = glossSiteAt(Text.of(text.split("\n")), at(text, "a b\n\\mb", 3));
    expect("site" in endOfTx && endOfTx.site.k).toBe(1);
    const item = `${FM}- Item:\n\n  \`\`\`{.gloss #g2}\n  \\tx-ta  a\n  \\mb-ta  a\n  \\ge-en  x\n  \`\`\`\n`;
    const f = glossSiteAt(Text.of(item.split("\n")), at(item, "\\tx-ta  a", 9));
    expect("site" in f).toBe(true);
    if (!("site" in f)) return;
    const out = apply(item, glossChanges(f.site, TIERS, TAGS));
    expect(out).toContain("  \\mb-ta  nda-pa-lit-a");
    roundTrips(out);
  });
  it("adds mb and ge after a lone tx, with placeholders for the other words", () => {
    const text = block(["\\tx-ta  a-b சென்றான்", "\\ft-en  free"]);
    const f = glossSiteAt(Text.of(text.split("\n")), at(text, "சென்றான்", 2));
    if (!("site" in f)) throw new Error("no site");
    const out = apply(text, glossChanges(f.site, TIERS, TAGS));
    expect(out).toContain("\\mb-ta   a.b nda-pa-lit-a");
    expect(out).toContain("\\ge-en   ? 1SG-PST-eat-FV");
    roundTrips(out);
    alignedGlosses(out);
  });
  it("refuses outside a gloss and on a misaligned fence", () => {
    expect(glossSiteAt(Text.of(["plain", "text"]), 2)).toHaveProperty("problem");
    const bad = block(["\\tx-ta  a b", "\\mb-ta  a", "\\ge-en  x"]);
    expect(glossSiteAt(Text.of(bad.split("\n")), at(bad, "\\tx-ta", 8))).toHaveProperty("problem");
  });
});

describe("interlinear picker: whole-document results", () => {
  const block = (lines: string[]) => `${FM}\`\`\`{.gloss #g1}\n${lines.join("\n")}\n\`\`\`\n`;
  it("picking a word changes only that word in mb, ge and ps", () => {
    const text = block([
      "\\tx-ta  வந்தான் சென்றான்",
      "\\mb-ta  vantu-aan sel-ntu-aan",
      "\\ge-en  come-3SG go-PST-3SG",
      "\\ps-en  v-sfx v-v-sfx",
      "\\ft-en  he came, he went",
    ]);
    const f = glossSiteAt(Text.of(text.split("\n")), text.indexOf("சென்றான்") + 3);
    if (!("site" in f)) throw new Error("no site");
    expect(apply(text, glossChanges(f.site, TIERS, TAGS))).toBe(
      block([
        "\\tx-ta  வந்தான் சென்றான்",
        "\\mb-ta  vantu-aan nda-pa-lit-a",
        "\\ge-en  come-3SG 1SG-PST-eat-FV",
        "\\ps-en  v-sfx pro-t-v-fv",
        "\\ft-en  he came, he went",
      ]),
    );
  });
  it("adding mb and ge to a lone tx changes nothing else", () => {
    const text = block(["\\tx-ta  a-b சென்றான்", "\\ft-en  free"]);
    const f = glossSiteAt(Text.of(text.split("\n")), text.indexOf("சென்றான்") + 2);
    if (!("site" in f)) throw new Error("no site");
    expect(apply(text, glossChanges(f.site, TIERS, TAGS))).toBe(
      block([
        "\\tx-ta  a-b சென்றான்",
        "\\mb-ta   a.b nda-pa-lit-a",
        "\\ge-en   ? 1SG-PST-eat-FV",
        "\\ft-en  free",
      ]),
    );
  });
});
