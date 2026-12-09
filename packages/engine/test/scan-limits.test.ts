import { describe, expect, it } from "vitest";
import {
  DEFAULT_FILE_LIMITS,
  folderNeedsRescan,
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
    ["a listing that stopped at its cap", { listingCapped: true }, true],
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

describe("folderNeedsRescan", () => {
  it.each([
    ["a file", false, 0, false],
    ["an empty folder", true, 0, false],
    ["a folder with something in it", true, 2, true],
  ])("%s", (_n, isDirectory, entries, want) => {
    expect(folderNeedsRescan(isDirectory, entries)).toBe(want);
  });
});
