import { describe, expect, it } from "vitest";
import { readyInfo, type ServeReady } from "../src/index.ts";

const base: ServeReady = {
  type: "ready",
  schema: "pangloss.serve",
  schemaVersion: 4,
  loadMs: 1,
  diagnostics: [],
};

describe("readyInfo", () => {
  it("invents nothing when the identity fields are absent", () => {
    expect(readyInfo(base)).toEqual({});
  });

  it("reads every field", () => {
    const info = readyInfo({
      ...base,
      grammarId: "pg1:aa:bb:0.39.21+55253ad82f7b",
      grammarIdParts: { semantic: "aa", writingSystems: "bb", engineBuild: "0.39.21+55253ad82f7b" },
      configHash: "cc",
      capabilities: ["parse", "match", 7],
      engine: { version: "0.39.21", build: "x" },
      limits: { workSteps: 5, memMib: 100, odd: "no" },
    });
    expect(info).toEqual({
      grammar: { grammarId: "pg1:aa:bb:0.39.21+55253ad82f7b", configHash: "cc", cacheable: true },
      grammarIdParts: { semantic: "aa", writingSystems: "bb", engineBuild: "0.39.21+55253ad82f7b" },
      capabilities: ["parse", "match"],
      engine: { version: "0.39.21", build: "x" },
      limits: { workSteps: 5, memMib: 100 },
    });
  });

  it("is not cacheable when the build is +unknown", () => {
    expect(readyInfo({ ...base, grammarId: "pg1:aa:bb:0.39.21+unknown" }).grammar).toEqual({
      grammarId: "pg1:aa:bb:0.39.21+unknown",
      cacheable: false,
    });
  });

  it("keeps the diagnostics that carry a code and leaves out an empty list", () => {
    expect(readyInfo({ ...base, diagnostics: [] })).toEqual({});
    expect(
      readyInfo({
        ...base,
        diagnostics: [
          {
            level: "warning",
            code: "fwdata.conflicting-spelling-marks",
            description: "d",
            extra: 1,
          },
          { level: "warning" },
          "x",
        ],
      }),
    ).toEqual({
      diagnostics: [
        { level: "warning", code: "fwdata.conflicting-spelling-marks", description: "d" },
      ],
    });
  });

  it("ignores mistyped fields", () => {
    expect(readyInfo({ ...base, grammarId: 5 as never, limits: [] as never })).toEqual({});
  });

  it("reads inputsStamp when a string and omits it when absent or mistyped", () => {
    const stamp = "a".repeat(64);
    expect(readyInfo({ ...base, inputsStamp: stamp })).toEqual({ inputsStamp: stamp });
    expect("inputsStamp" in readyInfo(base)).toBe(false);
    expect("inputsStamp" in readyInfo({ ...base, inputsStamp: 42 as never })).toBe(false);
  });

  it("reads writingSystems, dictionaries, spellingMarks, and grammars", () => {
    const stamp = "b".repeat(64);
    const info = readyInfo({
      ...base,
      writingSystems: {
        vernacular: [
          {
            tag: "ar",
            direction: "rtl",
            defaultFont: "Scheherazade New",
            default: true,
            exemplar: ["ا", "ب"],
            auxiliary: ["پ"],
            punctuation: ["،", "۔"],
          },
          { tag: "ar-fonipa", direction: "sideways", defaultFont: 7, exemplar: ["a", 42] },
          { missingTag: true },
        ],
        analysis: [{ tag: "en", direction: "ltr", default: true }, { tag: "fr" }],
      },
      dictionaries: [
        {
          language: "en",
          sourceId: "/packs/en",
          sourceSha256: "deadbeef",
          version: "1.0.0",
          licence: "MIT",
        },
        { language: "fr" },
      ],
      spellingMarks: [
        {
          language: "en",
          sourceSha256: "cafebabe",
          correct: 2,
          incorrect: 3,
          projectGuid: "0d5d2ba6-bda0-45b2-b623-1d078a3b284e",
        },
        { language: "xx", sourceSha256: "bad", correct: -1, incorrect: 0 },
      ],
      grammars: [
        {
          grammarId: "pg1:aa:bb:0.52.0+1234",
          grammarIdParts: { semantic: "aa", writingSystems: "bb", engineBuild: "0.52.0+1234" },
          languages: ["ar", 5],
          default: true,
          configHash: "cc",
          inputsStamp: stamp,
          writingSystems: {
            vernacular: [{ tag: "ar", direction: "rtl", default: true }],
            analysis: [{ tag: "en", default: true }],
          },
          hasScriptInventory: true,
          diagnostics: [{ level: "warning", code: "x", description: "d" }],
        },
        { notAGrammar: true },
      ],
    });
    expect(info).toEqual({
      writingSystems: {
        vernacular: [
          {
            tag: "ar",
            direction: "rtl",
            defaultFont: "Scheherazade New",
            default: true,
            exemplar: ["ا", "ب"],
            auxiliary: ["پ"],
            punctuation: ["،", "۔"],
          },
          { tag: "ar-fonipa" },
        ],
        analysis: [{ tag: "en", direction: "ltr", default: true }, { tag: "fr" }],
      },
      dictionaries: [
        {
          language: "en",
          sourceId: "/packs/en",
          sourceSha256: "deadbeef",
          version: "1.0.0",
          licence: "MIT",
        },
      ],
      spellingMarks: [
        {
          language: "en",
          sourceSha256: "cafebabe",
          correct: 2,
          incorrect: 3,
          projectGuid: "0d5d2ba6-bda0-45b2-b623-1d078a3b284e",
        },
      ],
      grammars: [
        {
          grammarId: "pg1:aa:bb:0.52.0+1234",
          grammarIdParts: { semantic: "aa", writingSystems: "bb", engineBuild: "0.52.0+1234" },
          languages: ["ar"],
          default: true,
          configHash: "cc",
          inputsStamp: stamp,
          writingSystems: {
            vernacular: [{ tag: "ar", direction: "rtl", default: true }],
            analysis: [{ tag: "en", default: true }],
          },
          hasScriptInventory: true,
          diagnostics: [{ level: "warning", code: "x", description: "d" }],
        },
      ],
    });
  });

  it("omits writingSystems, dictionaries, spellingMarks, and grammars when empty or mistyped", () => {
    expect(
      readyInfo({
        ...base,
        writingSystems: { vernacular: [{ tag: "en" }] },
        dictionaries: [],
        spellingMarks: [],
        grammars: [],
      }),
    ).toEqual({});
    expect(
      readyInfo({
        ...base,
        writingSystems: "nope",
        dictionaries: "nope",
        spellingMarks: {},
        grammars: 42,
      }),
    ).toEqual({});
  });
});
