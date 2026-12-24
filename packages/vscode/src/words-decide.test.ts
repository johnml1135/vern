import { describe, expect, it } from "vitest";
import { decisionSummary, dedupeDecisionItems, groupByLanguage } from "./words-decide.ts";

describe("Words multi-select decision helpers (#570)", () => {
  it("deduplicates words per target language list while preserving order", () => {
    const langs: Record<string, string | undefined> = {
      "/p/ta1": "ta",
      "/p/ta2": "ta",
      "/p/sw": "sw",
      "/p/none": undefined,
    };
    const items = dedupeDecisionItems(
      [
        { word: "ka\u0301", project: "/p/ta1" },
        { word: "\u006b\u00e1", project: "/p/ta2" },
        { word: "ba", project: "/p/ta1" },
        { word: "\u006b\u00e1", project: "/p/sw" },
        { word: "orphan", project: "/p/none" },
      ],
      (p) => langs[p],
    );
    expect(items).toEqual([
      { word: "ka\u0301", project: "/p/ta1", lang: "ta" },
      { word: "ba", project: "/p/ta1", lang: "ta" },
      { word: "\u006b\u00e1", project: "/p/sw", lang: "sw" },
      { word: "orphan", project: "/p/none", lang: undefined },
    ]);
  });

  it("groups picked items by language tag for one atomic write per file", () => {
    const groups = groupByLanguage([
      { word: "a", project: "/p/ta1", lang: "ta" },
      { word: "b", project: "/p/sw", lang: "sw" },
      { word: "c", project: "/p/ta2", lang: "ta" },
      { word: "d", project: "/p/none", lang: undefined },
    ]);
    expect(groups).toEqual([
      { lang: "ta", words: ["a", "c"] },
      { lang: "sw", words: ["b"] },
      { lang: undefined, words: ["d"] },
    ]);
  });

  it("formats plain-English summaries for accepted and ignored batches", () => {
    expect(decisionSummary("ignored", 1, 1, [])).toBe("Vern: ignored 1 word.");
    expect(decisionSummary("ignored", 3, 3, [])).toBe("Vern: ignored 3 words.");
    expect(decisionSummary("accepted", 2, 2, [])).toBe("Vern: marked 2 words as fine.");
    expect(decisionSummary("ignored", 2, 3, ["sw"])).toBe(
      "Vern: ignored 2 of 3 words. Could not update word list for: sw.",
    );
    expect(decisionSummary("accepted", 0, 2, ["ta", "sw"])).toBe(
      "Vern: marked 0 of 2 words as fine. Could not update word list for: ta, sw.",
    );
  });
});
