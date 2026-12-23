import { describe, expect, it } from "vitest";
import { rewriterOf } from "./coded-word.ts";
import { fwmdExtractor } from "./markdown-extractors.ts";

const read = (text: string) => fwmdExtractor.extract(text).spans.map((s) => s.text);

/** Writes `replacement` over the first `raw` in `text` and returns the new text, or undefined when refused. */
function fix(text: string, raw: string, word: string, replacement: string): string | undefined {
  const at = text.indexOf(raw);
  const to = rewriterOf({ path: "a.fw.md", text })?.()([at, at + raw.length], word, replacement);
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
    // Several codes in a row (Fieldworks-Markdown#162: the whole grapheme at an emphasis edge).
    [
      "\u0bb5\u0bc0\u0b9f\u0bcd&#2975;&#3009;**.x**",
      "\u0bb5\u0bc0\u0b9f\u0bcd&#2975;&#3009;",
      "\u0bb5\u0bc0\u0b9f\u0bcd\u0b9f\u0bc1",
      "\u0bb5\u0bc0\u0b9f\u0bcd\u0b9f\u0bc2",
      "\u0bb5\u0bc0\u0b9f\u0bcd\u0b9f&#3010;**.x**",
    ],
    [
      "**x.**&#2975;&#3009;&#2965;",
      "&#2975;&#3009;&#2965;",
      "\u0b9f\u0bc1\u0b95",
      "\u0b9f\u0bc2\u0b95",
      "**x.**&#2975;\u0bc2\u0b95",
    ],
    // No bold beside it: plain letters do.
    ["ok &#104;appy", "&#104;appy", "happy", "sappy", "ok sappy"],
    // A combining mark and a joiner inside the word.
    ["ok k&#x301;e", "k&#x301;e", "k\u0301e", "ke", "ok ke"],
    ["ok a&#x200d;b", "a&#x200d;b", "a\u200db", "ab", "ok ab"],
    ["[**x.**&#98;c]{lang=ta}", "&#98;c", "bc", "dc", "[**x.**&#100;c]{lang=ta}"],
    ["- one\n\n- **x.**&#98;c", "&#98;c", "bc", "dc", "- one\n\n- **x.**&#100;c"],
  ])("%j", (text, raw, word, choice, want) => {
    const got = fix(text, raw, word, choice);
    expect(got).toBe(want);
    expect(read(got as string)).toEqual(read(text).map((t) => t.replace(word, choice)));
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
  ])("refuses %s", (_name, text, raw, word) => {
    expect(fix(text, raw, word, "z")).toBeUndefined();
  });

  it("reads each of two words beside one marker with the other already written", () => {
    const text = "&#97;**.**&#98;";
    const write = rewriterOf({ path: "a.md", text })?.();
    const first = write?.([0, 5], "a", "c") as string;
    const second = write?.([10, 15], "b", "d") as string;
    expect(read(`${first}**.**${second}`)).toEqual(["c.d"]);
  });

  it("takes only Markdown and fwmd", () => {
    expect(rewriterOf({ path: "a.xml", text: "<a>&#98;</a>" })).toBeUndefined();
  });
});
