import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  dictionaryFileFor,
  dictionaryTagOf,
  fieldWorksWordListDir,
  parseHunspellDic,
  parseWordList,
  tagChain,
  wordListPath,
} from "../src/index.ts";

describe("word lists under .pangloss", () => {
  it("puts words and ignore lists at .pangloss/<kind>.<lang>.txt (O17)", () => {
    expect(wordListPath("/w", "words", "swh")).toBe(join("/w", ".pangloss", "words.swh.txt"));
    expect(wordListPath("/w", "ignore", "swh")).toBe(join("/w", ".pangloss", "ignore.swh.txt"));
    expect(wordListPath("/w", "ignore", undefined)).toBe(
      join("/w", ".pangloss", "ignore.default.txt"),
    );
    expect(wordListPath("/w", "words", "../x")).toBe(
      join("/w", ".pangloss", "words.~2e~~2e~~2f~x.txt"),
    );
    expect(wordListPath("/w", "words", "a_b")).not.toBe(wordListPath("/w", "words", "a-b"));
  });

  it("parses one NFC word per line, skipping blanks and comments", () => {
    expect([...parseWordList("# names\nkitabu\n\n  cafe\u0301 \r\nx\n")]).toEqual([
      "kitabu",
      "caf\u00e9",
      "x",
    ]);
  });
});

describe("FieldWorks added-word dictionaries", () => {
  const dic = "3\nXXPatternWordDoNotDeleteXX/C\nchenchihi\nembunduki/C\nna\\/me po:n\n";

  it("reads the words, dropping the count line, the placeholder, flags and morphology", () => {
    expect(parseHunspellDic(dic)).toEqual(["chenchihi", "embunduki", "na/me"]);
  });

  it("reads a file holding only the placeholder as no words", () => {
    expect(parseHunspellDic("1\nXXPatternWordDoNotDeleteXX/C\n")).toEqual([]);
  });

  it("turns a FieldWorks dictionary id into a tag", () => {
    expect(dictionaryTagOf("fil_Latn_PH")).toBe("fil-Latn-PH");
    expect(dictionaryTagOf("x_kal")).toBe("x-kal");
  });

  it("chains a tag from specific to general", () => {
    expect(tagChain("fil-Latn-PH")).toEqual(["fil-Latn-PH", "fil-Latn", "fil"]);
  });

  it("picks the file of a language: exact, else the most specific fallback, ignoring case and other files", () => {
    const files = ["fil_Latn_PH.dic", "fil.dic", "ngq.aff", "ngq.dic", "SEH.dic"];
    expect(dictionaryFileFor("fil-Latn-PH", files)).toBe("fil_Latn_PH.dic");
    expect(dictionaryFileFor("fil-Latn", files)).toBe("fil.dic");
    expect(dictionaryFileFor("seh", files)).toBe("SEH.dic");
    expect(dictionaryFileFor("swh", files)).toBeUndefined();
    expect(dictionaryFileFor("ngq", ["ngq.aff"])).toBeUndefined();
  });

  it("finds %APPDATA%\\hunspell on Windows; elsewhere only a setting names the folder", () => {
    expect(fieldWorksWordListDir("win32", { APPDATA: "C:\\Users\\u\\AppData\\Roaming" })).toBe(
      join("C:\\Users\\u\\AppData\\Roaming", "hunspell"),
    );
    expect(fieldWorksWordListDir("linux", { APPDATA: "x" })).toBeUndefined();
    expect(fieldWorksWordListDir("linux", {}, "/mnt/c/hunspell")).toBe("/mnt/c/hunspell");
    expect(fieldWorksWordListDir("win32", { APPDATA: "A" }, "/d")).toBe("/d");
  });
});
