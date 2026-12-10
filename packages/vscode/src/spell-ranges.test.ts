import { describe, expect, it } from "vitest";
import { applyEditToItems, applyEditToSpans, mergeSpans, subtractSpans } from "./spell-ranges.ts";

describe("spell ranges", () => {
  it("merges overlapping and touching spans, sorted", () => {
    expect(
      mergeSpans([
        [10, 20],
        [0, 5],
        [5, 8],
        [15, 30],
      ]),
    ).toEqual([
      [0, 8],
      [10, 30],
    ]);
  });

  it("drops empty spans", () => {
    expect(mergeSpans([[3, 3]])).toEqual([]);
  });

  it("subtracts one set from another", () => {
    expect(
      subtractSpans(
        [[0, 100]],
        [
          [10, 20],
          [50, 60],
        ],
      ),
    ).toEqual([
      [0, 10],
      [20, 50],
      [60, 100],
    ]);
    expect(subtractSpans([[10, 20]], [[0, 100]])).toEqual([]);
  });

  it("shifts spans after an edit and cuts the changed text out of a span holding it", () => {
    // 5 chars at 10 replaced by 2: spans after move by -3.
    expect(applyEditToSpans([[0, 100]], { start: 10, oldLength: 5, newLength: 2 })).toEqual([
      [0, 10],
      [12, 97],
    ]);
    expect(applyEditToSpans([[20, 30]], { start: 10, oldLength: 5, newLength: 2 })).toEqual([
      [17, 27],
    ]);
    expect(applyEditToSpans([[0, 8]], { start: 10, oldLength: 5, newLength: 2 })).toEqual([
      [0, 8],
    ]);
  });

  it("drops items the edit touches and shifts those after it", () => {
    const items = [
      { start: 0, end: 4 },
      { start: 8, end: 12 },
      { start: 20, end: 25 },
    ];
    // The insert at 10 lands inside the second word, which is dropped.
    expect(applyEditToItems(items, { start: 10, oldLength: 0, newLength: 3 })).toEqual([
      { start: 0, end: 4 },
      { start: 23, end: 28 },
    ]);
  });
});
