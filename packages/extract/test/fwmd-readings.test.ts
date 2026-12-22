/** What vern reads wrongly with a reader of its own (#563): each case is one of the issue's misreadings. */
import { describe, expect, it } from "vitest";
import { fwmdExtractor, markdownExtractor } from "../src/index.ts";

const FM = "---\nfwmd: 1\nvernacular: seh\nanalysis: en\n---\n\n";
const read = (body: string) =>
  fwmdExtractor.extract(FM + body).spans.map((s) => [s.text, s.languages?.join()]);

describe("fwmd is read as FieldWorks Markdown reads it (#563)", () => {
  it("gives the outer span's language to the text around a nested span", () => {
    expect(read("[[x]{lang=ar} y]{lang=fr}\n")).toEqual([
      ["x", "ar"],
      ["y", "fr"],
    ]);
  });

  it("gives a span that holds a link, code or another span its language (#591)", () => {
    for (const inside of ["[trois](http://b)", "`x`", "[trois]{lang=en}"]) {
      const spans = read(`[un ${inside} deux]{lang=fr}\n`);
      for (const [text, lang] of spans) expect(lang, `${inside}: ${text}`).toMatch(/^(fr|en)$/);
      expect(spans.map(([text]) => text).join(" "), inside).not.toContain("lang=");
    }
  });

  it("reads a span that holds brackets", () => {
    expect(read("[a [b] c]{lang=ar}\n")).toEqual([["a [b] c", "ar"]]);
  });

  it("leaves malformed attributes as text, without a language", () => {
    expect(read("[d]{lang=q q}\n")).toEqual([["[d]{lang=q q}", undefined]]);
  });

  it("reads no words in the attributes of a heading, emphasis, code, picture or link", () => {
    const body =
      "# Head {#top .x}\n\n**bold**{lang=ar} *it*{.x} `code`{.y} ![alt](p.png){width=1in} [go](u){.z}\n";
    const words = read(body).flatMap(([text]) => (text as string).split(/\s+/));
    expect(words).toEqual(["Head", "bold", "it", "go"]);
    expect(read("**bold**{lang=ar}\n")).toEqual([["bold", "ar"]]);
  });

  it("does not read the tildes of struck-out text", () => {
    expect(read("~~gone~~ here\n")).toEqual([["gone here", undefined]]);
    expect(markdownExtractor.extract("~~gone~~ here\n").spans[0]?.text).toBe("gone here");
  });

  it("reads a language div inside a quote", () => {
    expect(read("> ::: {lang=ar}\n> q\n> :::\n\nafter\n")).toEqual([
      ["q", "ar"],
      ["after", undefined],
    ]);
  });

  it("checks a footnote where it is written, in its own language, and not its label", () => {
    expect(read("see[^note] this\n\n[^note]: [nyumba]{.v}\n")).toEqual([
      ["see", undefined],
      ["this", undefined],
      ["nyumba", "seh"],
    ]);
  });

  it("ends a word where the language changes", () => {
    expect(read("[a]{.v}'s\n")).toEqual([
      ["a", "seh"],
      ["'s", undefined],
    ]);
  });

  it("gives .v no language in a file that does not say fwmd: 1, also a .fw.md one", () => {
    const [span] = fwmdExtractor.extract("---\nvernacular: seh\n---\n\n[a]{.v}\n").spans;
    expect([span?.text, span?.languages]).toEqual(["a", undefined]);
  });
});
