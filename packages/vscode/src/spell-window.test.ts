import { describe, expect, it } from "vitest";
import {
  MARKER_WINDOW,
  nextFinding,
  previousFinding,
  windowIndexes,
  windowLimit,
} from "./spell-window.ts";

// #283: VS Code draws a bounded number of markers per file, so Vern gives it the findings nearest the visible ranges.

/** One finding per 10 characters, each 4 long: finding i is at [10 i, 10 i + 4). */
const many = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ start: i * 10, end: i * 10 + 4 }));

describe("windowIndexes", () => {
  it("gives every finding when they fit", () => {
    expect(windowIndexes(many(5), [[0, 10]], 10)).toEqual([0, 1, 2, 3, 4]);
    expect(windowIndexes(many(MARKER_WINDOW), [[0, 10]])).toHaveLength(MARKER_WINDOW);
  });

  it("is the findings in view first, then the nearest on both sides", () => {
    const f = many(1000);
    // Findings 400..409 are in view (offsets 4000..4099).
    const got = windowIndexes(f, [[4000, 4100]], 20);
    expect(got).toHaveLength(20);
    expect(got.slice(5, 15)).toEqual([400, 401, 402, 403, 404, 405, 406, 407, 408, 409]);
    expect(got[0]).toBe(395);
    expect(got.at(-1)).toBe(414);
  });

  it("marks the last line when the editor shows the end of a long list", () => {
    const f = many(44_734);
    const end = f.at(-1) as { start: number; end: number };
    const got = windowIndexes(f, [[end.start - 200, end.end]]);
    expect(got).toHaveLength(MARKER_WINDOW);
    expect(got.at(-1)).toBe(44_733);
    expect(got[0]).toBeGreaterThan(43_000);
  });

  it("keeps the top of the list marked while the editor shows the top", () => {
    const got = windowIndexes(many(44_734), [[0, 300]]);
    expect(got[0]).toBe(0);
    expect(got).toHaveLength(MARKER_WINDOW);
    expect(got.at(-1)).toBe(MARKER_WINDOW - 1);
  });

  it("shares the window between two editors showing different places", () => {
    const f = many(10_000);
    const got = windowIndexes(
      f,
      [
        [0, 100],
        [90_000, 90_100],
      ],
      100,
    );
    expect(got).toHaveLength(100);
    expect(got.filter((i) => i < 5_000).length).toBeGreaterThanOrEqual(30);
    expect(got.filter((i) => i >= 5_000).length).toBeGreaterThanOrEqual(30);
    expect(got).toEqual([...got].sort((p, q) => p - q));
    expect(new Set(got).size).toBe(got.length);
  });

  it("takes the first findings of a view that holds more than the limit", () => {
    expect(windowIndexes(many(100), [[0, 1000]], 10)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it("with no visible range starts at the top", () => {
    expect(windowIndexes(many(100), [], 3)).toEqual([0, 1, 2]);
  });

  it("is quick on a 44,734-finding file", () => {
    const f = many(44_734);
    const t0 = performance.now();
    for (let i = 0; i < 100; i++) windowIndexes(f, [[200_000 + i, 200_400 + i]]);
    expect(performance.now() - t0).toBeLessThan(500);
  });
});

describe("nextFinding and previousFinding", () => {
  const f = many(44_734);
  it("step past the cursor, also far outside any window", () => {
    expect(nextFinding(f, -1)).toBe(f[0]);
    expect(nextFinding(f, 0)).toBe(f[1]);
    expect(nextFinding(f, 2)).toBe(f[1]);
    expect(nextFinding(f, 447_000)).toBe(f[44_701]);
    expect(nextFinding(f, (f.at(-1)?.start ?? 0) - 1)).toBe(f.at(-1));
  });
  it("end with undefined so the caller wraps", () => {
    expect(nextFinding(f, f.at(-1)?.start ?? 0)).toBeUndefined();
    expect(previousFinding(f, 0)).toBeUndefined();
    expect(previousFinding(f, 1)).toBe(f[0]);
    expect(previousFinding(f, 10)).toBe(f[0]);
    expect(previousFinding(f, 11)).toBe(f[1]);
  });
  it("are undefined without findings", () => {
    expect(nextFinding([], 0)).toBeUndefined();
    expect(previousFinding([], 0)).toBeUndefined();
  });
});

// The extension host keeps at most 1,000 diagnostics per file and stops a sync batch past 1,100 markers across the
// uris changed in one tick (extHostDiagnostics.ts: _maxDiagnosticsPerFile, _maxDiagnosticsTotal), so what Vern gives
// VS Code must stay under both, whatever the number of big documents.
describe("what the extension host keeps (#283)", () => {
  it("a window is well under the 1,000 per file", () => {
    expect(MARKER_WINDOW).toBeLessThanOrEqual(900);
    expect(windowLimit(1)).toBeLessThanOrEqual(900);
  });

  it("the big documents together stay under 1,100 markers per batch, and each keeps a useful window", () => {
    for (let n = 1; n <= 20; n++) {
      expect(windowLimit(n) * n).toBeLessThanOrEqual(1000);
      expect(windowLimit(n)).toBeGreaterThanOrEqual(50);
    }
    expect(windowLimit(2)).toBe(500);
  });
});
