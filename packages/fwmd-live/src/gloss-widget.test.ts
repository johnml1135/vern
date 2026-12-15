// #360: a gloss card is plain DOM (no React root per card), and it is the same markup the Guide preview draws.
import { GDR_TABLE_STYLES, parse } from "@vern/fwmd";
import { GuideView } from "@vern/ui/guide-view";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG, type LiveConfig } from "./config.ts";
import { plainGloss } from "./gloss-dom.ts";
import { GuideBlockWidget } from "./widgets.tsx";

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
  "in a list item": "- ```{.gloss}\n  \\tx-qaa  a\n  \\mb-qaa  a\n  \\ge-en   x\n  ```",
  "no words": "```{.gloss}\n\\ft-en   only a translation\n```",
};

const NUMBERS: (string | undefined)[] = [undefined, "2", "2b"];

/** The Guide preview's own rendering of the one-block document, which is what the card must equal. */
function oracle(source: string, label: string | undefined): string {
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

  it("reads a plain closed gloss fence without the full parse, and leaves the rest to it", () => {
    const d = { vernacular: "qaa", analysis: "en" };
    expect(plainGloss(GLOSSES.simple ?? "", d)?.lines.length).toBe(4);
    expect(plainGloss(GLOSSES["with ps and three tiers"] ?? "", d)?.id).toBe("g1");
    for (const k of [
      "wrong number of parts",
      "a tilde fence",
      "an unclosed fence",
      "in a list item",
    ])
      expect(plainGloss(GLOSSES[k] ?? "", d), k).toBeUndefined();
  });

  it("keeps the table and fence cards on the preview's components", () => {
    const table = "| a | b |\n|---|---|\n| 1 | 2 |";
    const dom = new GuideBlockWidget(table, config, "table").toDOM();
    expect(dom.querySelector("table")).not.toBeNull();
    expect(normal(dom.innerHTML)).toBe(normal(oracle(table, undefined)));
  });
});
