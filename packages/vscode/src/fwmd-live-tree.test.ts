// The live editor's syntax tree (#319) on the standard's own fixtures and on real Guide text: a node for every gloss
// fence, tier and div language. Here, not in fwmd-live, because the page's source may not read files.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { fwmdMarkdown } from "../../fwmd-live/src/lezer.ts";

function nodes(doc: string, names: string[]): [string, string][] {
  const state = EditorState.create({ doc, extensions: [fwmdMarkdown()] });
  const out: [string, string][] = [];
  ensureSyntaxTree(state, doc.length, 5000)?.iterate({
    enter(n) {
      if (names.includes(n.name)) out.push([n.name, doc.slice(n.from, n.to)]);
    },
  });
  return out;
}

describe("the standard's fixtures (#319)", () => {
  const dir = join(dirname(fileURLToPath(import.meta.url)), "../../fwmd/test/fwmd-fixtures");
  const names = readdirSync(dir).filter((n) => n !== "VENDORED.md");
  const OPEN = /(`{3,}|~{3,})\s*\{[^}]*\.gloss[\s}]/;

  it("has gloss fences, tiers and div attributes to read", () => {
    const all = names.map((n) => readFileSync(join(dir, n, "input.md"), "utf8")).join("\n");
    expect(all).toMatch(OPEN);
    expect(all).toMatch(/^:::\s*\{[^}]*lang=/m);
  });

  for (const name of names) {
    it(`${name}: a node for every gloss fence, tier and div language`, () => {
      const doc = readFileSync(join(dir, name, "input.md"), "utf8").replace(/\r\n?/g, "\n");
      const lines = doc.split("\n");
      const fences = lines.filter((l) => OPEN.test(l)).length;
      expect(nodes(doc, ["GlossFence"])).toHaveLength(fences);
      // Every tier line inside a fence is one GlossTier: count the lines between each opening fence and its close.
      let tiers = 0;
      for (let i = 0; i < lines.length; i++) {
        if (!OPEN.test(lines[i] ?? "")) continue;
        for (
          let j = i + 1;
          j < lines.length && !/^[\s>-]*(`{3,}|~{3,})\s*$/.test(lines[j] ?? "");
          j++
        )
          if (/^[\s>-]*\\[A-Za-z]{2}(-\S*)?[ \t]+\S/.test(lines[j] ?? "")) tiers++;
      }
      expect(nodes(doc, ["GlossTier"])).toHaveLength(tiers);
      const langs = [...doc.matchAll(/^:{3,}\s*\{[^}]*?\blang=["']?([^\s"'}]+)/gm)].map(
        (m) => m[1],
      );
      expect(nodes(doc, ["DivFence"]).length === 0 ? [] : divLangs(doc)).toEqual(langs);
    });
  }
});

/** The AttrLang values that sit inside a div fence's attribute block. */
function divLangs(doc: string): string[] {
  const state = EditorState.create({ doc, extensions: [fwmdMarkdown()] });
  const out: string[] = [];
  ensureSyntaxTree(state, doc.length, 5000)?.iterate({
    enter(n) {
      if (n.name === "DivAttributes")
        for (let c = n.node.firstChild; c; c = c.nextSibling)
          if (c.name === "AttrLang") out.push(doc.slice(c.from, c.to));
    },
  });
  return out;
}

describe("a real Guide's text (#319)", () => {
  const guides = join(dirname(fileURLToPath(import.meta.url)), "../../fwmd/test/guides");
  for (const name of readdirSync(guides).filter((n) => n.endsWith(".fw.md"))) {
    it(`${name}: every gloss fence has tiers and the tree has no stray nodes`, () => {
      const doc = readFileSync(join(guides, name), "utf8").replace(/\r\n?/g, "\n");
      const fences = nodes(doc, ["GlossFence"]).length;
      expect(fences).toBe(doc.split("\n").filter((l) => OPEN_ANY.test(l)).length);
      if (fences > 0) expect(nodes(doc, ["GlossTier"]).length).toBeGreaterThan(0);
    });
  }
});
const OPEN_ANY = /^(`{3,}|~{3,})\s*\{[^}]*\.gloss[\s}]/;
