import { ensureSyntaxTree } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { fwmdMarkdown } from "./lezer.ts";

/** Node names with their source text, in document order, for the nodes a test asks about. */
function nodes(doc: string, names: string[]): [string, string][] {
  const state = EditorState.create({ doc, extensions: [fwmdMarkdown()] });
  const tree = ensureSyntaxTree(state, doc.length, 5000);
  const out: [string, string][] = [];
  tree?.iterate({
    enter(n) {
      if (names.includes(n.name)) out.push([n.name, doc.slice(n.from, n.to)]);
    },
  });
  return out;
}

describe("fwmd lezer extension", () => {
  it("reads a bracketed span with its attribute block", () => {
    expect(
      nodes("The prefix [mang-]{.v} here.", ["BracketedSpan", "Attributes", "SpanMark"]),
    ).toEqual([
      ["BracketedSpan", "[mang-]{.v}"],
      ["SpanMark", "["],
      ["SpanMark", "]"],
      ["Attributes", "{.v}"],
    ]);
  });

  it("reads attributes after a link and keeps a bare bracket as text", () => {
    const found = nodes(
      "See [palit](/lexicon/palit(2)){.name guid=7d2c} and [x] alone {not attrs}.",
      ["Link", "Attributes", "BracketedSpan"],
    );
    expect(found).toContainEqual(["Attributes", "{.name guid=7d2c}"]);
    expect(found.filter(([n]) => n === "BracketedSpan")).toEqual([]);
    expect(found.filter(([n]) => n === "Attributes")).toHaveLength(1);
  });

  it("reads fenced div lines and ends a paragraph at the closing fence", () => {
    const doc = "::: {.example #g}\nword: [a]{.v}\ngloss: x\n:::\n\nafter";
    const fences = nodes(doc, ["DivFence", "DivAttributes"]);
    expect(fences).toEqual([
      ["DivFence", "::: {.example #g}"],
      ["DivAttributes", "{.example #g}"],
      ["DivFence", ":::"],
    ]);
  });

  it("reads a gloss fence as fenced code whose info is the attribute block", () => {
    const doc = "```{.gloss #ex-1}\n\\tx-seh  mwana\n\\ft-en   'child'\n```\n\nafter";
    const found = nodes(doc, ["FencedCode", "CodeInfo"]);
    expect(found.map(([n]) => n)).toEqual(["FencedCode", "CodeInfo"]);
    expect(found[1]?.[1]).toBe("{.gloss #ex-1}");
  });

  it("reads front matter only where a record starts", () => {
    const doc = '---\nfwmd: 1\nrecord: "/lists/GDR/GDR-1"\n---\n\ntext\n\n---\nnot front\n';
    const found = nodes(doc, ["FrontMatter"]);
    expect(found).toHaveLength(1);
    expect(found[0]?.[1]).toBe('---\nfwmd: 1\nrecord: "/lists/GDR/GDR-1"\n---');
  });

  it("reads a second record's front matter mid-file", () => {
    const doc = '---\nfwmd: 1\n---\n\nbody\n\n---\nfwmd: 1\nrecord: "/x"\n---\n\nmore\n';
    expect(nodes(doc, ["FrontMatter"])).toHaveLength(2);
  });

  it("reads fenced code with its info string and pipe tables", () => {
    const doc = "```motif-query\nid: q1\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |\n";
    const found = nodes(doc, ["FencedCode", "CodeInfo", "Table"]);
    expect(found.map(([n]) => n)).toEqual(["FencedCode", "CodeInfo", "Table"]);
    expect(found[1]?.[1]).toBe("motif-query");
  });
});
