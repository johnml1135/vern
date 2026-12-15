// #360: a gloss card is plain DOM (no React root per card), and it is the same markup the Guide preview draws.
import { GDR_TABLE_STYLES, parse } from "@vern/fwmd";
import { GuideView } from "@vern/ui/guide-view";
import type { GuideQueryResult } from "@vern/ui/host";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG, type LiveConfig } from "./config.ts";
import { plainGloss } from "./gloss-dom.ts";
import { GuideBlockWidget } from "./widgets.ts";

const config: LiveConfig = {
  ...DEFAULT_CONFIG,
  vernacular: "qaa",
  analysis: "en",
  writingSystems: {
    en: { font: "Charis SIL", direction: "ltr" },
    qaa: { font: 'Doulos "SIL"', direction: "ltr" },
    ar: { font: "Scheherazade New", direction: "rtl" },
  },
};

const GLOSSES: Record<string, string> = {
  simple:
    "```{.gloss}\n\\tx-qaa  kitabu changu\n\\mb-qaa  kitab-u chang-u\n\\ge-en   book-NOM mine-NOM\n\\ft-en   my book\n```",
  "with ps and three tiers":
    "```{.gloss #g1}\n\\tx-qaa  ndapalita\n\\mb-qaa  nda-pal-it-a\n\\ge-en   1SG-go-PST-FV\n\\ps-en   pro-v-v-v\n\\lt-en   literal\n\\ft-en   I went\n\\nt-en   a note\n```",
  "an unmarked tier and a line break":
    "```{.gloss}\n\\tx  a b\n\\mb  a b\n\\ge  x y z\n\\ft  free\n```",
  "right to left": "```{.gloss}\n\\tx-ar  كتاب\n\\mb-ar  كتاب\n\\ge-en  book\n```",
  "wrong number of parts": "```{.gloss #bad}\n\\tx-qaa  a b\n\\mb-qaa  a\n\\ge-en   x y z\n```",
  "a four-backtick fence with a blank line":
    "````{.gloss #four}\n\\tx-qaa  a b\n\n\\mb-qaa  a b\n\\ge-en   x y\n````",
  "a tilde fence": "~~~{.gloss}\n\\tx-qaa  a\n\\mb-qaa  a\n\\ge-en   x\n~~~",
  "an unclosed fence": "```{.gloss}\n\\tx-qaa  a\n\\mb-qaa  a\n\\ge-en   x",
  "no words": "```{.gloss}\n\\ft-en   only a translation\n```",
};

const NUMBERS: (string | undefined)[] = [undefined, "2", "2b"];

/** The Guide preview's own rendering of the one-block document, which is what the card must equal. */
function oracle(source: string, label: string | undefined, query?: GuideQueryResult): string {
  const parsed = parse(source, {
    tableStyles: GDR_TABLE_STYLES,
    vernacular: config.vernacular,
    analysis: config.analysis,
  });
  return renderToStaticMarkup(
    createElement(GuideView, {
      numbered: false,
      firstLabel: label,
      document: { ...parsed, frontMatter: { fwmd: 1, writingSystems: config.writingSystems } },
      ...(query ? { queries: [{ ...query, block: 0 }] } : {}),
    }),
  );
}

/** Both sides through the same parser, so attribute order and style spelling cannot differ by who wrote them. */
function normal(html: string): string {
  const t = document.createElement("template");
  t.innerHTML = html;
  for (const el of t.content.querySelectorAll<HTMLElement>("[style]"))
    el.setAttribute("style", el.style.cssText);
  return t.innerHTML;
}

describe("a gloss card (#360)", () => {
  for (const [name, source] of Object.entries(GLOSSES)) {
    for (const label of NUMBERS) {
      it(`is the preview's markup: ${name}, number ${label ?? "none"}`, () => {
        const dom = new GuideBlockWidget(source, config, "gloss", undefined, label).toDOM();
        expect(normal(dom.innerHTML)).toBe(normal(oracle(source, label)));
      });
    }
  }

  it("has no React root: a scroll builds many cards and each root listens to every event", () => {
    const dom = new GuideBlockWidget(GLOSSES.simple ?? "", config, "gloss").toDOM();
    expect(Object.keys(dom).filter((k) => k.startsWith("__react"))).toEqual([]);
    expect(dom.className).toBe("cm-fw-block cm-fw-block-gloss");
  });

  it("shows a gloss it cannot read as a block as written", () => {
    const source = "- ```{.gloss}\n  \\tx-qaa  a\n  ```";
    const dom = new GuideBlockWidget(source, config, "gloss").toDOM();
    expect(dom.querySelector("pre")?.textContent).toBe(source);
  });

  it("reads a plain closed gloss fence without the full parse, and leaves the rest to it", () => {
    const d = { vernacular: "qaa", analysis: "en" };
    expect(plainGloss(GLOSSES.simple ?? "", d)?.lines.length).toBe(4);
    expect(plainGloss(GLOSSES["with ps and three tiers"] ?? "", d)?.id).toBe("g1");
    for (const k of ["wrong number of parts", "a tilde fence", "an unclosed fence"])
      expect(plainGloss(GLOSSES[k] ?? "", d), k).toBeUndefined();
  });
});

const TABLES: Record<string, string> = {
  plain: "| a | b |\n|---|---|\n| 1 | 2 |",
  "styled runs and a vernacular run":
    "| Word | Gloss |\n|---|---|\n| [kitabu]{.v} | **book** *noun* |\n| [x]{lang=ar} | y |",
  "an empty cell": "| a | b |\n|---|---|\n|  | 2 |",
};

const FENCES: Record<string, string> = {
  query: "```motif-query\ntitle: Verbs\nrun: parse --all\nexpect: 3\nexpect: 4\n```",
  claim: "```motif-claim\nid: c1\nsay: a claim\n```",
  show: "```motif-show\nquery: q1\n```",
  "a line that is not key: value": "```motif-claim\nid: c2\njust a line\n```",
};

const hit = {
  wordform: "kitabu",
  answer: "confirmed" as const,
  occurrences: 3,
  first: { path: "a.md", line: 4 },
};
const QUERIES: Record<string, GuideQueryResult> = {
  "done with hits": {
    block: 0,
    state: "done",
    counts: { confirmed: 1, maybe: 2, undecided: 3, no: 4 },
    wordforms: 10,
    files: 2,
    truncated: 5,
    readErrors: 1,
    hits: [hit, { ...hit, wordform: "x", answer: "maybe", reason: "no-grammar", first: undefined }],
    hitsOmitted: 7,
    ignored: ["limit"],
  } as unknown as GuideQueryResult,
  "done with no hit": {
    block: 0,
    state: "done",
    counts: { confirmed: 0, maybe: 0, undecided: 0, no: 0 },
    wordforms: 0,
    files: 0,
    truncated: 0,
    readErrors: 0,
    hits: [],
    hitsOmitted: 0,
  } as unknown as GuideQueryResult,
  refused: { block: 0, state: "refused", message: "too wide" } as unknown as GuideQueryResult,
  error: { block: 0, state: "error", message: "bad" } as unknown as GuideQueryResult,
  "not loaded": {
    block: 0,
    state: "not-loaded",
    reason: "no-project",
  } as unknown as GuideQueryResult,
};

describe("a table, query, claim or show card (#390)", () => {
  for (const [name, source] of Object.entries(TABLES))
    it(`is the preview's markup: table, ${name}`, () => {
      const dom = new GuideBlockWidget(source, config, "table").toDOM();
      expect(dom.querySelector("table")).not.toBeNull();
      expect(normal(dom.innerHTML)).toBe(normal(oracle(source, undefined)));
    });

  for (const [name, source] of Object.entries(FENCES))
    it(`is the preview's markup: ${name}`, () => {
      const dom = new GuideBlockWidget(source, config, "fence").toDOM();
      expect(dom.querySelector("section.vern-guide-card")).not.toBeNull();
      expect(normal(dom.innerHTML)).toBe(normal(oracle(source, undefined)));
    });

  for (const [name, query] of Object.entries(QUERIES))
    it(`draws the live result like the preview: ${name}`, () => {
      const source = FENCES.query ?? "";
      const dom = new GuideBlockWidget(source, config, "fence", query).toDOM();
      expect(dom.querySelector("aside.vern-guide-query")).not.toBeNull();
      expect(normal(dom.innerHTML)).toBe(normal(oracle(source, undefined, query)));
    });

  it("has no React root on any card, so a scroll builds none", () => {
    const cards = [
      new GuideBlockWidget(TABLES.plain ?? "", config, "table").toDOM(),
      new GuideBlockWidget(FENCES.query ?? "", config, "fence", QUERIES.refused).toDOM(),
      new GuideBlockWidget(FENCES.claim ?? "", config, "fence").toDOM(),
    ];
    for (const dom of cards) {
      expect(Object.keys(dom).filter((k) => k.startsWith("__react"))).toEqual([]);
      for (const el of dom.querySelectorAll("*"))
        expect(Object.keys(el).filter((k) => k.startsWith("__react"))).toEqual([]);
    }
  });
});
