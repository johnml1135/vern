import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { type Memento, noticeGuessOnce, noticeOldWordLists } from "./spell-notices.ts";

const memento = (seed: Record<string, unknown> = {}): Memento => {
  const m = new Map<string, unknown>(Object.entries(seed));
  return { get: <T>(k: string) => m.get(k) as T | undefined, update: (k, v) => void m.set(k, v) };
};

/** `files` by folder: what `<folder>/.pangloss` holds. */
const notice = (m: Memento, files: Record<string, string[]>, shown: string[]) =>
  noticeOldWordLists({
    roots: ["/a", "/b"],
    memento: m,
    list: (dir) => files[dir] ?? [],
    show: (s) => shown.push(s),
    log: () => {},
  });

describe("0.4.0 word lists", () => {
  it("tells once per workspace folder that their words are not used, naming the files and the new one", async () => {
    const m = memento();
    const shown: string[] = [];
    const files = {
      [join("/a", ".pangloss")]: ["words.ta.txt", "ignore.default.txt", "roots.ta.json"],
    };
    expect(await notice(m, files, shown)).toEqual(["/a"]);
    expect(await notice(m, files, shown)).toEqual([]);
    expect(shown).toHaveLength(1);
    expect(shown[0]).toBe(
      "Vern no longer uses the word lists from version 0.4.0 in a/.pangloss (words.ta.txt, ignore.default.txt), so those words are marked again. The files are still there.",
    );
  });

  it("says nothing for a folder with only other files", async () => {
    const shown: string[] = [];
    const files = {
      [join("/a", ".pangloss")]: [
        "word-lists.ta.toml",
        "roots.ta.json",
        "words.txt",
        "notes.ta.txt",
      ],
    };
    expect(await notice(memento(), files, shown)).toEqual([]);
    expect(shown).toEqual([]);
  });

  it("goes on to the other folders when one cannot be read", async () => {
    const shown: string[] = [];
    const logged: string[] = [];
    const told = await noticeOldWordLists({
      roots: ["/a", "/b"],
      memento: memento(),
      list: (dir) => {
        if (dir === join("/a", ".pangloss")) throw new Error("EACCES");
        return ["words.ta.txt"];
      },
      show: (s) => shown.push(s),
      log: (s) => logged.push(s),
    });
    expect(told).toEqual(["/b"]);
    expect(shown).toHaveLength(1);
    expect(logged[0]).toContain("EACCES");
  });

  it("tells a folder that was told about the older .vern lists", async () => {
    const shown: string[] = [];
    const m = memento({ "vern.spell.legacyListsNoticed": ["/a"] });
    const files = { [join("/a", ".pangloss")]: ["ignore.ta.txt"] };
    expect(await notice(m, files, shown)).toEqual(["/a"]);
  });
});

describe("guess banner", () => {
  it("shows once ever per workspace", async () => {
    const m = memento();
    let n = 0;
    expect(await noticeGuessOnce(m, () => n++)).toBe(true);
    expect(await noticeGuessOnce(m, () => n++)).toBe(false);
    expect(n).toBe(1);
  });
});
