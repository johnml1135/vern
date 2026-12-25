import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  compareCodePoints,
  emptyWordListsToml,
  fieldWorksWordListDir,
  normalizeWordLists,
  parseWordListsToml,
  WORD_LISTS_FORMAT,
  WordListsError,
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

describe("emptyWordListsToml", () => {
  it("writes both lists empty as [], accepted before ignored", () => {
    expect(emptyWordListsToml("swh")).toBe(`${HEAD}accepted = []\nignored = []\n`);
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
