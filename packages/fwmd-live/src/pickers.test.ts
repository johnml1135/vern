import { Text } from "@codemirror/state";
import { analyseGloss, glossBlocks, parse, serialize } from "@vern/fwmd";
import { describe, expect, it } from "vitest";
import {
  ariaKeys,
  glossChanges,
  glossSiteAt,
  linkAt,
  linkChange,
  linkRefusal,
  linkSelection,
  linkWords,
  morphemeAt,
  morphemeGlossChange,
  pickerHint,
  pickerKeys,
  pictureRefusal,
  SPANS_LINES,
  spansLines,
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

describe("link picker: the selected words stay as the link's text (#373)", () => {
  const md = `${FM}See the old road to town and more.\n`;
  const doc = Text.of(md.split("\n"));
  const words = "old road";
  const from = md.indexOf(words);
  const markup = `[${words}](/lexicon/road){guid=11111111-2222-3333-4444-555555555555}`;
  it("the selection without the spaces at its ends is the text and the range", () => {
    expect(linkSelection(doc, from - 1, from + words.length + 1)).toEqual({
      from,
      to: from + words.length,
      text: words,
    });
    expect(linkSelection(doc, from, from)).toBeUndefined();
    expect(linkSelection(doc, from - 1, from)).toBeUndefined();
    const two = Text.of(["a b", "c d"]);
    expect(linkSelection(two, 0, 6)).toBeUndefined();
  });
  it("the document differs from the old one only by the link over the selected words", () => {
    const sel = linkSelection(doc, from - 1, from + words.length + 1);
    if (!sel) throw new Error("no selection");
    const out = apply(md, [linkChange(doc, sel.from, sel.to, markup)]);
    expect(out).toBe(`${FM}See the ${markup} to town and more.\n`);
    roundTrips(out);
  });
});

describe("morpheme gloss picker (#372)", () => {
  const block = (lines: string[], indent = "") =>
    `${FM}${indent}\`\`\`{.gloss #g1}\n${lines.map((l) => indent + l).join("\n")}\n${indent}\`\`\`\n`;
  const lines = [
    "\\tx-ta  வந்தான் சென்றான்",
    "\\mb-ta  vantu-aan sel-ntu-aan",
    "\\ge-en  come-3SG go-PST-3SG",
    "\\ps-en  v-sfx v-v-sfx",
    "\\ft-en  he came, he went",
  ];
  const text = block(lines);
  const find = (t: string, at: number) => {
    const d = Text.of(t.split("\n"));
    const f = glossSiteAt(d, at);
    if (!("site" in f)) throw new Error(f.problem);
    return { d, m: morphemeAt(f.site) };
  };
  it("finds the morpheme under the caret in mb or ge, with its form and gloss", () => {
    const inMb = find(text, text.indexOf("sel-ntu") + 5);
    expect(inMb.m).toMatchObject({ morpheme: { j: 1, form: "ntu", gloss: "PST" } });
    const inGe = find(text, text.indexOf("go-PST") + 4);
    expect(inGe.m).toMatchObject({ morpheme: { j: 1, form: "ntu", gloss: "PST" } });
    const first = find(text, text.indexOf("vantu"));
    expect(first.m).toMatchObject({ morpheme: { j: 0, form: "vantu", gloss: "come" } });
  });
  it("replacing one gloss changes only that morpheme in the whole document", () => {
    const { d, m } = find(text, text.indexOf("sel-ntu") + 5);
    if (!("morpheme" in m)) throw new Error(m.problem);
    const out = apply(text, [morphemeGlossChange(d, m.morpheme, "PFV")]);
    expect(out).toBe(block(lines.map((l) => l.replace("go-PST-3SG", "go-PFV-3SG"))));
    roundTrips(out);
    alignedGlosses(out);
  });
  it("keeps edge joiners and works in a list item", () => {
    const item = block(["\\tx-ta  a", "\\mb-ta  pa-lit=ku", "\\ge-en  PFX-eat=1SG"], "  ");
    const { d, m } = find(item, item.indexOf("lit=") + 1);
    if (!("morpheme" in m)) throw new Error(m.problem);
    expect(m.morpheme).toMatchObject({ j: 1, form: "lit", gloss: "eat" });
    const out = apply(item, [morphemeGlossChange(d, m.morpheme, "devour")]);
    expect(out).toBe(block(["\\tx-ta  a", "\\mb-ta  pa-lit=ku", "\\ge-en  PFX-devour=1SG"], "  "));
    const clitic = find(
      block(["\\tx-ta  a", "\\mb-ta  -a", "\\ge-en  -FV"]),
      block(["\\tx-ta  a", "\\mb-ta  -a", "\\ge-en  -FV"]).indexOf("-FV"),
    );
    if (!("morpheme" in clitic.m)) throw new Error(clitic.m.problem);
    expect(clitic.m.morpheme).toMatchObject({ form: "a", gloss: "FV" });
  });
  it("says why it cannot: no mb and ge, caret on tx, or a different count of morphemes", () => {
    const lone = block(["\\tx-ta  a b", "\\ft-en  free"]);
    expect(find(lone, lone.indexOf("a b")).m).toHaveProperty("problem");
    expect(find(text, text.indexOf("சென்றான்")).m).toHaveProperty("problem");
    const odd = block(["\\tx-ta  a", "\\mb-ta  x-y", "\\ge-en  X"]);
    expect(find(odd, odd.indexOf("x-y")).m).toMatchObject({
      problem: expect.stringContaining("2 morphemes in \\mb and 1 in \\ge"),
    });
  });
});

describe("picker hint (#374)", () => {
  const KEYS = pickerKeys(false);
  const md = `${FM}Words here.\n\n\`\`\`{.gloss #g1}\n\\tx-ta  a b\n\\ft-en  free\n\`\`\`\n`;
  const d = Text.of(md.split("\n"));
  it("tells a new user what the keys do where it matters, and nothing elsewhere", () => {
    expect(pickerHint(d, md.indexOf("a b"), md.indexOf("a b"), KEYS)).toMatch(
      /Ctrl\+K Ctrl\+Shift\+M to pick the morphemes of a/,
    );
    expect(pickerHint(d, md.indexOf("Words"), md.indexOf("Words") + 5, KEYS)).toMatch(
      /Ctrl\+K Ctrl\+Shift\+H to link the selected words/,
    );
    expect(pickerHint(d, md.indexOf("Words"), md.indexOf("Words"), KEYS)).toBe("");
    const full = `${FM}\`\`\`{.gloss #g1}\n\\tx-ta  a\n\\mb-ta  x-y\n\\ge-en  X-Y\n\`\`\`\n`;
    const fd = Text.of(full.split("\n"));
    expect(pickerHint(fd, full.indexOf("x-y"), full.indexOf("x-y"), pickerKeys(true))).toMatch(
      /Cmd\+K Cmd\+Shift\+E picks another gloss/,
    );
  });
});

describe("picker keys", () => {
  it("are chords with no Alt, because Ctrl+Alt is AltGr on Windows and types letters on many layouts", () => {
    for (const mac of [false, true]) {
      const k = pickerKeys(mac);
      for (const v of [k.link, k.morphemes, k.gloss]) expect(v).not.toMatch(/Alt/);
      expect(new Set([k.link, k.morphemes, k.gloss]).size).toBe(3);
      expect(ariaKeys(mac, "M")).not.toMatch(/Alt/);
    }
  });
});

describe("changing a link keeps the Writer's words (#385)", () => {
  const own = `${FM}See [my road](/lexicon/palit(2)){guid=7d2c} and more.\n`;
  const named = `${FM}See [palit](/lexicon/palit(2)){.name guid=7d2c} and more.\n`;
  const markup = "[run](/lexicon/run){guid=11111111-2222-3333-4444-555555555555}";
  it("a link with its own words offers them to the new target", () => {
    const doc = Text.of(own.split("\n"));
    const p = own.indexOf("road");
    const w = linkWords(doc, p, p);
    expect(w?.text).toBe("my road");
    expect(own.slice(w?.from, w?.to)).toBe("[my road](/lexicon/palit(2)){guid=7d2c}");
    expect(w?.was).toBe("[my road](/lexicon/palit(2)){guid=7d2c}");
  });
  it("a link whose text is only the old target's name takes the new target's name", () => {
    const doc = Text.of(named.split("\n"));
    expect(
      linkWords(doc, named.indexOf("palit]") + 2, named.indexOf("palit]") + 2),
    ).toBeUndefined();
    // The attribute block, not the words, says the text is the name: the same link without `.name` keeps its text.
    const own2 = named.replace("{.name guid", "{guid");
    const d2 = Text.of(own2.split("\n"));
    expect(linkWords(d2, own2.indexOf("palit]") + 2, own2.indexOf("palit]") + 2)?.text).toBe(
      "palit",
    );
  });
  it("selected words win over the link's text, and a bare caret outside a link keeps nothing", () => {
    const doc = Text.of(own.split("\n"));
    const from = own.indexOf("and");
    expect(linkWords(doc, from, from + 3)?.text).toBe("and");
    expect(linkWords(doc, from, from)).toBeUndefined();
  });
  it("a link whose text differs from the name only by case was written as the Writer's own words and is kept", () => {
    // The writer marks `.name` only for an NFC-equal, case-sensitive match, so `Palit` has no `.name`.
    const t = `${FM}See [Palit](/lexicon/palit(2)){guid=7d2c} here.\n`;
    const p = t.indexOf("Palit]") + 2;
    expect(linkWords(Text.of(t.split("\n")), p, p)?.text).toBe("Palit");
  });
  it("text that differs from the name only in NFC/NFD form: with .name it is the name, without it it is kept as typed", () => {
    const nfd = "e\u0301"; // e + combining acute, NFC is \u00e9
    const marked = `${FM}See [${nfd}](/lexicon/x){.name guid=7d2c} here.\n`;
    const pm = marked.indexOf(nfd) + 1;
    expect(linkWords(Text.of(marked.split("\n")), pm, pm)).toBeUndefined();
    const plain = `${FM}See [${nfd}](/lexicon/x){guid=7d2c} here.\n`;
    const pp = plain.indexOf(nfd) + 1;
    const w = linkWords(Text.of(plain.split("\n")), pp, pp);
    expect(w?.text).toBe(nfd);
    expect(w?.text).not.toBe(nfd.normalize("NFC"));
  });
  it("an escaped ] in the words is unescaped for the writer", () => {
    const esc = `${FM}A [a \\] b](/lexicon/x){guid=7d2c} z.\n`;
    const doc = Text.of(esc.split("\n"));
    expect(linkWords(doc, esc.indexOf("b]"), esc.indexOf("b]"))?.text).toBe("a ] b");
  });
  it("a selection over two lines is refused with a message when a key is pressed, and the hint says nothing (#421: the refusal shows once)", () => {
    const two = Text.of(["first words", "second words"]);
    expect(spansLines(two, 2, 15)).toBe(true);
    expect(spansLines(two, 2, 6)).toBe(false);
    expect(spansLines(two, 2, 2)).toBe(false);
    const doc = Text.of(`${FM}Two lines\nof words.\n`.split("\n"));
    expect(pickerHint(doc, FM.length + 4, FM.length + 14, pickerKeys(false))).toBe("");
    expect(SPANS_LINES).toContain("must be on one line");
    expect(linkRefusal(doc, FM.length + 4)).toBeUndefined();
  });
});

describe("picture refusal", () => {
  it("a caret in a code block or a gloss fence takes no picture; a paragraph does", () => {
    const text = `${FM}Words.\n\n\`\`\`\nx\n\`\`\`\n\nMore.\n`;
    const doc = Text.of(text.split("\n"));
    expect(pictureRefusal(doc, text.indexOf("Words") + 2)).toBeUndefined();
    expect(pictureRefusal(doc, text.indexOf("x\n"))).toContain("A picture cannot go inside");
    expect(pictureRefusal(doc, text.indexOf("More"))).toBeUndefined();
  });
  it("a caret in the front matter takes no picture, on either --- line or between", () => {
    const text = `${FM}Words.\n`;
    const doc = Text.of(text.split("\n"));
    for (const at of [0, text.indexOf("fwmd"), text.indexOf("analysis"), text.indexOf("---\n\n")])
      expect(pictureRefusal(doc, at)).toContain("file properties");
    expect(pictureRefusal(doc, text.indexOf("Words"))).toBeUndefined();
    // No closing line: it is not front matter.
    expect(pictureRefusal(Text.of(["---", "a", "b"]), 2)).toBeUndefined();
  });
  it("the picture key is a chord beside the others", () => {
    expect(pickerKeys(false).picture).toBe("Ctrl+K Ctrl+Shift+P");
    expect(pickerKeys(true).picture).toBe("Cmd+K Cmd+Shift+P");
  });
});
