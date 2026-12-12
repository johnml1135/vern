import { scriptsOfTags } from "@vern/engine";
import { describe, expect, it } from "vitest";
import { type CspellDeps, ignorePattern, offerCspellIgnore } from "./cspell-ignore.ts";

/** How cSpell turns a settings string into a RegExp: `/body/flags`. */
function parsed(pattern: string): RegExp {
  const m = /^\/(.*)\/([a-z]*)$/s.exec(pattern);
  if (!m) throw new Error(`not a /regex/: ${pattern}`);
  return new RegExp(m[1] as string, m[2]);
}

function harness(over: Partial<CspellDeps> = {}, confirm = true) {
  const writes: string[][] = [];
  const infos: string[] = [];
  const asked: { message: string; detail: string }[] = [];
  const deps: CspellDeps = {
    scripts: () => ["Tamil"],
    installed: () => true,
    hasWorkspace: () => true,
    existing: () => [],
    write: async (list) => void writes.push(list),
    ui: {
      confirm: async (message, detail) => {
        asked.push({ message, detail });
        return confirm;
      },
      info: (m) => void infos.push(m),
    },
    ...over,
  };
  return { deps, writes, infos, asked };
}

describe("cSpell offer (#215)", () => {
  it("the pattern matches a whole Tamil word, with its joiners, and leaves Latin alone", () => {
    const re = parsed(ignorePattern(["Tamil"]));
    expect("வீட்டில் hello".replace(re, "")).toBe(" hello");
    expect("க்\u200Dஷ".replace(re, "")).toBe("");
  });

  it("compiles for every script, including zh, ja, ko and yue, which are not Unicode script names", () => {
    for (const tag of ["ta", "swh", "zh", "zh-Hant", "yue", "ja", "ko", "ru"]) {
      const pattern = ignorePattern(scriptsOfTags([tag]));
      expect(() => parsed(pattern), tag).not.toThrow();
    }
    expect("你好 hello".replace(parsed(ignorePattern(scriptsOfTags(["yue"]))), "")).toBe(" hello");
    expect("ひカ字 한글 x".replace(parsed(ignorePattern(scriptsOfTags(["ja"]))), "")).toBe(
      " 한글 x",
    );
    expect("한글 字 x".replace(parsed(ignorePattern(scriptsOfTags(["ko"]))), "")).toBe("  x");
  });

  it("writes nothing until the person clicks, then adds the pattern to the workspace list", async () => {
    const h = harness({ existing: () => ["/x/g"] });
    expect(await offerCspellIgnore(h.deps)).toBe("written");
    expect(h.asked).toHaveLength(1);
    expect(h.asked[0]?.detail).toContain(ignorePattern(["Tamil"]));
    expect(h.writes).toEqual([["/x/g", ignorePattern(["Tamil"])]]);
  });

  it("a declined confirmation writes nothing", async () => {
    const h = harness({}, false);
    expect(await offerCspellIgnore(h.deps)).toBe("declined");
    expect(h.writes).toEqual([]);
  });

  it("never asks or writes when cSpell is missing, no project, no folder, or it is already set", async () => {
    const cases: [Partial<CspellDeps>, string][] = [
      [{ installed: () => false }, "not-installed"],
      [{ scripts: () => [] }, "no-scripts"],
      [{ hasWorkspace: () => false }, "no-workspace"],
      [{ existing: () => [ignorePattern(["Tamil"])] }, "already"],
    ];
    for (const [over, want] of cases) {
      const h = harness(over);
      expect(await offerCspellIgnore(h.deps)).toBe(want);
      expect(h.asked).toEqual([]);
      expect(h.writes).toEqual([]);
      expect(h.infos).toHaveLength(1);
    }
  });

  it("warns that a Latin-script language also hides English", async () => {
    const h = harness({ scripts: () => ["Latn"] });
    await offerCspellIgnore(h.deps);
    expect(h.asked[0]?.detail).toContain("English");
  });
});
