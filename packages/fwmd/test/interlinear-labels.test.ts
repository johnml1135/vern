import { describe, expect, it } from "vitest";
import { alignInterlinear, parse } from "../src/index.ts";

const doc = (label: (l: string) => string) =>
  parse(
    `---\nfwmd: 1\n---\n\n::: {.interlinear}\n${label("word")}: ab cd\n${label("morphemes")}: a-b c-d\n${label("gloss")}: x-y z-w\n${label("translation")}: it\n:::\n`,
  );

describe("interlinear labels", () => {
  // The check reads labels case-insensitively, so the aligner the viewer uses must too.
  for (const [name, f] of [
    ["lower", (l: string) => l],
    ["capitalised", (l: string) => l[0]?.toUpperCase() + l.slice(1)],
  ] as const) {
    it(`aligns ${name}-case labels`, () => {
      const b = doc(f).blocks.find((x) => x.kind === "interlinear");
      if (b?.kind !== "interlinear") throw new Error("no interlinear");
      const a = alignInterlinear(b.lines);
      expect(a.columns.map((c) => c.word)).toEqual(["ab", "cd"]);
      expect(a.translation).toBe("it");
      expect(a.misaligned).toBe(false);
    });
  }
});
