import { describe, expect, it } from "vitest";
import {
  DEFAULT_FILE_LIMITS,
  noOmissions,
  patchExceedsLimits,
  scanIsLimited,
} from "../src/index.ts";

describe("scanIsLimited", () => {
  it.each([
    ["nothing left out", {}, false],
    ["an oversize file alone: it stays out of a patch too", { oversize: 1 }, false],
    ["files past the count limit", { files: 1 }, true],
    ["files that took the total past its limit", { overTotal: 1 }, true],
  ])("%s", (_n, over, want) => {
    expect(scanIsLimited({ ...noOmissions(), ...over })).toBe(want);
  });
});

describe("patchExceedsLimits", () => {
  const { maxFiles, maxTotalBytes } = DEFAULT_FILE_LIMITS;
  it.each([
    [maxFiles, maxTotalBytes, false],
    [maxFiles + 1, 0, true],
    [1, maxTotalBytes + 1, true],
  ])("%d files, %d bytes -> %s", (n, bytes, want) => {
    expect(patchExceedsLimits(n, bytes)).toBe(want);
  });
});
