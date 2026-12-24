import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  formatFor,
  fwmdExtractor,
  isSearchable,
  markdownExtractor,
  PROSE_DOCUMENT_SELECTOR,
  plainTextExtractor,
  SEARCHABLE_EXTENSIONS,
  usfmExtractor,
} from "../src/index.ts";

const texts = (xs: { text: string }[]) => xs.map((s) => s.text);
const here = dirname(fileURLToPath(import.meta.url));

describe("plain text", () => {
  it("splits paragraphs and keeps CRLF inside them", () => {
    const raw = "One two\r\nthree.\r\n\r\n  Four  \n\n\nFive";
    const spans = plainTextExtractor.extract(raw).spans;
    expect(texts(spans)).toEqual(["One two\r\nthree.", "Four", "Five"]);
    for (const s of spans) expect(raw.slice(...s.raw)).toBe(s.text);
    expect(spans[1]?.map.toRaw(0)).toBe(raw.indexOf("Four"));
    expect(spans[0]?.languages).toBeUndefined();
  });

  it("counts UTF-16 units for astral characters and combining marks", () => {
    const raw = "a😀éz";
    const [s] = plainTextExtractor.extract(raw).spans;
    expect(s?.text.length).toBe(6);
    expect(s?.map.toRaw(3)).toBe(3);
    expect(s?.map.rangeToRaw([1, 3])).toEqual([1, 3]);
  });
});

describe("markdown", () => {
  it("reads a paragraph of 300,000 characters (a word list with no blank line) (#238)", () => {
    const raw = `${Array.from({ length: 40_000 }, (_, i) => `w${i}`).join("\n")}\n`;
    const { spans, diagnostics } = markdownExtractor.extract(raw);
    expect(diagnostics).toEqual([]);
    expect(spans).toHaveLength(1);
    expect(spans[0]?.text.length).toBeGreaterThan(raw.length - 10);
  }, 60_000);

  it("joins inline markup into one span with a correct map", () => {
    const raw = "x **wo**rd y";
    const [s] = markdownExtractor.extract(raw).spans;
    expect(s?.text).toBe("x word y");
    expect(s?.map.rangeToRaw([2, 6])).toEqual([4, 10]); // "word" spans "wo**rd"
    expect(s?.map.rangeToRaw([2, 4])).toEqual([4, 6]); // "wo" stops before "**"
    expect(s?.map.toRaw(4)).toBe(8);
  });

  it("handles nested emphasis", () => {
    const raw = "a *b **c** d* e";
    const [s] = markdownExtractor.extract(raw).spans;
    expect(s?.text).toBe("a b c d e");
    expect(raw[s?.map.toRaw(4) ?? 0]).toBe("c");
  });

  it("decodes entities and escapes with ranges covering the whole escape", () => {
    const raw = "R&amp;D \\*not\\* em &#x1F600; ok";
    const [s] = markdownExtractor.extract(raw).spans;
    expect(s?.text).toBe("R&D *not* em \u{1F600} ok");
    expect(s?.map.rangeToRaw([1, 2])).toEqual([1, 6]);
    expect(s?.map.rangeToRaw([4, 9])).toEqual([raw.indexOf("\\*not"), raw.indexOf("\\* em") + 2]);
    const at = s?.text.indexOf("\u{1F600}") ?? 0;
    expect(s?.map.rangeToRaw([at, at + 2])).toEqual([raw.indexOf("&#x"), raw.indexOf("&#x") + 9]);
  });

  it("skips code, inline code, URLs, link targets, front matter and HTML", () => {
    const raw = [
      "---",
      "title: Not prose",
      "---",
      "",
      "# Heading here",
      "",
      "See [the guide](https://example.org/guide) and `inline code` now <b>bold</b> end.",
      "",
      "```",
      "fenced code",
      "```",
      "",
      "<div>html block</div>",
      "",
      "![alt text](pic.png) tail",
    ].join("\n");
    const spans = markdownExtractor.extract(raw).spans;
    expect(texts(spans)).toEqual([
      "Heading here",
      "See the guide and",
      "now",
      "bold",
      "end.",
      "tail",
    ]);
    expect(raw.slice(...(spans[1]?.raw ?? [0, 0]))).toBe(
      "See [the guide](https://example.org/guide) and",
    );
  });

  it("does not drift on CRLF", () => {
    const raw = "first line\r\nsecond line\r\n\r\nthird";
    const spans = markdownExtractor.extract(raw).spans;
    expect(spans).toHaveLength(2);
    const [a, b] = spans;
    expect(raw[a?.map.toRaw(a.text.indexOf("second")) ?? 0]).toBe("s");
    expect(b?.text).toBe("third");
    expect(raw.slice(...(b?.raw ?? [0, 0]))).toBe("third");
  });

  it("keeps astral characters and combining marks aligned", () => {
    const raw = "**😀** é *x*";
    const [s] = markdownExtractor.extract(raw).spans;
    expect(s?.text).toBe("😀 é x");
    expect(s?.map.toRaw(3)).toBe(raw.indexOf("e"));
    expect(s?.map.rangeToRaw([0, 2])).toEqual([2, 4]);
  });
});

describe("fwmd", () => {
  it("extracts the mixed-scripts .fw.md file with language runs and no attribute syntax", () => {
    const raw = readFileSync(join(here, "fixtures/mixed-scripts.fw.md"), "utf8");
    const spans = fwmdExtractor.extract(raw).spans;
    const find = (t: string) => spans.find((s) => s.text === t);
    expect(find("GDR-30 Loanwords from Arabic")).toBeDefined();
    expect(find("كتاب")?.languages).toEqual(["ar"]);
    expect(find("kitabu")?.languages).toEqual(["qaa"]);
    expect(find("The word")?.languages).toBeUndefined();
    // The gloss fence's \tx tier is the example's word line: its words, in the tag's language (#332).
    expect(find("kitabu changu")?.languages).toEqual(["qaa"]);
    for (const s of spans) {
      expect(s.text).not.toMatch(/[{}[\]]|lang=|:::|fwmd:/);
      expect(s.raw[0]).toBeLessThan(s.raw[1]);
    }
    const ar = find("كتاب");
    expect(raw.slice(...(ar?.map.rangeToRaw([0, 4]) ?? [0, 0]))).toBe("كتاب");
    // Entity inside a bracketed span: "&#x20;" decodes to a space and is trimmed from the run edge.
    expect(spans.some((s) => s.text === "هذه كلمة")).toBe(true);
    expect(spans.some((s) => s.text === "See kitabu and the notes.")).toBe(true);
    expect(spans.some((s) => s.text.includes("objects/") || s.text.includes("tool="))).toBe(false);
  });

  it("reads the \\tx tier of a gloss fence in its tag's language and no other tier (#332)", () => {
    const raw =
      "---\nfwmd: 1\nvernacular: seh\nanalysis: en\n---\n\n```{.gloss #g}\n\\tx-ta  சென்றான் வந்தான்\n\\mb-ta  செல்-ற்-ஆன் வா\n\\ge-en  go-PST-3SG come\n\\ft-en  he went\n```\n\n```{.gloss}\n\\tx  ndapita\n```\n";
    const spans = fwmdExtractor.extract(raw).spans;
    expect(spans.map((s) => [s.text, s.languages])).toEqual([
      ["சென்றான் வந்தான்", ["ta"]],
      ["ndapita", ["seh"]],
    ]);
    for (const s of spans) expect(raw.slice(...s.raw)).toBe(s.text);
  });

  it("does not treat escaped brackets as markup", () => {
    const [a] = fwmdExtractor.extract("[\\[x\\]]{lang=ar}").spans;
    expect(a?.text).toBe("[x]");
    expect(a?.languages).toEqual(["ar"]);
    const [b] = fwmdExtractor.extract("\\[a\\]\\{lang=x\\} done").spans;
    expect(b?.text).toBe("[a]{lang=x} done");
    expect(b?.languages).toBeUndefined();
  });
});

describe("robustness", () => {
  it("keeps text after a NUL", () => {
    const spans = markdownExtractor.extract("a\u0000b more words").spans;
    expect(spans.map((s) => s.text)).toEqual(["a\uFFFDb more words"]);
  });

  it("emits one span per table cell, never a pipe", () => {
    const raw = "| a | b |\n|---|---|\n| c d | e\\|f |";
    const spans = markdownExtractor.extract(raw).spans;
    expect(texts(spans)).toEqual(["a", "b", "c d", "e|f"]);
    expect(raw.slice(...(spans[0]?.raw ?? [0, 0]))).toBe("a");
    expect(spans[3]?.map.rangeToRaw([1, 2])).toEqual([
      raw.indexOf("\\|") + 1,
      raw.indexOf("\\|") + 2,
    ]);
  });

  it("rejects ranges past the end", () => {
    const [s] = plainTextExtractor.extract("abc").spans;
    expect(() => s?.map.rangeToRaw([0, 4])).toThrow(RangeError);
  });
});

describe("usfm", () => {
  const raw = [
    "\\id GEN Genesis",
    "\\h Genesis",
    "\\mt1 The Book",
    "\\c 1",
    "\\s1 In the beginning",
    "\\r (John 1.1)",
    "\\p",
    '\\v 1 God made~the \\w heaven|lemma="sky"\\w* and\\f + \\fr 1.1 \\ft a note\\f* earth.',
    "\\v 2 It was \\+nd dark\\+nd*.\\x - \\xo 1.1 \\xt Jn 1.1\\x*",
    '\\q1 Poem line\\fig cap|src="a.jpg"\\fig* end //ing',
    "\\ts\\*",
    '\\qt-s |sid="q1"\\*Quoted\\qt-e\\*',
  ].join("\n");

  it("skips markers and non-prose, one span per paragraph, with roles and note bodies", () => {
    const spans = usfmExtractor.extract(raw).spans;
    // Document order; a note span follows the paragraph that holds it.
    expect(spans.map((s) => [s.role ?? "prose", s.text])).toEqual([
      ["label", "Genesis"],
      ["prose", "The Book"],
      ["prose", "In the beginning"],
      ["prose", "God made\u00A0the heaven and earth.\nIt was dark."],
      ["note", "a note"],
      ["prose", "Poem line"],
      ["caption", "cap"],
      ["prose", "end ing"],
      ["prose", "Quoted"],
    ]);
    // Every span's raw range is inside the file and starts at its first character.
    for (const s of spans) {
      expect(s.raw[0]).toBeLessThanOrEqual(s.map.toRaw(0));
      expect(raw[s.map.toRaw(0)]).toBe(s.text[0] === "\u00A0" ? "~" : s.text[0]);
    }
    const note = spans[4];
    expect(raw.slice(...(note?.map.rangeToRaw([0, 6]) ?? [0, 0]))).toBe("a note");
  });

  it("handles markers new in USFM 3.1: \\ef \\efe \\ex notes, \\cat tags, \\efm, \\liv1-5", () => {
    const study =
      "\\p A\\ef + \\cat people\\cat*\\fr 1.1 \\ft study note\\ef* B\\efe + \\ft end\\efe* C";
    const spans = usfmExtractor.extract(study).spans;
    expect(spans.map((s) => [s.role ?? "prose", s.text])).toEqual([
      ["prose", "A B C"],
      ["note", "study note"],
      ["note", "end"],
    ]);
    expect(
      usfmExtractor.extract("\\p X\\ex - \\xo 1.1 \\ft extra\\ex* Y").spans.map((s) => s.text),
    ).toEqual(["X Y", "extra"]);
    expect(texts(usfmExtractor.extract("\\p A \\ef + \\efm 1.1 \\ft n\\ef* b").spans)).toEqual([
      "A  b",
      "n",
    ]);
    expect(
      texts(usfmExtractor.extract("\\li1 \\liv1 one\\liv1* two \\liv5 five\\liv5*").spans),
    ).toEqual(["one two five"]);
  });

  it("keeps USFM 3.0 markers absent from the 3.1 table as characters", () => {
    const xt = usfmExtractor.extract("\\p A \\x - \\xo 1 \\xtSee Gen 1\\xtSee* \\xt Ex\\x* B");
    expect(xt.diagnostics).toEqual([]);
    expect(texts(xt.spans)).toEqual(["A  B"]);
    const fs = usfmExtractor.extract("\\p A \\f + \\ft note \\fs summary\\fs* more\\f* B");
    expect(fs.diagnostics).toEqual([]);
    expect(fs.spans.map((s) => [s.role ?? "prose", s.text])).toEqual([
      ["prose", "A  B"],
      ["note", "note summary more"],
    ]);
    const bare = usfmExtractor.extract("\\p A \\f + \\ft note \\fs summary\\f* B");
    expect(bare.diagnostics).toEqual([]);
    expect(texts(bare.spans)).toEqual(["A  B", "note summary"]);
    expect(texts(usfmExtractor.extract("\\p A \\wr Gen 1\\wr* B").spans)).toEqual(["A Gen 1 B"]);
    expect(texts(usfmExtractor.extract("\\p A \\wr Gen 1 B").spans)).toEqual(["A Gen 1 B"]);
  });

  it("keeps table cells and unclosed \\liv1 in their paragraph", () => {
    expect(texts(usfmExtractor.extract("\\tr \\th1 Head \\tc1 Cell").spans)).toEqual(["Head Cell"]);
    expect(texts(usfmExtractor.extract("\\li1 \\liv1 one\\li2 two").spans)).toEqual(["one", "two"]);
    expect(texts(usfmExtractor.extract("\\li1 a \\liv1 one more").spans)).toEqual(["a one more"]);
  });

  it("maps decoded ranges back across skipped notes", () => {
    const spans = usfmExtractor.extract(raw).spans;
    const p = spans[3];
    const at = p?.text.indexOf("earth") ?? 0;
    expect(raw.slice(...(p?.map.rangeToRaw([at, at + 5]) ?? [0, 0]))).toBe("earth");
    const h = p?.text.indexOf("heaven") ?? 0;
    expect(raw.slice(...(p?.map.rangeToRaw([h, h + 6]) ?? [0, 0]))).toBe("heaven");
    expect(raw[p?.map.toRaw(8) ?? 0]).toBe("~");
  });

  it("copes with CRLF, unclosed notes and an empty file", () => {
    expect(texts(usfmExtractor.extract("\\p\r\nHello \\f + note").spans)).toEqual([
      "Hello",
      "note",
    ]);
    // An unclosed note ends at the next verse, chapter or paragraph marker.
    expect(
      texts(usfmExtractor.extract("\\p Hi \\f + \\ft oops\n\\v 2 Kept verse\n\\v 3 more").spans),
    ).toEqual(["Hi Kept verse\nmore", "oops"]);
    expect(texts(usfmExtractor.extract("\\p Hi \\f + \\ft oops\n\\q1 Poem").spans)).toEqual([
      "Hi",
      "oops",
      "Poem",
    ]);
    expect(usfmExtractor.extract("").spans).toEqual([]);
    expect(usfmExtractor.extract("\\id MAT\r\n\\p\r\nA\r\nB").spans[0]?.text).toBe("A\r\nB");
  });

  it("keeps prose after a \\cp line and drops the label", () => {
    expect(texts(usfmExtractor.extract("\\c 1\n\\cp A\n\\p\n\\v 1 Hello world.").spans)).toEqual([
      "Hello world.",
    ]);
  });

  it("applies | attribute skipping only inside an open character marker", () => {
    expect(texts(usfmExtractor.extract("\\p a|b \\nd Lord\\nd* c").spans)).toEqual(["a|b Lord c"]);
    expect(texts(usfmExtractor.extract('\\p \\w gloss|lemma="x"\\w* y').spans)).toEqual([
      "gloss y",
    ]);
  });

  it("keeps // inside words and URLs, drops the optional break", () => {
    expect(texts(usfmExtractor.extract("\\p see http://example.org/x end //next").spans)).toEqual([
      "see http://example.org/x end next",
    ]);
  });

  it("treats a marker with a matching closer as a character marker; \\ior is dropped", () => {
    expect(texts(usfmExtractor.extract("\\p A \\xyz foo\\xyz* c").spans)).toEqual(["A foo c"]);
    expect(texts(usfmExtractor.extract("\\p A \\ior 1:1\\ior* c").spans)).toEqual(["A  c"]);
  });

  it("keeps verse boundaries between words and drops \\restore", () => {
    const raw = "\\p ok\\v 2 Next. \\v 3 \\w Third\\w*\n\\v 4 Four\n\\restore note\n\\p Z";
    const [s, z] = usfmExtractor.extract(raw).spans;
    expect(s?.text).toBe("ok Next. Third\nFour");
    expect(z?.text).toBe("Z");
    const i = s?.text.indexOf(" Next") ?? 0;
    expect(raw.slice(...(s?.map.rangeToRaw([i, i + 1]) ?? [0, 0]))).toBe("\\v 2 ");
  });

  it("treats \\lit as a paragraph marker", () => {
    expect(texts(usfmExtractor.extract("\\p text\n\\lit Amen\n\\p more").spans)).toEqual([
      "text",
      "Amen",
      "more",
    ]);
  });

  it("extracts \\h, \\toc1, \\toc2 and \\cl as own spans, drops \\toc3 and references", () => {
    const raw =
      "\\id GEN\n\\h Genesis\n\\toc1 The Book of Genesis\n\\toc2 Genesis\n\\toc3 Gen\n\\mr (1-2)\n\\c 1\n\\cl Chapter One\n\\p Text\n\\r (Jn 1.1)\n";
    expect(usfmExtractor.extract(raw).spans.map((s) => [s.role ?? "prose", s.text])).toEqual([
      ["label", "Genesis"],
      ["label", "The Book of Genesis"],
      ["label", "Genesis"],
      ["label", "Chapter One"],
      ["prose", "Text"],
    ]);
  });

  it("extracts the \\fig caption as its own span: USFM 3 text before |, legacy sixth field", () => {
    const v3 = '\\p Before \\fig A lamb|src="a.jpg" size="col"\\fig* after.';
    const spans = usfmExtractor.extract(v3).spans;
    expect(texts(spans)).toEqual(["Before", "A lamb", "after."]);
    expect(v3.slice(...(spans[1]?.map.rangeToRaw([2, 6]) ?? [0, 0]))).toBe("lamb");
    const legacy = "\\p x \\fig DESC|a.jpg|col|1:1|(c)|The caption|1.1\\fig* y";
    expect(texts(usfmExtractor.extract(legacy).spans)).toEqual(["x", "The caption", "y"]);
    expect(texts(usfmExtractor.extract('\\p \\fig |src="a.jpg"\\fig* z').spans)).toEqual(["z"]);
  });
  it("extracts footnote and cross-reference bodies as note spans, without callers or references", () => {
    const raw =
      "\\p A\\f + \\fr 1.1 \\ft Or \\+nd Lord\\+nd* said \\fq quoted\\f* b\\x - \\xo 1.1 \\xta see also \\xt Jn 1.1\\x* c" +
      "\\fe \\ft end\\fe*\\ef - \\fr 2 \\fv 3\\fv* \\ft extra\\ef*\\x - \\xo 1.1 \\xt Jn 1.1\\x*";
    const spans = usfmExtractor.extract(raw).spans;
    expect(spans.map((s) => [s.role ?? "prose", s.text])).toEqual([
      ["prose", "A b c"],
      ["note", "Or Lord said quoted"],
      ["note", "see also"],
      ["note", "end"],
      ["note", "extra"],
    ]);
    const n = spans[1];
    const at = n?.text.indexOf("Lord") ?? 0;
    expect(raw.slice(...(n?.map.rangeToRaw([at, at + 4]) ?? [0, 0]))).toBe("Lord");
    expect(raw.slice(...(spans[2]?.map.rangeToRaw([0, 3]) ?? [0, 0]))).toBe("see");
  });

  it("reports unclosed notes and figures as warnings pointing at the marker", () => {
    const raw = '\\p Hi \\f + \\ft oops\n\\q1 Poem \\fig cap|src="a"';
    const { diagnostics } = usfmExtractor.extract(raw);
    expect(diagnostics.map((d) => [d.severity, d.code, raw.slice(d.raw[0], d.raw[0] + 2)])).toEqual(
      [
        ["warning", "usfm.unclosed-note", "\\f"],
        ["warning", "usfm.unclosed-marker", "\\f"],
      ],
    );
    expect(diagnostics[0]?.message).toMatch(/\\f/);
    expect(usfmExtractor.extract("\\p Hi \\f + \\ft ok\\f* there").diagnostics).toEqual([]);
  });
  it("skips | only inside a character marker with a closer in a note", () => {
    const note = (raw: string) =>
      usfmExtractor
        .extract(raw)
        .spans.filter((s) => s.role === "note")
        .map((s) => s.text);
    expect(note("\\p A\\f + \\ft Use a | bar in text.\\f* B")).toEqual(["Use a | bar in text."]);
    expect(note('\\p A\\f + \\ft see \\w word|lemma="x"\\w* here\\f* B')).toEqual([
      "see word here",
    ]);
  });

  it("drops // breaks, stray closers and doubled spaces in notes", () => {
    const note = (raw: string) =>
      usfmExtractor
        .extract(raw)
        .spans.filter((s) => s.role === "note")
        .map((s) => s.text);
    expect(note("\\p A\\f + \\ft one//two and // three\\f* B")).toEqual(["one//two and three"]);
    expect(note("\\p A\\f + \\ft see\\*\\f* B")).toEqual(["see"]);
    expect(note("\\p A\\x - \\xta see \\xt Gen 1:2\\xt* done\\x* B")).toEqual(["see done"]);
  });

  it("drops attributes on non-qt milestones in prose and notes", () => {
    expect(texts(usfmExtractor.extract('\\p a \\k-s |sid="k1"\\*word\\k-e\\* b').spans)).toEqual([
      "a word b",
    ]);
    expect(
      texts(usfmExtractor.extract('\\p a \\zfoo-s |bar="baz"\\*word\\zfoo-e\\* b').spans),
    ).toEqual(["a word b"]);
    expect(
      texts(
        usfmExtractor.extract('\\p a \\f + \\ft hi \\zfoo-s |bar="baz"\\*mid\\zfoo-e\\* end\\f* b')
          .spans,
      ),
    ).toEqual(["a  b", "hi mid end"]);
  });

  it("closes unclosed \\f, \\fig, and \\ca at \\tr while keeping \\tr cell text", () => {
    const unclosedNote = usfmExtractor.extract("\\p Hi \\f + \\ft oops\n\\tr \\tc1 Cell");
    expect(unclosedNote.spans.map((s) => [s.role ?? "prose", s.text])).toEqual([
      ["prose", "Hi"],
      ["note", "oops"],
      ["prose", "Cell"],
    ]);
    expect(unclosedNote.diagnostics.map((d) => d.code)).toEqual(["usfm.unclosed-note"]);

    const unclosedFig = usfmExtractor.extract('\\p Hi \\fig cap|src="a"\n\\tr \\tc1 Cell');
    expect(unclosedFig.spans.map((s) => [s.role ?? "prose", s.text])).toEqual([
      ["prose", "Hi"],
      ["caption", "cap"],
      ["prose", "Cell"],
    ]);
    expect(unclosedFig.diagnostics.map((d) => d.code)).toEqual(["usfm.unclosed-marker"]);

    const unclosedCa = usfmExtractor.extract("\\p Hi \\ca 2\n\\tr \\tc1 Cell");
    expect(unclosedCa.spans.map((s) => [s.role ?? "prose", s.text])).toEqual([
      ["prose", "Hi"],
      ["prose", "Cell"],
    ]);
  });
});

describe("FWMD language on spans and divs (#316)", () => {
  const fm = (body: string) => `---\nfwmd: 1\n${body}---\n\n`;
  const langs = (raw: string) =>
    fwmdExtractor.extract(raw).spans.map((s) => [s.text, s.languages] as const);

  it("leaves unmarked text without a language: it is neither analysis nor the host's vernacular", () => {
    expect(
      langs(`${fm('analysis: "en"\nvernacular: "ta"\n')}Plain [மரம்]{lang=ta} text.\n`),
    ).toEqual([
      ["Plain", undefined],
      ["மரம்", ["ta"]],
      ["text.", undefined],
    ]);
  });
  it(".v takes the front matter's vernacular and .a its analysis", () => {
    const raw = `${fm('vernacular: "ta-IN"\nanalysis: "en"\n')}[மரம்]{.v} and [tree]{.a}\n`;
    expect(langs(raw)).toEqual([
      ["மரம்", ["ta-IN"]],
      ["and", undefined],
      ["tree", ["en"]],
    ]);
  });
  it(".v with no vernacular and .a with no analysis give the FWMD diagnostic and no language", () => {
    const raw = `${fm("")}[மரம்]{.v} [tree]{.a}\n`;
    const r = fwmdExtractor.extract(raw);
    // Neither has a language, so nothing ends a word between them: one span.
    expect(r.spans.map((s) => [s.text, s.languages])).toEqual([["மரம் tree", undefined]]);
    expect(r.diagnostics.map((d) => [d.severity, d.code, raw.slice(...d.raw)])).toEqual([
      ["error", "fwmd.lang.no-vernacular", ".v"],
      ["error", "fwmd.lang.no-analysis", ".a"],
    ]);
  });
  it("a div with lang= gives its paragraphs and table cells that language; a span inside wins", () => {
    const raw = `${fm("")}before\n\n::: {lang=ar dir=rtl}\n\nمرحبا [word]{lang=en}\n\n| a | b |\n|---|---|\n| x | y |\n\n:::\n\nafter\n`;
    expect(langs(raw)).toEqual([
      ["before", undefined],
      ["مرحبا", ["ar"]],
      ["word", ["en"]],
      ["a", ["ar"]],
      ["b", ["ar"]],
      ["x", ["ar"]],
      ["y", ["ar"]],
      ["after", undefined],
    ]);
  });
  it("nested divs: the inner lang wins, and a div without lang keeps the outer one", () => {
    const raw = `::: {lang=ar}\n\nA\n\n::: {lang=ta}\n\nB\n\n:::\n\nC\n\n::: {.interlinear}\n\nD\n\n:::\n\n:::\n\nE\n`;
    expect(langs(`${fm("")}${raw}`).map(([t, l]) => `${t}:${l?.[0]}`)).toEqual([
      "A:ar",
      "B:ta",
      "C:ar",
      "D:ar",
      "E:undefined",
    ]);
  });
  it("refuses ws=: the span has no language", () => {
    expect(langs(`${fm("")}[x]{ws=ta}\n`)).toEqual([["x", undefined]]);
  });
});

describe("the format table", () => {
  it("reads a file another extension calls usfm, whatever its name", () => {
    expect(formatFor("MAT.ptx", "usfm")).toEqual({ extractor: usfmExtractor });
    expect(formatFor("untitled", "usfm")).toEqual({ extractor: usfmExtractor });
    expect(isSearchable("MAT.ptx", "usfm")).toBe(true);
    expect(isSearchable("MAT.ptx")).toBe(false);
    expect(PROSE_DOCUMENT_SELECTOR).toContainEqual({ language: "usfm" });
  });
  it("picks the longest extension, then the language id, else nothing", () => {
    expect(formatFor("a.fw.md")).toEqual({ extractor: fwmdExtractor });
    expect(formatFor("a.fwmd")).toEqual({ extractor: fwmdExtractor });
    expect(formatFor("a.fwmd.json")).toBeUndefined(); // the sidecar of a .fwmd file is not the user's text
    // The editor calls a .fw.md file Markdown now; the extension still decides.
    expect(formatFor("a.fw.md", "markdown")).toEqual({ extractor: fwmdExtractor });
    expect(formatFor("A.MD")).toEqual({ extractor: markdownExtractor });
    expect(formatFor("a.ts")).toEqual({ code: "typescript" });
    expect(formatFor("untitled", "python")).toEqual({ code: "python" });
    expect(formatFor("a.bin")).toBeUndefined();
    // A .md file is FWMD when its front matter says so, whatever its name (R-L1-13).
    expect(formatFor("notes.md", "markdown", "---\nfwmd: 1\n---\n\nText\n")).toEqual({
      extractor: fwmdExtractor,
    });
    expect(formatFor("notes.md", "markdown", "---\ntitle: x\n---\n\nText\n")).toEqual({
      extractor: markdownExtractor,
    });
    expect(SEARCHABLE_EXTENSIONS).toContain("md");
    expect(SEARCHABLE_EXTENSIONS).toContain("fwmd");
    expect(SEARCHABLE_EXTENSIONS).not.toContain("fw.md");
  });
  it("never reads a .fw.md sidecar as text, whatever the language id (#252)", () => {
    expect(formatFor("notes/phonology.fw.md.json")).toBeUndefined();
    expect(formatFor("C:\\w\\Phonology.FW.MD.JSON", "json")).toBeUndefined();
    expect(isSearchable("a/b.fw.md.json")).toBe(false);
    // Other JSON stays readable, including a name that only ends alike.
    expect(formatFor("a.json")).toBeDefined();
    expect(formatFor("fw.md.json.json")).toBeDefined();
    expect(formatFor("a.fw.md")).toEqual({ extractor: fwmdExtractor });
  });
});
