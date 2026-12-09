import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { IgnoreLists, ignoreFilePath, parseIgnoreList } from "./spell-ignore.ts";

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "vern-ignore-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("ignore lists", () => {
  it("parses one word per line, NFC, skipping blanks and comments", () => {
    expect([...parseIgnoreList("# names\nkitabu\n\n  café \r\nx\n")]).toEqual([
      "kitabu",
      "café",
      "x",
    ]);
  });

  it("puts a language's list at .vern/spell/<lang>.txt and the session language's at default.txt", () => {
    expect(ignoreFilePath("/w", "sw")).toBe(join("/w", ".vern", "spell", "sw.txt"));
    expect(ignoreFilePath("/w", undefined)).toBe(join("/w", ".vern", "spell", "default.txt"));
    expect(ignoreFilePath("/w", "../x")).toBe(join("/w", ".vern", "spell", "~2e~~2e~~2f~x.txt"));
  });

  it("adds a word to a new file, once, and reads it back", async () => {
    const root = tmp();
    const l = new IgnoreLists();
    expect((await l.load(root, "sw")).size).toBe(0);
    await l.add(root, "sw", "kitbu");
    await l.add(root, "sw", "kitbu");
    expect(readFileSync(ignoreFilePath(root, "sw"), "utf8")).toBe("kitbu\n");
    expect((await l.load(root, "sw")).has("kitbu")).toBe(true);
    expect((await l.load(root, "xx")).has("kitbu")).toBe(false);
  });

  it("reloads after the file changes on disk", async () => {
    const root = tmp();
    const l = new IgnoreLists();
    await l.add(root, "sw", "a");
    mkdirSync(join(root, ".vern", "spell"), { recursive: true });
    writeFileSync(ignoreFilePath(root, "sw"), "a\nb\n");
    expect((await l.load(root, "sw")).has("b")).toBe(false);
    l.invalidate();
    expect((await l.load(root, "sw")).has("b")).toBe(true);
  });

  it("keeps a last line that lacks its newline apart from the new word", async () => {
    const root = tmp();
    mkdirSync(join(root, ".vern", "spell"), { recursive: true });
    writeFileSync(ignoreFilePath(root, "sw"), "old");
    await new IgnoreLists().add(root, "sw", "new");
    expect(readFileSync(ignoreFilePath(root, "sw"), "utf8")).toBe("old\nnew\n");
  });

  it("keeps one list per workspace folder", async () => {
    const [a, b] = [tmp(), tmp()];
    const l = new IgnoreLists();
    await l.add(a, "sw", "x");
    expect((await l.load(a, "sw")).has("x")).toBe(true);
    expect((await l.load(b, "sw")).has("x")).toBe(false);
  });

  it("gives tags that differ only in punctuation different files", () => {
    expect(ignoreFilePath("/w", "a_b")).not.toBe(ignoreFilePath("/w", "a-b"));
    expect(ignoreFilePath("/w", "a/b")).not.toBe(ignoreFilePath("/w", "a_b"));
  });
});
