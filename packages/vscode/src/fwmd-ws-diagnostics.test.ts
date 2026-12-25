import { describe, expect, it } from "vitest";
import {
  FWMD_WS_NEAR_MISS_CODE,
  fwmdNearMisses,
  MAX_NEAR_MISSES_PER_FILE,
  nearMissMessage,
} from "./fwmd-ws-diagnostics.ts";

describe("nearMissMessage", () => {
  it("returns undefined for exact, implied-script, and region-ignored matches against Vern", () => {
    expect(nearMissMessage("ta", [], ["ta"])).toBeUndefined();
    expect(nearMissMessage("TA", [], ["ta"])).toBeUndefined();
    expect(nearMissMessage("ta-Taml", [], ["ta"])).toBeUndefined();
    expect(nearMissMessage("ta", [], ["ta-Taml"])).toBeUndefined();
    expect(nearMissMessage("ta-IN", [], ["ta"])).toBeUndefined();
    expect(nearMissMessage("en-GB", [], ["en-US"])).toBeUndefined();
  });

  it("warns when a tag just misses a Vern-supplied writing system", () => {
    expect(nearMissMessage("ta-Arab", [], ["ta"])).toBe(
      "writing system ta-Arab is not in the project's writing systems (not used for it: ta)",
    );
    expect(nearMissMessage("ta-Latn", [], ["ta"])).toBe(
      "writing system ta-Latn is not in the project's writing systems (not used for it: ta)",
    );
    expect(nearMissMessage("ta-fonipa", [], ["ta"])).toBe(
      "writing system ta-fonipa is not in the project's writing systems (not used for it: ta)",
    );
    expect(nearMissMessage("ta-x-foo", [], ["ta"])).toBe(
      "writing system ta-x-foo is not in the project's writing systems (not used for it: ta)",
    );
  });

  it("returns undefined for unrelated languages and private-use non-matches", () => {
    expect(nearMissMessage("fr-CA", [], ["en"])).toBeUndefined();
    expect(nearMissMessage("qaa-x-abc", [], ["qaa-x-xyz"])).toBeUndefined();
    expect(nearMissMessage("ta-Arab", [], [])).toBeUndefined();
  });

  it("skips tags matched by front matter writing-systems:", () => {
    expect(nearMissMessage("ta-Arab", ["ta-Arab"], ["ta"])).toBeUndefined();
    expect(nearMissMessage("ta-Arab", ["ta-arab"], ["ta"])).toBeUndefined();
    expect(nearMissMessage("ta-Arab", ["ta-Arab-PK"], ["ta"])).toBeUndefined();
  });

  it("only mentions Vern near misses not already listed in front matter", () => {
    expect(nearMissMessage("ta-Arab", ["ta"], ["ta"])).toBeUndefined();
    expect(nearMissMessage("ta-Arab", ["TA"], ["ta"])).toBeUndefined();
    expect(nearMissMessage("ta-Arab", ["ta-Latn"], ["ta"])).toBe(
      "writing system ta-Arab is not in the project's writing systems (not used for it: ta)",
    );
    expect(nearMissMessage("ta-Arab", ["ta-Latn"], ["ta-Latn", "ta"])).toBe(
      "writing system ta-Arab is not in the project's writing systems (not used for it: ta)",
    );
  });

  it("sorts multiple Vern near misses via matchWritingSystem", () => {
    expect(nearMissMessage("ta-Arab", ["en"], ["ta-Taml", "ta"])).toBe(
      "writing system ta-Arab is not in the project's writing systems (not used for it: ta, ta-Taml)",
    );
  });
});

describe("fwmdNearMisses", () => {
  it("reports no warnings when Vern supplies no writing systems", () => {
    const doc = "---\nfwmd: 1\n---\n\n[foo]{lang=ta-Arab}\n";
    expect(fwmdNearMisses(doc, [])).toEqual([]);
  });

  it("reports no warnings for exact, implied-script, region-ignored, unrelated, or invalid tags", () => {
    const doc = [
      "---",
      "fwmd: 1",
      "---",
      "",
      "[a]{lang=ta} [b]{lang=ta-Taml} [c]{lang=ta-IN} [d]{lang=fr} [e]{lang=bad_tag}",
      "",
    ].join("\n");
    expect(fwmdNearMisses(doc, ["ta"])).toEqual([]);
  });

  it("warns at the exact tag range for spans, divs, and gloss tiers", () => {
    const doc = [
      "---",
      "fwmd: 1",
      "---",
      "",
      "[foo]{lang=ta-Arab}",
      "",
      "::: {lang=ta-Latn}",
      "bar",
      ":::",
      "",
      "```{.gloss}",
      "\\tx-ta-x-alt foo",
      "\\ge-en-x-alt gloss",
      "```",
      "",
    ].join("\n");
    const found = fwmdNearMisses(doc, ["ta", "en"]);
    expect(found).toEqual([
      {
        code: FWMD_WS_NEAR_MISS_CODE,
        severity: "warning",
        message:
          "writing system ta-Arab is not in the project's writing systems (not used for it: ta)",
        line: 4,
        startColumn: 11,
        endColumn: 18,
      },
      {
        code: FWMD_WS_NEAR_MISS_CODE,
        severity: "warning",
        message:
          "writing system ta-Latn is not in the project's writing systems (not used for it: ta)",
        line: 6,
        startColumn: 10,
        endColumn: 17,
      },
      {
        code: FWMD_WS_NEAR_MISS_CODE,
        severity: "warning",
        message:
          "writing system ta-x-alt is not in the project's writing systems (not used for it: ta)",
        line: 11,
        startColumn: 4,
        endColumn: 12,
      },
      {
        code: FWMD_WS_NEAR_MISS_CODE,
        severity: "warning",
        message:
          "writing system en-x-alt is not in the project's writing systems (not used for it: en)",
        line: 12,
        startColumn: 4,
        endColumn: 12,
      },
    ]);
  });

  it("warns on gloss tiers for every near-miss tier line", () => {
    const doc = [
      "---",
      "fwmd: 1",
      "---",
      "",
      "```{.gloss}",
      "\\tx-ta-Arab foo",
      "\\mb-ta-Latn f-oo",
      "\\ge-en-x-alt gloss",
      "```",
      "",
    ].join("\n");
    const found = fwmdNearMisses(doc, ["ta", "en"]);
    expect(found.map((d) => [d.line, d.startColumn, d.endColumn, d.message])).toEqual([
      [
        5,
        4,
        11,
        "writing system ta-Arab is not in the project's writing systems (not used for it: ta)",
      ],
      [
        6,
        4,
        11,
        "writing system ta-Latn is not in the project's writing systems (not used for it: ta)",
      ],
      [
        7,
        4,
        12,
        "writing system en-x-alt is not in the project's writing systems (not used for it: en)",
      ],
    ]);
  });

  it("warns once on front-matter vernacular:/analysis: instead of spamming every .v/.a span", () => {
    const doc = [
      "---",
      "fwmd: 1",
      'vernacular: "ta-Arab" # primary',
      "analysis: en-x-alt",
      "---",
      "",
      "[one]{.v}",
      "",
      "[two]{.v}",
      "",
      "[three]{lang=ta-Arab}",
      "",
      "[four]{.a}",
      "",
      "[five]{lang=ta-Latn}",
      "",
    ].join("\n");
    const found = fwmdNearMisses(doc, ["ta", "en"]);
    expect(found).toEqual([
      {
        code: FWMD_WS_NEAR_MISS_CODE,
        severity: "warning",
        message:
          "writing system ta-Arab in vernacular: is not in the project's writing systems (not used for it: ta)",
        line: 2,
        startColumn: 13,
        endColumn: 20,
      },
      {
        code: FWMD_WS_NEAR_MISS_CODE,
        severity: "warning",
        message:
          "writing system en-x-alt in analysis: is not in the project's writing systems (not used for it: en)",
        line: 3,
        startColumn: 10,
        endColumn: 18,
      },
      {
        code: FWMD_WS_NEAR_MISS_CODE,
        severity: "warning",
        message:
          "writing system ta-Latn is not in the project's writing systems (not used for it: ta)",
        line: 14,
        startColumn: 12,
        endColumn: 19,
      },
    ]);
  });

  it("respects front-matter writing-systems: matches and avoids duplicating front-matter near misses", () => {
    const matched = [
      "---",
      "fwmd: 1",
      "writing-systems:",
      "  ta-Arab:",
      "    font: Noto Nastaliq Urdu",
      "---",
      "",
      "[foo]{lang=ta-Arab}",
      "",
    ].join("\n");
    expect(fwmdNearMisses(matched, ["ta"])).toEqual([]);

    const alreadyListed = [
      "---",
      "fwmd: 1",
      "writing-systems:",
      "  ta:",
      "    font: Other Tamil",
      "---",
      "",
      "[foo]{lang=ta-Arab}",
      "",
    ].join("\n");
    expect(fwmdNearMisses(alreadyListed, ["ta"])).toEqual([]);

    const vernAddsNewNearMiss = [
      "---",
      "fwmd: 1",
      "writing-systems:",
      "  ta-Latn:",
      "    font: Charis",
      "---",
      "",
      "[foo]{lang=ta-Arab}",
      "",
    ].join("\n");
    expect(fwmdNearMisses(vernAddsNewNearMiss, ["ta"])).toEqual([
      {
        code: FWMD_WS_NEAR_MISS_CODE,
        severity: "warning",
        message:
          "writing system ta-Arab is not in the project's writing systems (not used for it: ta)",
        line: 7,
        startColumn: 11,
        endColumn: 18,
      },
    ]);
  });

  it("reports near misses across writing systems from multiple projects", () => {
    const doc = "---\nfwmd: 1\n---\n\n[foo]{lang=ta-Arab}\n";
    expect(fwmdNearMisses(doc, ["ta", "ta-Taml"])).toEqual([
      {
        code: FWMD_WS_NEAR_MISS_CODE,
        severity: "warning",
        message:
          "writing system ta-Arab is not in the project's writing systems (not used for it: ta, ta-Taml)",
        line: 4,
        startColumn: 11,
        endColumn: 18,
      },
    ]);
  });

  it("matches only top-level vernacular:/analysis: keys, not indented nested keys", () => {
    const doc = [
      "---",
      "fwmd: 1",
      "writing-systems:",
      "  en:",
      "    vernacular: ta-Arab",
      "vernacular: ta-Arab",
      "---",
      "",
      "[one]{.v}",
      "",
    ].join("\n");
    expect(fwmdNearMisses(doc, ["ta"])).toEqual([
      {
        code: FWMD_WS_NEAR_MISS_CODE,
        severity: "warning",
        message:
          "writing system ta-Arab in vernacular: is not in the project's writing systems (not used for it: ta)",
        line: 5,
        startColumn: 12,
        endColumn: 19,
      },
    ]);
  });

  it("handles a leading UTF-8 BOM on front matter", () => {
    const doc = "\uFEFF---\nfwmd: 1\nvernacular: ta-Arab\n---\n\n[foo]{.v}\n";
    expect(fwmdNearMisses(doc, ["ta"])).toEqual([
      {
        code: FWMD_WS_NEAR_MISS_CODE,
        severity: "warning",
        message:
          "writing system ta-Arab in vernacular: is not in the project's writing systems (not used for it: ta)",
        line: 2,
        startColumn: 12,
        endColumn: 19,
      },
    ]);
  });

  it("caps diagnostics at MAX_NEAR_MISSES_PER_FILE", () => {
    const paras = Array.from({ length: MAX_NEAR_MISSES_PER_FILE + 10 }, () => "[x]{lang=ta-Arab}");
    const doc = `---\nfwmd: 1\n---\n\n${paras.join("\n\n")}\n`;
    expect(fwmdNearMisses(doc, ["ta"])).toHaveLength(MAX_NEAR_MISSES_PER_FILE);
  });
});
