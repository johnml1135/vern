import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  listEditToTextPolicyEdit,
  parseListDeltas,
  parseTextPolicyDelta,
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

describe("listEditToTextPolicyEdit", () => {
  it("maps every UI ListEdit 1:1 to a PanGloss TextPolicyEdit", () => {
    expect(listEditToTextPolicyEdit({ list: "joiners", op: "add", value: "'" })).toEqual({
      op: "listAdd",
      list: "joiners",
      value: "'",
    });
    expect(listEditToTextPolicyEdit({ list: "joiners", op: "remove", value: "-" })).toEqual({
      op: "listRemove",
      list: "joiners",
      value: "-",
    });
    expect(
      listEditToTextPolicyEdit({ list: "contactLanguages", op: "replace", values: ["ta", "en"] }),
    ).toEqual({
      op: "listReplace",
      list: "contactLanguages",
      values: ["ta", "en"],
    });
    expect(listEditToTextPolicyEdit({ list: "contactLanguages", op: "reset" })).toEqual({
      op: "listReset",
      list: "contactLanguages",
    });
    const rule = { id: "saltillo", from: "ʼ", to: "'", note: "glottal" };
    expect(listEditToTextPolicyEdit({ list: "equivalences", op: "add", rule })).toEqual({
      op: "equivalenceAdd",
      rule,
    });
    expect(listEditToTextPolicyEdit({ list: "equivalences", op: "update", rule })).toEqual({
      op: "equivalenceUpdate",
      rule,
    });
    expect(
      listEditToTextPolicyEdit({ list: "equivalences", op: "remove", id: "saltillo" }),
    ).toEqual({ op: "equivalenceRemove", id: "saltillo" });
    expect(listEditToTextPolicyEdit({ list: "equivalences", op: "reset" })).toEqual({
      op: "equivalenceReset",
    });
  });
});

describe("parseListDeltas (read-only)", () => {
  it("reads sparse deltas, full arrays, [[tables]], and marks inline tables as byHand", () => {
    expect(parseListDeltas(undefined)).toEqual({
      joiners: { add: [], remove: [] },
      contactLanguages: { add: [], remove: [] },
      equivalences: { add: [], remove: [] },
    });
    const text = [
      FORMAT,
      'language = "swh"',
      "[segmentation.joiners]",
      'add = ["\'"]',
      'remove = ["-"]',
      "[contact_languages]",
      'ordered = ["en", "ta"]',
      "[normalization]",
      "equivalences = { add = [] }",
    ].join("\n");
    expect(parseListDeltas(text)).toEqual({
      joiners: { add: ["'"], remove: ["-"] },
      contactLanguages: { add: [], remove: [], replace: ["en", "ta"] },
      equivalences: { add: [], remove: [], byHand: true },
    });
    const tables = `${FORMAT}\n[[normalization.equivalences]]\nid = "eq1"\nfrom = "a"\nto = "b"\n`;
    expect(parseListDeltas(tables).equivalences).toEqual({
      add: [],
      remove: [],
      replace: [{ id: "eq1", from: "a", to: "b" }],
    });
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
