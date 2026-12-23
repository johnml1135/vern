import MarkdownIt from "markdown-it";
import { describe, expect, it } from "vitest";
import { stringSource } from "./blocks/source.ts";
import { MAX_WRITABLE_CHARS, wordWriter, writableOutline } from "./coded-word.ts";
import { fwmdExtractor } from "./markdown-extractors.ts";

const read = (text: string) => fwmdExtractor.extract(text).spans.map((s) => s.text);
/** The markup as HTML: what the structure of a file is, apart from vern's reader. */
const html = new MarkdownIt("commonmark").enable(["table", "strikethrough"]);

const writerOf = (text: string, path = "a.fw.md") => {
  const outline = writableOutline(path, undefined, text);
  return outline && wordWriter(stringSource(text), outline);
};

/** Writes `replacement` over the first `raw` in `text` and returns the new text, or undefined when refused. */
function fix(text: string, raw: string, word: string, replacement: string): string | undefined {
  const at = text.indexOf(raw);
  const to = writerOf(text)?.write([at, at + raw.length], word, replacement);
  return to === undefined ? undefined : text.slice(0, at) + to + text.slice(at + raw.length);
}

describe("writing over a word with a letter saved as a code (#685)", () => {
  it.each([
    // [file, the word's file text, the word, the choice, the file after]
    ["**x.**&#2960;\u0b95", "&#2960;\u0b95", "\u0b90\u0b95", "\u0b92\u0b95", "**x.**&#2962;\u0b95"],
    [
      "\u0bb5\u0b9f&#3009;**.x**",
      "\u0bb5\u0b9f&#3009;",
      "\u0bb5\u0b9f\u0bc1",
      "\u0bb5\u0b9f\u0bc2",
      "\u0bb5\u0b9f&#3010;**.x**",
    ],
    ["*\u201cword\u201d*&#115;", "&#115;", "s", "z", "*\u201cword\u201d*&#122;"],
    ["**x.**&#50;nd", "&#50;nd", "2nd", "3rd", "**x.**&#51;rd"],
    ["**x.**&#x1d41a;b", "&#x1d41a;b", "\u{1d41a}b", "\u{1d41b}b", "**x.**&#119835;b"],
    ["**x.**&eacute;t\u00e9", "&eacute;t\u00e9", "\u00e9t\u00e9", "at\u00e9", "**x.**&#97;t\u00e9"],
    // Markup that a plain letter would pair differently (review of #688).
    ["**Note.**&#98;&#99;**.**", "&#98;&#99;", "bc", "dc", "**Note.**&#100;&#99;**.**"],
    [
      "**\u0b85\u0bb5\u0ba9\u0bcd.**&#2960;&#2965;&#3021;**.**",
      "&#2960;&#2965;&#3021;",
      "\u0b90\u0b95\u0bcd",
      "\u0b92\u0b95\u0bcd",
      "**\u0b85\u0bb5\u0ba9\u0bcd.**&#2962;\u0b95&#3021;**.**",
    ],
    [
      "**(1)**&#2986;&#2975;&#3021;**(2)**",
      "&#2986;&#2975;&#3021;",
      "\u0baa\u0b9f\u0bcd",
      "\u0baa\u0b9f\u0bcd\u0b9f\u0bc1",
      "**(1)**&#2986;\u0b9f\u0bcd\u0b9f&#3009;**(2)**",
    ],
    [
      "**\u597d\u3002**&#20320;**\u5417**",
      "&#20320;",
      "\u4f60",
      "\u6211",
      "**\u597d\u3002**&#25105;**\u5417**",
    ],
    ["*x.*&#98;&#99;*.y*", "&#98;&#99;", "bc", "dc", "*x.*&#100;&#99;*.y*"],
    ["~~x.~~&#98;&#99;~~.y~~", "&#98;&#99;", "bc", "dc", "~~x.~~&#100;&#99;~~.y~~"],
    ["***a.** b.*&#99;**.**", "&#99;", "c", "d", "***a.** b.*&#100;**.**"],
    ["[**x.**&#98;c](u) z", "&#98;c", "bc", "dc", "[**x.**&#100;c](u) z"],
    [
      "| a | b |\n| - | - |\n| **x.**&#98;c | d |",
      "&#98;c",
      "bc",
      "dc",
      "| a | b |\n| - | - |\n| **x.**&#100;c | d |",
    ],
    // No marker beside it: plain letters do.
    ["ok &#104;appy", "&#104;appy", "happy", "sappy", "ok sappy"],
    ["ok k&#x301;e", "k&#x301;e", "k\u0301e", "ke", "ok ke"],
    ["ok a&#x200d;b", "a&#x200d;b", "a\u200db", "ab", "ok ab"],
    // Several codes in a row (Fieldworks-Markdown#162: the whole grapheme at an emphasis edge).
    [
      "\u0bb5\u0bc0\u0b9f\u0bcd&#2975;&#3009;**.x**",
      "\u0bb5\u0bc0\u0b9f\u0bcd&#2975;&#3009;",
      "\u0bb5\u0bc0\u0b9f\u0bcd\u0b9f\u0bc1",
      "\u0bb5\u0bc0\u0b9f\u0bcd\u0b9f\u0bc2",
      "\u0bb5\u0bc0\u0b9f\u0bcd\u0b9f&#3010;**.x**",
    ],
    ["[**x.**&#98;c]{lang=ta}", "&#98;c", "bc", "dc", "[**x.**&#100;c]{lang=ta}"],
    ["- one\n\n- **x.**&#98;c", "&#98;c", "bc", "dc", "- one\n\n- **x.**&#100;c"],
  ])("%j", (text, raw, word, choice, want) => {
    const got = fix(text, raw, word, choice);
    expect(got).toBe(want);
    expect(read(got as string)).toEqual(read(text).map((t) => t.replace(word, choice)));
    expect(html.render(got as string)).toBe(html.render(text).replace(word, choice));
  });

  it("changes no markup, whatever stands around the word", () => {
    const pieces = ["**", "*", "_", "~~", "x.", "(y)", "a", " ", "."];
    let seed = 7;
    const pick = (n: number) => {
      seed = (seed * 48271) % 2147483647;
      return seed % n;
    };
    const some = () => Array.from({ length: pick(5) }, () => pieces[pick(pieces.length)]).join("");
    const raws = ["&#98;&#99;", "&#98;c", "b&#99;", "&#98;q&#99;"];
    let written = 0;
    for (let n = 0; n < 4000; n++) {
      const raw = raws[pick(raws.length)] as string;
      const text = `${some()}${raw}${some()}`;
      const word = raw.replace("&#98;", "b").replace("&#99;", "c");
      const got = fix(text, raw, word, "dg");
      if (got === undefined) continue;
      written++;
      expect([text, html.render(got)]).toEqual([text, html.render(text).replace(word, "dg")]);
    }
    expect(written).toBeGreaterThan(1000);
  });

  it.each([
    ["bold starting mid-word", "ab**c**", "ab**c**", "abc"],
    ["bold ending mid-word", "**un-**&#104;appy", "un-**&#104;appy", "un-happy"],
    [
      "a hyphenated word with several codes",
      "\u0bb5\u0bc0\u0b9f\u0bcd&#2975;&#3009;**-\u0b87\u0bb2\u0bcd**",
      "\u0bb5\u0bc0\u0b9f\u0bcd&#2975;&#3009;**-\u0b87\u0bb2\u0bcd",
      "\u0bb5\u0bc0\u0b9f\u0bcd\u0b9f\u0bc1-\u0b87\u0bb2\u0bcd",
    ],
    ["a link", "[a](u)&#98;", "a](u)&#98;", "ab"],
    ["another word", "ok &#104;appy", "&#104;appy", "sappy"],
    ["half a reference", "ok &#104;appy", "#104;appy", "happy"],
    [
      "a block too long to read per menu",
      `${"a ".repeat(MAX_WRITABLE_CHARS / 2)}&#98;`,
      "&#98;",
      "b",
    ],
  ])("refuses %s", (_name, text, raw, word) => {
    expect(fix(text, raw, word, "z")).toBeUndefined();
  });

  it("refuses a choice that would be markup", () => {
    expect(fix("ok &#98;c", "&#98;c", "bc", "*c*")).toBeUndefined();
  });

  it("takes only Markdown and fwmd", () => {
    expect(writerOf("<a>&#98;</a>", "a.xml")).toBeUndefined();
  });
});
