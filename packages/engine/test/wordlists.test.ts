import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  compareCodePoints,
  emptyWordListsToml,
  fieldWorksWordListDir,
  formatWordListsToml,
  normalizeWordLists,
  parseWordListsToml,
  WORD_LISTS_FORMAT,
  WordListsError,
  withWords,
  wordListPath,
} from "../src/index.ts";

const HEAD = `format = "${WORD_LISTS_FORMAT}"\nlanguage = "swh"\n`;

describe("word lists under .pangloss", () => {
  it("puts a language's lists at .pangloss/word-lists.<lang>.toml, the project-less one at default (O17)", () => {
    expect(wordListPath("/w", "swh")).toBe(join("/w", ".pangloss", "word-lists.swh.toml"));
    expect(wordListPath("/w", undefined)).toBe(join("/w", ".pangloss", "word-lists.default.toml"));
    expect(wordListPath("/w", "fil-Latn-PH")).toBe(
      join("/w", ".pangloss", "word-lists.fil-Latn-PH.toml"),
    );
    expect(wordListPath("/w", "../x")).toBe(
      join("/w", ".pangloss", "word-lists.~2e~~2e~~2f~x.toml"),
    );
    expect(wordListPath("/w", "a_b")).not.toBe(wordListPath("/w", "a-b"));
  });
});

describe("parseWordListsToml: pangloss-word-lists/v2", () => {
  it("reads the example of word-lists.md: comments, any array layout, one-line arrays", () => {
    const text = `${HEAD}
# words accepted as correct
accepted = [
  "kitabu",
]
# not words of the language; don't flag them
ignored = ["Yerusalemu"]
`;
    expect(parseWordListsToml(text)).toEqual({
      language: "swh",
      accepted: ["kitabu"],
      ignored: ["Yerusalemu"],
    });
  });

  it("ignores a UTF-8 byte order mark and comments at the ends of lines", () => {
    const text = `\uFEFF${HEAD}accepted = [ "b", # second\n "a" ]\nignored = []\n`;
    expect(parseWordListsToml(text)).toEqual({
      language: "swh",
      accepted: ["a", "b"],
      ignored: [],
    });
  });

  it("normalizes to NFD, sorts and removes duplicates, without case folding", () => {
    const text = `${HEAD}accepted = ["caf\u00e9", "cafe\u0301", "Kitabu", "kitabu", "b"]\nignored = []\n`;
    expect(parseWordListsToml(text).accepted).toEqual(["Kitabu", "b", "cafe\u0301", "kitabu"]);
  });

  it("refuses text that is not TOML", () => {
    expect(() => parseWordListsToml("accepted = [")).toThrow(WordListsError);
    expect(() => parseWordListsToml("accepted = [")).toThrow(/not valid TOML/);
  });

  it("refuses a missing, another or non-string format, naming it", () => {
    expect(() => parseWordListsToml('language = "swh"\naccepted = []\nignored = []\n')).toThrow(
      /"format" is missing/,
    );
    expect(() =>
      parseWordListsToml('format = "pangloss-word-lists/v1"\nlanguage = "swh"\n'),
    ).toThrow(/"pangloss-word-lists\/v1" is not the supported "pangloss-word-lists\/v2"/);
  });

  it("refuses an unknown key, a missing member, an empty or padded language", () => {
    expect(() => parseWordListsToml(`${HEAD}accepted = []\nignored = []\nextra = 1\n`)).toThrow(
      /unknown key "extra"/,
    );
    expect(() => parseWordListsToml(`${HEAD}accepted = []\n`)).toThrow(/"ignored" is missing/);
    expect(() => parseWordListsToml(`${HEAD}ignored = []\n`)).toThrow(/"accepted" is missing/);
    expect(() =>
      parseWordListsToml(`format = "${WORD_LISTS_FORMAT}"\naccepted = []\nignored = []\n`),
    ).toThrow(/"language" is missing/);
    expect(() =>
      parseWordListsToml(
        `format = "${WORD_LISTS_FORMAT}"\nlanguage = ""\naccepted = []\nignored = []\n`,
      ),
    ).toThrow(/"language" is empty/);
    expect(() =>
      parseWordListsToml(
        `format = "${WORD_LISTS_FORMAT}"\nlanguage = " swh"\naccepted = []\nignored = []\n`,
      ),
    ).toThrow(/leading or trailing white space/);
  });

  it("refuses a list that is not strings, an entry that is empty or has white space, a word in both lists", () => {
    expect(() => parseWordListsToml(`${HEAD}accepted = [1]\nignored = []\n`)).toThrow(
      /must be a list of strings/,
    );
    expect(() => parseWordListsToml(`${HEAD}accepted = [""]\nignored = []\n`)).toThrow(
      /not a single word/,
    );
    expect(() => parseWordListsToml(`${HEAD}accepted = []\nignored = ["a b"]\n`)).toThrow(
      /"a b" in "ignored" is not a single word/,
    );
    expect(() => parseWordListsToml(`${HEAD}accepted = ["x\\u0085y"]\nignored = []\n`)).toThrow(
      /not a single word/,
    );
    expect(() =>
      parseWordListsToml(`${HEAD}accepted = ["caf\u00e9"]\nignored = ["cafe\u0301"]\n`),
    ).toThrow(/is in both "accepted" and "ignored"/);
  });
});

describe("formatWordListsToml: PanGloss's canonical text", () => {
  it("matches the text import-fieldworks-words writes (pg-cli test, v0.45.0)", () => {
    expect(formatWordListsToml("swh", ["na/me", "embunduki", "chenchihi"], [])).toBe(
      'format = "pangloss-word-lists/v2"\nlanguage = "swh"\naccepted = [\n  "chenchihi",\n  "embunduki",\n  "na/me",\n]\nignored = []\n',
    );
  });

  it("writes both lists empty as [], accepted before ignored", () => {
    expect(formatWordListsToml("swh", [], [])).toBe(`${HEAD}accepted = []\nignored = []\n`);
    expect(formatWordListsToml("swh", ["b"], ["a"])).toBe(
      `${HEAD}accepted = [\n  "b",\n]\nignored = [\n  "a",\n]\n`,
    );
    expect(emptyWordListsToml("swh")).toBe(`${HEAD}accepted = []\nignored = []\n`);
  });

  it("is NFD, sorted by code point, deduplicated and has no comments or blank lines", () => {
    const text = formatWordListsToml("swh", ["caf\u00e9", "cafe\u0301", "z", "Z", "a"], []);
    expect(text).toBe(
      `${HEAD}accepted = [\n  "Z",\n  "a",\n  "cafe\u0301",\n  "z",\n]\nignored = []\n`,
    );
    expect(text).not.toMatch(/#|\n\n/);
    expect(text.endsWith("\n")).toBe(true);
  });

  it("sorts as UTF-8 bytes do, not as UTF-16 units: an astral character after U+FF21", () => {
    // U+1D400 is the surrogate pair D835 DC00: below U+FF21 in UTF-16, above it in UTF-8.
    const astral = "\u{1d400}";
    const fullwidth = "\uff21";
    expect(compareCodePoints(astral, fullwidth)).toBeGreaterThan(0);
    expect(compareCodePoints("a", "b")).toBeLessThan(0);
    expect(compareCodePoints("ab", "a")).toBeGreaterThan(0);
    expect(normalizeWordLists("x", [astral, fullwidth], []).accepted).toEqual([fullwidth, astral]);
  });

  it("escapes the quote, the backslash and control characters (\\uXXXX, upper case) and nothing else", () => {
    const text = formatWordListsToml(
      "swh",
      ['a"b', "c\\d", "e\u0001f", "g\u007fh", "i\u009fj", "é/ü"],
      [],
    );
    expect(text).toContain('  "a\\"b",\n');
    expect(text).toContain('  "c\\\\d",\n');
    expect(text).toContain('  "e\\u0001f",\n');
    expect(text).toContain('  "g\\u007Fh",\n');
    expect(text).toContain('  "i\\u009Fj",\n');
    // Not control, so written as it is.
    expect(text).toContain('  "e\u0301/u\u0308",\n');
    // The reader returns what the writer wrote.
    expect(parseWordListsToml(text).accepted).toEqual(
      normalizeWordLists("swh", ['a"b', "c\\d", "e\u0001f", "g\u007fh", "i\u009fj", "é/ü"], [])
        .accepted,
    );
  });

  it("is a fixed point: reading canonical text and writing it again changes nothing", () => {
    const text = formatWordListsToml("fil-Latn-PH", ["bahay", "Bahay"], ["Maria"]);
    const lists = parseWordListsToml(text);
    expect(formatWordListsToml(lists.language, lists.accepted, lists.ignored)).toBe(text);
  });

  it("refuses a word in both lists, as PanGloss does", () => {
    expect(() => formatWordListsToml("swh", ["a"], ["a"])).toThrow(
      /in both "accepted" and "ignored"/,
    );
    expect(() => formatWordListsToml("swh", ["a b"], [])).toThrow(WordListsError);
    expect(() => formatWordListsToml(" ", [], [])).toThrow(/"language" is empty/);
  });
});

describe("withWords: accepted and ignored stay disjoint", () => {
  const base = normalizeWordLists("swh", ["kitabu", "mtu"], ["Yerusalemu"]);

  it("accepting a word takes it off the ignored list", () => {
    const r = withWords(base, "accepted", ["Yerusalemu", "nyumba"]);
    expect(r).toEqual({
      language: "swh",
      accepted: ["Yerusalemu", "kitabu", "mtu", "nyumba"],
      ignored: [],
    });
  });

  it("ignoring a word takes it off the accepted list", () => {
    const r = withWords(base, "ignored", ["mtu"]);
    expect(r).toEqual({ language: "swh", accepted: ["kitabu"], ignored: ["Yerusalemu", "mtu"] });
  });

  it("finds the other spelling of a word: a composed one removes a decomposed one", () => {
    const lists = normalizeWordLists("swh", ["cafe\u0301"], []);
    expect(withWords(lists, "ignored", ["caf\u00e9"])).toEqual({
      language: "swh",
      accepted: [],
      ignored: ["cafe\u0301"],
    });
  });
});

describe("FieldWorks added-word dictionaries", () => {
  it("finds %APPDATA%\\hunspell on Windows; elsewhere only a setting names the folder", () => {
    expect(fieldWorksWordListDir("win32", { APPDATA: "C:\\Users\\u\\AppData\\Roaming" })).toBe(
      join("C:\\Users\\u\\AppData\\Roaming", "hunspell"),
    );
    expect(fieldWorksWordListDir("linux", { APPDATA: "x" })).toBeUndefined();
    expect(fieldWorksWordListDir("linux", {}, "/mnt/c/hunspell")).toBe("/mnt/c/hunspell");
    expect(fieldWorksWordListDir("win32", { APPDATA: "A" }, "/d")).toBe("/d");
  });
});
