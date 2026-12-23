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
    ["a link inside the word", "**a**[b](u)", "a**[b", "ab"],
    ["code inside the word", "a`b`", "a`b", "ab"],
    ["a span's attributes inside the word", "[a]{lang=ta}b", "a]{lang=ta}b", "ab"],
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

  it("refuses a letter that would have to be a code at one end and not at the other", () => {
    expect(fix("*x.*b&#99;*.y*", "b&#99;", "bc", "d")).toBeUndefined();
    expect(fix("***a-***b&#99;***.***", "b&#99;", "bc", "d")).toBeUndefined();
  });

  it("reads a bold word of one stretch as before", () => {
    expect(fix("**abc**", "abc", "abc", "abd")).toBe("**abd**");
  });

  it("refuses a choice that would be markup", () => {
    expect(fix("ok &#98;c", "&#98;c", "bc", "*c*")).toBeUndefined();
  });

  it("takes only Markdown and fwmd", () => {
    expect(writerOf("<a>&#98;</a>", "a.xml")).toBeUndefined();
  });
});

describe("writing over a word with bold or italic inside it (#686)", () => {
  /** Which letters of the rendered text are bold, italic or struck through, one mask per letter. */
  const marks = (text: string): string[] => {
    const out: string[] = [];
    for (const block of html.parse(text, {}))
      for (const t of block.children ?? []) {
        if (t.type === "text" || t.type === "text_special")
          for (const c of t.content) out.push(`${c}${[...open].sort().join("")}`);
        else if (t.nesting === 1) open.push(t.tag[0] as string);
        else if (t.nesting === -1) open.splice(open.lastIndexOf(t.tag[0] as string), 1);
      }
    return out;
  };
  const open: string[] = [];

  /** `[file, the word's file text, the word, the choice, the file after]` */
  const fixed: [string, string, string, string, string][] = [
    // A letter more, away from the marker.
    ["**un-**&#104;apy", "un-**&#104;apy", "un-hapy", "un-happy", "**un-**&#104;appy"],
    // The letter after a marker keeps the code the bold needs.
    ["**un-**&#104;appy", "un-**&#104;appy", "un-happy", "un-sappy", "**un-**&#115;appy"],
    ["**un-**&#104;appy", "un-**&#104;appy", "un-happy", "un-happe", "**un-**&#104;appe"],
    // The letter before it.
    ["**un-**&#104;appy", "un-**&#104;appy", "un-happy", "um-happy", "**um-**&#104;appy"],
    ["un**hapy** x", "un**hapy", "unhapy", "unhaqy", "un**haqy** x"],
    ["un**hapy** x", "un**hapy", "unhapy", "unhappy", "un**happy** x"],
    ["a *unn*done", "unn*done", "unndone", "undone", "a *un*done"],
    ["~~kat~~ab", "kat~~ab", "katab", "kitab", "~~kit~~ab"],
    // Tamil: a letter before the marker, and a vowel sign already behind one.
    [
      "**\u0b85\u0bb5\u0ba9\u0bcd-**&#2960;\u0b95\u0bcd",
      "\u0b85\u0bb5\u0ba9\u0bcd-**&#2960;\u0b95\u0bcd",
      "\u0b85\u0bb5\u0ba9\u0bcd-\u0b90\u0b95\u0bcd",
      "\u0b85\u0bb5\u0ba9\u0bcd-\u0b92\u0b95\u0bcd",
      "**\u0b85\u0bb5\u0ba9\u0bcd-**&#2962;\u0b95\u0bcd",
    ],
    [
      "\u0bb5\u0bc0\u0b9f\u0bcd\u0b9f**\u0bc1** x",
      "\u0bb5\u0bc0\u0b9f\u0bcd\u0b9f**\u0bc1",
      "\u0bb5\u0bc0\u0b9f\u0bcd\u0b9f\u0bc1",
      "\u0bb5\u0bc0\u0b9f\u0bcd\u0b9f\u0bc2",
      "\u0bb5\u0bc0\u0b9f\u0bcd\u0b9f**\u0bc2** x",
    ],
    [
      "\u0bb5\u0bbf\u0b9f\u0bcd**\u0b9f\u0bc1** x",
      "\u0bb5\u0bbf\u0b9f\u0bcd**\u0b9f\u0bc1",
      "\u0bb5\u0bbf\u0b9f\u0bcd\u0b9f\u0bc1",
      "\u0bb5\u0bc0\u0b9f\u0bcd\u0b9f\u0bc1",
      "\u0bb5\u0bc0\u0b9f\u0bcd**\u0b9f\u0bc1** x",
    ],
    // The file in one normal form, the choice in the other.
    ["cafe\u0301**tz** x", "cafe\u0301**tz", "caf\u00e9tz", "caf\u00e9ts", "cafe\u0301**ts** x"],
  ];
  it.each(fixed)("%j", (text, raw, word, choice, want) => {
    const got = fix(text, raw, word, choice);
    expect(got).toBe(want);
    const form = (t: string) => t.normalize("NFC");
    expect(read(got as string).map(form)).toEqual(
      read(text).map((t) => form(t).replace(form(word), choice)),
    );
    // As many bold, italic and struck stretches as before, and at least one.
    const tags = (t: string) => (html.render(t).match(/<(strong|em|s)>/g) ?? []).join();
    expect(tags(got as string)).toBe(tags(text));
    expect(tags(text)).not.toBe("");
  });

  it.each([
    ["a letter at a marker", "un**hap**y", "un**hap**y", "unhapy", "unhaply"],
    ["a doubled letter beside a marker", "un**hap**y", "un**hap**y", "unhapy", "unhappy"],
    ["a letter at the word's end, where bold ends", "un**hap**", "un**hap", "unhap", "unhapy"],
    ["a letter at the word's start, where bold starts", "**ha**py", "ha**py", "hapy", "chapy"],
    ["letters on both sides", "un**hapy**", "un**hapy", "unhapy", "imhaqy"],
    ["a change across a marker", "un**hapy**", "un**hapy", "unhapy", "uxxapy"],
    ["which of two letters goes", "ab**bc**", "ab**bc", "abbc", "abc"],
    ["all the letters of a stretch", "a**b**c", "a**b**c", "abc", "ac"],
    ["a space", "un**hapy**", "un**hapy", "unhapy", "unh py"],
    ["a mark behind a marker", "ka**ta**", "ka**ta", "kata", "ka\u0301a"],
    [
      "one letter that would have to be both a code and not",
      "***&#2975;\u0b9f-***\u0b85&#2949;***.***",
      "&#2975;\u0b9f-***\u0b85&#2949;",
      "\u0b9f\u0b9f-\u0b85\u0b85",
      "\u0b9f\u0b9f-\u0b95",
    ],
  ])("offers nothing for %s", (_name, text, raw, word, choice) => {
    expect(fix(text, raw, word, choice)).toBeUndefined();
    expect(writerOf(text)?.holds([text.indexOf(raw), text.indexOf(raw) + raw.length], word)).toBe(
      true,
    );
  });

  it.each([
    ["Latin", ["a", "b", "n", "p", "-", "."], ["x", "q", "p", "-"]],
    [
      "Tamil",
      ["\u0b85", "\u0b9f", "\u0bc1", "\u0bcd", "\u0ba9", "-", "."],
      ["\u0b95", "\u0bc2", "\u0bcd", "\u0b9f"],
    ],
  ])("moves no bold or italic in %s", (_name, letters, news) => {
    let seed = 11;
    const pick = (n: number) => {
      seed = (seed * 48271) % 2147483647;
      return seed % n;
    };
    const any = <T>(list: readonly T[]) => list[pick(list.length)] as T;
    const marker = () => any(["**", "*", "_", "~~", "***"]);
    const code = (c: string) => (pick(5) === 0 ? `&#${c.codePointAt(0)};` : c);
    const stretch = () => Array.from({ length: 1 + pick(3) }, () => any(letters)).join("");
    let count = 0;
    for (let n = 0; n < 30000; n++) {
      const one = marker();
      const parts = [stretch(), stretch(), stretch()];
      const [x, y, z] = parts.map((p) => Array.from(p).map(code).join(""));
      const inside = any([`${x}${one}${y}`, `${x}${one}${y}${marker()}${z}`]);
      const around = () => any(["", "", " ", one, marker(), "a ", "."]);
      const text = `${around()}${inside}${around()}`;
      const writer = writerOf(text);
      const word = read(text)[0];
      const span = fwmdExtractor.extract(text).spans[0];
      if (!writer || !word || !span) continue;
      const choice = Array.from(word);
      const at = pick(choice.length + 1);
      choice.splice(at, pick(3), ...(pick(3) === 0 ? [] : [any(news)]));
      const to = writer.write(span.raw, word, choice.join(""));
      if (to === undefined || word === choice.join("")) continue;
      count++;
      const got = text.slice(0, span.raw[0]) + to + text.slice(span.raw[1]);
      const before = marks(text);
      const after = marks(got);
      let head = 0;
      while (head < before.length && before[head] === after[head]) head++;
      let tail = 0;
      while (tail < before.length - head && before.at(-1 - tail) === after.at(-1 - tail)) tail++;
      // Outside the changed letters nothing differs, and the changed ones keep one set of marks.
      const gone = before.slice(head, before.length - tail);
      const come = after.slice(head, after.length - tail);
      const styles = new Set([...gone, ...come].map((m) => Array.from(m).slice(1).join("")));
      expect([text, got, gone.length <= 3, come.length <= 3, styles.size <= 1]).toEqual([
        text,
        got,
        true,
        true,
        true,
      ]);
      const tags = (t: string) => (t.match(/<(strong|em|s)>/g) ?? []).join();
      expect([text, tags(html.render(got))]).toEqual([text, tags(html.render(text))]);
    }
    expect(count).toBeGreaterThan(500);
  });
});
