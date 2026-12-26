import { describe, expect, it } from "vitest";
import {
  applyGlossesPayload,
  buildInterlinearLines,
  splitGlossTokens,
  tokenizeRawSegment,
  wordKey,
  wordStateFromAnalysis,
} from "./interlinear-doc.ts";
import { indonesianWs, membaca, membacanya, membacaz, sampleEntries } from "./sample.ts";

describe("applyGlossesPayload", () => {
  const parsed = { state: "parsed" as const, readings: [{ morph: "a", gloss: "b" }] };
  const fresh = { state: "parsed" as const, readings: [{ morph: "c", gloss: "d" }] };

  it("drops stale generations and resets cleanly on same-name reload", () => {
    const start = { generation: 2, version: 5, glosses: { k1: parsed } };

    // Stale pre-reload batch is ignored
    expect(applyGlossesPayload(start, { generation: 1, version: 5, entries: { k2: fresh } })).toBe(
      start,
    );

    // Reset push clears prior entries immediately even on same version
    const reset = applyGlossesPayload(start, {
      generation: 3,
      version: 5,
      reset: true,
      entries: {},
    });
    expect(reset).toEqual({ generation: 3, version: 5, glosses: {} });

    // Matching generation + version merges streamed batches
    const m1 = applyGlossesPayload(reset, { generation: 3, version: 5, entries: { k1: parsed } });
    const m2 = applyGlossesPayload(m1, { generation: 3, version: 5, entries: { k2: fresh } });
    expect(m2.glosses).toEqual({ k1: parsed, k2: fresh });

    // Stale document version on same generation is dropped
    expect(applyGlossesPayload(m2, { generation: 3, version: 4, entries: { k3: fresh } })).toBe(m2);
  });
});

describe("wordKey", () => {
  it("keeps distinct projects and languages separate", () => {
    expect(wordKey("p1", "sw", "nina")).not.toBe(wordKey("p2", "sw", "nina"));
    expect(wordKey("p1", "sw", "nina")).not.toBe(wordKey("p1", "en", "nina"));
    expect(wordKey("p1", undefined, "nina")).toBe("p1\u0000\u0000nina");
  });
});

describe("wordStateFromAnalysis", () => {
  it("projects PanGloss analyses via interlinearModels and glossTiersOf", () => {
    const entry = sampleEntries.find((e) => e.id === "c0ea3a41-9c3c-4927-a464-82f99e378e8e");
    const heads = entry ? { [entry.id]: "meN-" } : {};
    const state = wordStateFromAnalysis(membaca, indonesianWs, heads);
    expect(state.state).toBe("parsed");
    expect(state.readings).toEqual([{ morph: "meⁿ-baca", gloss: "AV-read", gram: "v-v" }]);
  });

  it("keeps multiple distinct readings for ambiguous words", () => {
    const state = wordStateFromAnalysis(membacanya, indonesianWs);
    expect(state.state).toBe("parsed");
    expect(state.readings).toHaveLength(2);
    expect(state.readings.map((r) => r.gloss)).toEqual(["AV-read", "AV2-read"]);
  });

  it("marks guessed analyses and returns unknown when there are no analyses", () => {
    const guessed = wordStateFromAnalysis(membacaz, indonesianWs);
    expect(guessed.state).toBe("parsed");
    expect(guessed.readings[0]?.guessed).toBe(true);

    const unknown = wordStateFromAnalysis(
      { ...membaca, status: "no-parse", analyses: [] },
      indonesianWs,
    );
    expect(unknown).toEqual({ state: "unknown", readings: [] });
  });
});

describe("tokenizeRawSegment", () => {
  it("highlights USFM markers, verse/chapter numbers, and footnote spans", () => {
    const text = "\\v 12 In \\f + \\fr 1:1 \\ft note\\f* beginning";
    const tokens = tokenizeRawSegment(text, 10);
    expect(tokens.map((t) => [t.kind, t.text])).toEqual([
      ["marker", "\\v"],
      ["text", " "],
      ["number", "12"],
      ["text", " In "],
      ["footnote", "\\f"],
      ["footnote", " + "],
      ["footnote", "\\fr"],
      ["footnote", " 1:1 "],
      ["footnote", "\\ft"],
      ["footnote", " note"],
      ["footnote", "\\f*"],
      ["text", " beginning"],
    ]);
    // Exact offset preservation
    for (const tok of tokens) {
      expect(text.slice(tok.start - 10, tok.end - 10)).toBe(tok.text);
    }
  });
});

describe("buildInterlinearLines", () => {
  it("preserves exact UTF-16 offsets across CRLF lines and interleaves raw and word tokens", () => {
    const text = "\\v 1 Habari za\r\n\\v 2 asubuhi";
    const spans = [
      {
        start: 5,
        end: 11,
        text: "Habari",
        project: "p1",
        lang: "sw",
        key: wordKey("p1", "sw", "Habari"),
      },
      { start: 12, end: 14, text: "za", project: "p1", lang: "sw", key: wordKey("p1", "sw", "za") },
      {
        start: 21,
        end: 28,
        text: "asubuhi",
        project: "p1",
        lang: "sw",
        key: wordKey("p1", "sw", "asubuhi"),
      },
    ];
    const lines = buildInterlinearLines(text, spans);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({ line: 0, start: 0, end: 14, text: "\\v 1 Habari za" });
    expect(lines[0]?.tokens.map((t) => t.kind)).toEqual(["raw", "word", "raw", "word"]);
    expect(lines[1]).toMatchObject({ line: 1, start: 16, end: 28, text: "\\v 2 asubuhi" });
    expect(lines[1]?.tokens.map((t) => t.kind)).toEqual(["raw", "word"]);
    expect(text.slice(spans[2]?.start, spans[2]?.end)).toBe("asubuhi");
  });

  it("handles trailing newline and empty lines", () => {
    const lines = buildInterlinearLines("a\n\nb\n", []);
    expect(lines.map((l) => l.text)).toEqual(["a", "", "b", ""]);
  });
});

describe("splitGlossTokens", () => {
  it("classifies Leipzig tags, lexical stems, and separators", () => {
    expect(splitGlossTokens("SM.3SG.1-PST-begin-IND")).toEqual([
      { kind: "tag", text: "SM.3SG.1" },
      { kind: "sep", text: "-" },
      { kind: "tag", text: "PST" },
      { kind: "sep", text: "-" },
      { kind: "stem", text: "begin" },
      { kind: "sep", text: "-" },
      { kind: "tag", text: "IND" },
    ]);
    expect(splitGlossTokens("read.TR-PST")).toEqual([
      { kind: "stem", text: "read" },
      { kind: "sep", text: "." },
      { kind: "tag", text: "TR" },
      { kind: "sep", text: "-" },
      { kind: "tag", text: "PST" },
    ]);
    expect(splitGlossTokens("a=b")).toEqual([
      { kind: "stem", text: "a" },
      { kind: "sep", text: "=" },
      { kind: "stem", text: "b" },
    ]);
    expect(splitGlossTokens("?")).toEqual([{ kind: "stem", text: "?" }]);
  });
});
