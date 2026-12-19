import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  languageOfPolicyFile,
  parseTextPolicyDelta,
  setNonWordRule,
  TextPolicyError,
  textPolicyPath,
  textPolicyRequests,
} from "../src/index.ts";

const FORMAT = 'format = "pangloss-text-policy/v1"';
const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "vern-policyfile-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("text-policy file names", () => {
  it("is .pangloss/text-policy.<language>.toml, with unusual characters encoded and never a shared name", () => {
    expect(textPolicyPath("/w", "swh")).toBe(join("/w", ".pangloss", "text-policy.swh.toml"));
    expect(textPolicyPath("/w", "x/y")).toBe(join("/w", ".pangloss", "text-policy.x~2f~y.toml"));
    expect(textPolicyPath("/w", undefined)).toBe(
      join("/w", ".pangloss", "text-policy.default.toml"),
    );
  });

  it("reads the language back from the file name, and never `default`", () => {
    expect(languageOfPolicyFile("/w/.pangloss/text-policy.swh.toml")).toBe("swh");
    expect(languageOfPolicyFile("/w/.pangloss/text-policy.x~2f~y.toml")).toBe("x/y");
    expect(languageOfPolicyFile("/w/.pangloss/text-policy.default.toml")).toBeUndefined();
    expect(languageOfPolicyFile("/w/.pangloss/word-lists.swh.toml")).toBeUndefined();
  });
});

describe("parseTextPolicyDelta", () => {
  it("reads only the switches the file sets", () => {
    expect(
      parseTextPolicyDelta(
        `${FORMAT}\nlanguage = "swh"\n[non_word_rules]\nurls = true\nsnake_case = false\nall_caps_min_len = 3\n`,
      ),
    ).toEqual({
      language: "swh",
      nonWordRules: { urls: true, snakeCase: false },
      allCapsMinLen: 3,
    });
    expect(parseTextPolicyDelta(`\uFEFF${FORMAT}\n`)).toEqual({ nonWordRules: {} });
  });

  it("refuses what PanGloss refuses in [non_word_rules]", () => {
    const bad = (t: string) => () => parseTextPolicyDelta(t);
    expect(bad("urls = = true")).toThrow(TextPolicyError);
    expect(bad('format = "pangloss-word-lists/v2"')).toThrow(/format/);
    expect(bad("[non_word_rules]\nurls = true")).toThrow(/format/);
    expect(bad(`${FORMAT}\n[non_word_rules]\nurl = true`)).toThrow(/unknown key url/);
    expect(bad(`${FORMAT}\n[non_word_rules]\nurls = "yes"`)).toThrow(/true or false/);
    expect(bad(`${FORMAT}\n[non_word_rules]\nall_caps_min_len = 1.5`)).toThrow(/count/);
    expect(bad(`${FORMAT}\nlanguage = 3`)).toThrow(/language/);
  });
});

describe("setNonWordRule (sparse delta)", () => {
  it("makes a new file with the format, the language and only the one key", () => {
    expect(setNonWordRule(undefined, "swh", "camelCase", true)).toBe(
      `${FORMAT}\nlanguage = "swh"\n\n[non_word_rules]\ncamel_case = true\n`,
    );
    expect(setNonWordRule("  \n", "swh", "urls", false)).toBe(
      `${FORMAT}\nlanguage = "swh"\n\n[non_word_rules]\nurls = false\n`,
    );
    // Nothing to drop from no file: no file.
    expect(setNonWordRule(undefined, "swh", "urls", undefined)).toBeUndefined();
  });

  it("changes one value in place and keeps comments, order, spacing and every other table", () => {
    const text = [
      "# my policy",
      FORMAT,
      'language = "swh"',
      "",
      "[normalization]",
      'unicode = "none"   # keep',
      "",
      "[non_word_rules]",
      "# web things",
      "urls   =   false   # for now",
      "emails = true",
      "",
      "[segmentation]",
      'joiners = ["\'"]',
      "",
    ].join("\n");
    const out = setNonWordRule(text, "swh", "urls", true) as string;
    expect(out).toBe(text.replace("urls   =   false   # for now", "urls   =   true   # for now"));
    // A key the table lacks goes at the end of that table, not at the end of the file.
    const added = setNonWordRule(text, "swh", "hashtags", true) as string;
    expect(added).toBe(text.replace("emails = true\n", "emails = true\nhashtags = true\n"));
    expect(parseTextPolicyDelta(added).nonWordRules).toEqual({
      urls: false,
      emails: true,
      hashtags: true,
    });
  });

  it("drops a key (the lower layers show through) and, when only the format and language are left, the file", () => {
    const two = `${FORMAT}\nlanguage = "swh"\n\n[non_word_rules]\nemails = true\nurls = true\n`;
    const one = setNonWordRule(two, "swh", "urls", undefined) as string;
    expect(one).toBe(`${FORMAT}\nlanguage = "swh"\n\n[non_word_rules]\nemails = true\n`);
    expect(setNonWordRule(one, "swh", "emails", undefined)).toBeUndefined();
    // A comment is the person's: the file stays.
    const commented = `# keep me\n${one}`;
    expect(setNonWordRule(commented, "swh", "emails", undefined)).toBe(
      `# keep me\n${FORMAT}\nlanguage = "swh"\n\n[non_word_rules]\n`,
    );
    // A key that is not there is no change.
    expect(setNonWordRule(two, "swh", "mentions", undefined)).toBe(two);
  });

  it("adds the table to a file that has none, and keeps CRLF line ends and a BOM", () => {
    const text = `${FORMAT}\r\n[segmentation]\r\njoiners = ["'"]\r\n`;
    expect(setNonWordRule(text, "swh", "urls", true)).toBe(
      `${text}\r\n[non_word_rules]\r\nurls = true\r\n`,
    );
    expect(setNonWordRule(`\uFEFF${FORMAT}\n`, "swh", "urls", true)).toBe(
      `\uFEFF${FORMAT}\n\n[non_word_rules]\nurls = true\n`,
    );
  });

  it("refuses to rewrite a file it cannot read or edit safely, so a hand edit is never lost", () => {
    expect(() => setNonWordRule("not toml = =", "swh", "urls", true)).toThrow(TextPolicyError);
    expect(() => setNonWordRule('format = "other"', "swh", "urls", true)).toThrow(TextPolicyError);
    const inline = `${FORMAT}\nnon_word_rules = { urls = true }\n`;
    expect(() => setNonWordRule(inline, "swh", "emails", true)).toThrow(/by hand/);
    const dotted = `${FORMAT}\nnon_word_rules.urls = true\n`;
    expect(() => setNonWordRule(dotted, "swh", "emails", true)).toThrow(/by hand/);
  });
});

describe("textPolicyRequests", () => {
  const write = (root: string, tag: string, text: string) => {
    mkdirSync(join(root, ".pangloss"), { recursive: true });
    writeFileSync(textPolicyPath(root, tag), text);
  };

  it("reads the files of the given tags fresh, the default language last, and none for a tag with no file", () => {
    const root = tmp();
    write(root, "swh", `${FORMAT}\n`);
    write(root, "sw", `${FORMAT}\nlanguage = "sw"\n`);
    expect(textPolicyRequests(root, ["swh", "sw", "xx", "swh"], "swh")).toEqual([
      { mode: "set", document: `${FORMAT}\nlanguage = "sw"\n` },
      { mode: "set", document: `${FORMAT}\n` },
    ]);
    // Read again at every call: an edit shows, a deleted file does not come back.
    write(root, "swh", `${FORMAT}\n[non_word_rules]\nurls = true\n`);
    rmSync(textPolicyPath(root, "sw"));
    expect(textPolicyRequests(root, ["swh", "sw"], "swh")).toEqual([
      { mode: "set", document: `${FORMAT}\n[non_word_rules]\nurls = true\n` },
    ]);
  });

  it("never reads a file named default, and reports an unreadable one without throwing", () => {
    const root = tmp();
    write(root, undefined as unknown as string, `${FORMAT}\n`);
    expect(textPolicyRequests(root, [], undefined)).toEqual([]);
    expect(textPolicyRequests(root, ["default", ""], "default")).toEqual([]);
    // A directory where the file should be: EISDIR is reported, not thrown, and the other tags still go.
    mkdirSync(textPolicyPath(root, "bad"), { recursive: true });
    write(root, "ok", `${FORMAT}\n`);
    const problems: string[] = [];
    expect(textPolicyRequests(root, ["bad", "ok"], "ok", (m) => problems.push(m))).toEqual([
      { mode: "set", document: `${FORMAT}\n` },
    ]);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("bad text policy");
  });
});
