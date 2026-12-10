import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { type Memento, noticeGuessOnce, noticeLegacyLists } from "./spell-notices.ts";

const memento = (): Memento => {
  const m = new Map<string, unknown>();
  return { get: <T>(k: string) => m.get(k) as T | undefined, update: (k, v) => void m.set(k, v) };
};

describe("old .vern/spell lists", () => {
  it("tells once per workspace folder that they are not read, naming the new files", async () => {
    const m = memento();
    const shown: string[] = [];
    const run = () =>
      noticeLegacyLists({
        roots: ["/a", "/b"],
        memento: m,
        exists: (p) => p === join("/a", ".vern", "spell"),
        show: (s) => shown.push(s),
      });
    expect(await run()).toEqual(["/a"]);
    expect(await run()).toEqual([]);
    expect(shown).toHaveLength(1);
    expect(shown[0]).toContain("no longer read");
    expect(shown[0]).toContain(".pangloss/ignore.<language>.txt");
    expect(shown[0]).toContain(".pangloss/words.<language>.txt");
  });

  it("says nothing for a folder without the old lists", async () => {
    const shown: string[] = [];
    await noticeLegacyLists({
      roots: ["/a"],
      memento: memento(),
      exists: () => false,
      show: (s) => shown.push(s),
    });
    expect(shown).toEqual([]);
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
