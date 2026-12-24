import { describe, expect, it } from "vitest";
import { fwmdFrontMatter, hasFwmdExtension, isFwmdFile, parseFrontMatter } from "./fwmd-file.ts";

describe("isFwmdFile", () => {
  it("knows a .fw.md file by its extension, in any case and with either separator", () => {
    expect(hasFwmdExtension("a/b.fw.md")).toBe(true);
    expect(hasFwmdExtension("C:\\w\\B.FW.MD")).toBe(true);
    expect(hasFwmdExtension("b.md")).toBe(false);
    expect(hasFwmdExtension("guide-tam.fwmd")).toBe(true);
    expect(hasFwmdExtension("C:\\w\\B.FWMD")).toBe(true);
    expect(hasFwmdExtension("b.fwmd.json")).toBe(false);
    expect(isFwmdFile("b.fw.md")).toBe(true);
    expect(isFwmdFile("b.md")).toBe(false);
  });

  it("knows a .md or .markdown file whose front matter says fwmd: 1", () => {
    const text = "---\nfwmd: 1\n---\n\nText\n";
    expect(isFwmdFile("n.md", text)).toBe(true);
    expect(isFwmdFile("n.markdown", text)).toBe(true);
    expect(isFwmdFile("n.txt", text)).toBe(false);
    expect(isFwmdFile("n.md", "---\ntitle: x\n---\n\nText\n")).toBe(false);
    expect(isFwmdFile("n.md", "fwmd: 1\n")).toBe(false);
  });

  it("reads through a BOM and CRLF line ends, and takes quoted or commented versions", () => {
    expect(isFwmdFile("n.md", "\uFEFF---\r\nfwmd: 1\r\n---\r\n\r\nText\r\n")).toBe(true);
    expect(isFwmdFile("n.md", '---\nfwmd: "1"\n---\n')).toBe(true);
    expect(isFwmdFile("n.md", "---\nfwmd: 1 # the version\n---\n")).toBe(true);
    expect(isFwmdFile("n.md", "---\nfwmd: 1\n...\n")).toBe(true);
  });

  it("is not fooled by another version, no closing line, or the key below the front matter", () => {
    expect(isFwmdFile("n.md", "---\nfwmd: 2\n---\n")).toBe(false);
    expect(isFwmdFile("n.md", "---\nfwmd: 1\n\nText with no closing line\n")).toBe(false);
    expect(isFwmdFile("n.md", "---\ntitle: x\n---\nfwmd: 1\n---\n")).toBe(false);
  });
});

describe("fwmdFrontMatter", () => {
  it("reads the languages and the fonts of the writing systems", () => {
    const fm = fwmdFrontMatter(
      '---\nfwmd: 1\nvernacular: "seh"\nanalysis: en\nwriting-systems:\n  seh:\n    font: Charis SIL\n  "en":\n    font: \'Noto Serif\'\n  fr:\n    name: French\n---\n\nbody\n',
    );
    expect(fm).toEqual({
      vernacular: "seh",
      analysis: "en",
      fonts: { seh: "Charis SIL", en: "Noto Serif" },
    });
  });

  it("is null without fwmd:, for a newer version, or with no closing line", () => {
    expect(fwmdFrontMatter("---\nvernacular: seh\n---\n")).toBeNull();
    expect(fwmdFrontMatter("---\nfwmd: 2\nvernacular: seh\n---\n")).toBeNull();
    expect(fwmdFrontMatter("---\nfwmd: 1\nvernacular: seh\n")).toBeNull();
    expect(fwmdFrontMatter("no front matter\n")).toBeNull();
  });

  it("takes the first closing line, and leaves a flow value or an empty font out", () => {
    const fm = fwmdFrontMatter(
      "---\nfwmd: 1\nvernacular: [a, b]\nwriting-systems:\n  ta:\n    font:\n---\nanalysis: en\n---\n",
    );
    expect(fm).toEqual({ fonts: {} });
  });

  it("handles CRLF line ends, BOM, and inline comments identically to LF", () => {
    const text = "\uFEFF---\r\nfwmd: 1 # version\r\nvernacular: 'ta' # tamil\r\n---\r\n";
    expect(fwmdFrontMatter(text)).toEqual({ vernacular: "ta", fonts: {} });
    expect(
      parseFrontMatter('---\r\nlanguages:\r\n  - "swh" # primary\r\n  - en\r\n---\r\n'),
    ).toEqual({
      languages: ["swh", "en"],
    });
  });

  it("returns null for non-mapping or malformed YAML front matter", () => {
    expect(parseFrontMatter("---\n- a\n- b\n---\n")).toBeNull();
    expect(parseFrontMatter("---\nfoo: [unclosed\n---\n")).toBeNull();
    expect(parseFrontMatter("---\n---\n")).toEqual({});
  });
});
