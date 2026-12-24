import type { Analysis, WordAnalysis } from "@vern/engine";
import type { WsInfo } from "@vern/fieldworks/types";
import { arabicWord, arabicWs, membaca, membacanya, waefrathi } from "@vern/ui/sample";
import { describe, expect, it } from "vitest";
import { sanitiserDrops } from "./hover-allowlist.ts";
import { esc, hoverHtml, MAX_ANALYSES, md } from "./hover-text.ts";

const ws: WsInfo[] = [
  { id: "id", kind: "vern", rtl: false, isDefault: true, ldml: "none" },
  { id: "en", kind: "analysis", rtl: false, isDefault: true, ldml: "none" },
];
const open = "command:vern.showAnalysis?%5B%7B%22word%22%3A%22membaca%22%7D%5D";
const rows = (html: string) => [...html.matchAll(/<tr>(.*?)<\/tr>/g)].map((m) => m[1] ?? "");
const cellsOf = (row: string) => [...row.matchAll(/<td[^>]*>(.*?)<\/td>/g)].map((m) => m[1] ?? "");
const plain = (s: string) => s.replace(/<[^>]*>/g, "");

describe("hoverHtml", () => {
  it("stacks every analysis as an interlinear table headed A1, A2 with the FLEx row labels", () => {
    const html = hoverHtml(membacanya, ws, open);
    expect(html.match(/<th /g)).toHaveLength(2);
    expect(html.match(/>Word</g)).toHaveLength(1);
    expect(html).toContain('<th align="left" colspan="3">A1</th>');
    expect(html).toContain('<th align="left" colspan="3">A2</th>');
    const all = rows(html).map((r) => plain(cellsOf(r).join("|")));
    expect(all).toEqual([
      "Word|membacanya",
      "",
      "Morphemes|meⁿ|baca",
      "Lex. Entries|meN|baca",
      "Lex. Gloss|AV|read",
      "Lex. Gram. Info.|v|v",
      "",
      "Morphemes|meⁿ|baca",
      "Lex. Entries|meN|baca",
      "Lex. Gloss|AV2|read",
      "Lex. Gram. Info.|v|v",
    ]); // the "" rows are the A1 and A2 headings, which have no td
    expect(html).toContain("AV2");
    expect(html).toContain("parsed (2)</div>");
  });

  it("shows the project index's headword with affix markers and homograph number, else the bare one", () => {
    const [m0, m1] = (membaca.analyses[0] as Analysis).morphs;
    const heads = { [(m0 as { entryId: string }).entryId]: "meN-" };
    const html = hoverHtml(membaca, ws, open, heads);
    expect(html).toContain("<td>meN-</td><td>baca</td>");
    expect(m1?.headword).toBe("baca");
  });

  it("is one line with no blank line and ends with the Open in panel link", () => {
    const html = hoverHtml(membacanya, ws, open);
    expect(html).not.toContain("\n");
    expect(html.startsWith("<div>")).toBe(true);
    expect(html.endsWith(`<div><a href="${open}">Open in panel</a></div></div>`)).toBe(true);
  });

  it("emits only markup the VS Code hover sanitiser keeps", () => {
    for (const w of [membaca, membacanya, arabicWord, waefrathi]) {
      expect(sanitiserDrops(hoverHtml(w, w === arabicWord ? arabicWs : ws, open))).toEqual([]);
    }
  });

  it("says unparsed with no table", () => {
    const html = hoverHtml(waefrathi, ws, open);
    expect(html).toContain("<b>waefrathi</b> · not recognized");
    expect(html).not.toContain("<table>");
  });

  it("caps the analyses and says how many more the panel has", () => {
    const a0 = membaca.analyses[0] as Analysis;
    const many: WordAnalysis = {
      ...membaca,
      analyses: Array.from({ length: 8 }, (_, i) => ({ ...a0, id: `a${i}`, index: i })),
    };
    const html = hoverHtml(many, ws, open);
    expect(html.match(/<th /g)).toHaveLength(MAX_ANALYSES);
    expect(html).toContain(`>A${MAX_ANALYSES}</th>`);
    expect(html).not.toContain(`>A${MAX_ANALYSES + 1}</th>`);
    expect(html).toContain(`+${8 - MAX_ANALYSES} more — <a href=`);
  });

  it("leaves out rows the data lacks and never invents Word Gloss or Word Cat.", () => {
    const a0 = membaca.analyses[0] as Analysis;
    const bare: WordAnalysis = {
      ...membaca,
      analyses: [
        {
          ...a0,
          morphs: a0.morphs.map((m) => {
            const { category: _c, ...rest } = m;
            return { ...rest, gloss: "", headword: "" };
          }),
        },
      ],
    };
    const html = hoverHtml(bare, ws, open);
    expect(html).toContain("Morphemes");
    for (const label of [
      "Lex. Entries",
      "Lex. Gloss",
      "Lex. Gram. Info.",
      "Word Gloss",
      "Word Cat.",
    ])
      expect(html).not.toContain(label);
  });

  it("escapes project text and isolates a right-to-left form", () => {
    const a0 = membaca.analyses[0] as Analysis;
    const m0 = a0.morphs[0];
    if (!m0) throw new Error("fixture");
    const evil: WordAnalysis = {
      ...membaca,
      word: "a<b>&",
      analyses: [{ ...a0, morphs: [{ ...m0, gloss: '"><script>x</script>' }] }],
    };
    const html = hoverHtml(evil, ws, open);
    expect(html).not.toContain("<script>");
    expect(html).toContain("a&lt;b&gt;&amp;");
    expect(sanitiserDrops(html)).toEqual([]);
    expect(hoverHtml(arabicWord, arabicWs, open)).toContain("⁧");
  });

  it("marks an Added stem in plain text without marking normal dictionary morphs (#715)", () => {
    const a0 = membaca.analyses[0] as Analysis;
    const [prefix, root] = a0.morphs;
    if (!prefix || !root) throw new Error("fixture");
    const addedRoot = {
      ...root,
      form: "zog",
      headword: "zog",
      gloss: "tree",
      entryId: "",
      formId: "",
      msaId: "",
      suppliedEntry: "pgl_one",
    };
    const added: WordAnalysis = {
      ...membaca,
      word: "mezog",
      analyses: [
        {
          ...a0,
          surface: "me+?zog",
          morphs: [prefix, addedRoot],
        },
      ],
    };
    const heads = { [prefix.entryId]: "meN-", official: "baca" };
    const html = hoverHtml(added, ws, open, heads);
    const all = rows(html).map((r) => plain(cellsOf(r).join("|")));
    expect(all).toEqual([
      "Word|mezog",
      "",
      "Morphemes|meⁿ|zog",
      "Lex. Entries|meN-|zog (added)",
      "Lex. Gloss|AV|tree",
      "Lex. Gram. Info.|v|v",
    ]);
    expect(html).toContain('<td title="Added stem">zog <small>');
    expect(html).not.toContain("meN- <small>");
    expect(sanitiserDrops(html)).toEqual([]);

    const override: WordAnalysis = {
      ...added,
      analyses: [
        {
          ...a0,
          morphs: [prefix, { ...addedRoot, entryId: "official" }],
        },
      ],
    };
    const overrideHtml = hoverHtml(override, ws, open, heads);
    expect(overrideHtml).toContain('<td title="Added stem (replaces baca)">zog <small>');
    expect(sanitiserDrops(overrideHtml)).toEqual([]);

    // Normal dictionary entries stay untouched.
    expect(hoverHtml(membaca, ws, open, heads)).not.toContain("(added)");
  });

  it("keeps RTL isolates around the vernacular form, not the English (added) label (#715)", () => {
    const a0 = arabicWord.analyses[0] as Analysis;
    const m0 = a0.morphs[0];
    if (!m0) throw new Error("fixture");
    const addedRtl: WordAnalysis = {
      ...arabicWord,
      analyses: [
        {
          ...a0,
          morphs: [{ ...m0, entryId: "", formId: "", msaId: "", suppliedEntry: "pgl_rtl" }],
        },
      ],
    };
    const html = hoverHtml(addedRtl, arabicWs, open);
    expect(html).toContain(`⁧${m0.headword}⁩ <small>`);
    expect(html).not.toContain("(added)⁩");
    expect(sanitiserDrops(html)).toEqual([]);
  });

  it("falls back to marking the Morphemes row when there is no Lex. Entries row (#715)", () => {
    const a0 = membaca.analyses[0] as Analysis;
    const root = a0.morphs[1];
    if (!root) throw new Error("fixture");
    const noEntries: WordAnalysis = {
      ...membaca,
      word: "zog",
      analyses: [
        {
          ...a0,
          morphs: [
            {
              ...root,
              form: "zog",
              headword: "",
              gloss: "tree",
              entryId: "",
              formId: "",
              msaId: "",
              suppliedEntry: "pgl_one",
            },
          ],
        },
      ],
    };
    const html = hoverHtml(noEntries, ws, open);
    expect(plain(html)).toContain("Morphemeszog (added)");
    expect(html).toContain('<td title="stem; Added stem"><b>zog</b> <small>');
    expect(sanitiserDrops(html)).toEqual([]);
  });
});

describe("escaping helpers", () => {
  it("escapes markdown from project text", () => {
    expect(md("a*b_[c]\nd")).toBe("a\\*b\\_\\[c\\] d");
  });
  it("escapes html", () => {
    expect(esc(`<a href="x">&</a>`)).toBe("&lt;a href=&quot;x&quot;&gt;&amp;&lt;/a&gt;");
  });
});
