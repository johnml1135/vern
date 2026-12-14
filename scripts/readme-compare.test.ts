import { describe, expect, it } from "vitest";
import { changeLimit, maskArgs, NOISE_MAX_PX } from "./readme-compare.mjs";

describe("README picture change limit (#300)", () => {
  it("caps the limit on the big pictures so one missing squiggle (about 100 px) is over the limit", () => {
    for (const [w, h] of [
      [1090, 620],
      [1440, 830],
    ] as const) {
      expect(changeLimit(w, h)).toBe(NOISE_MAX_PX);
      expect(100).toBeGreaterThan(changeLimit(w, h)); // differing <= limit is unchanged
    }
  });
  it("keeps the share on a small picture", () => {
    expect(changeLimit(100, 100)).toBe(5);
  });
  it("masks only the status-bar 'ready (N ms)' text, not the problem counts", () => {
    const zone = maskArgs(["110x22+100+835"]);
    expect(zone).toContain("rectangle 100,835 209,856");
    // the counts sit right of x=215 in the 350 px sidebar crop
    expect(209).toBeLessThan(215);
  });
});
