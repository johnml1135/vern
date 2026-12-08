import { describe, expect, it } from "vitest";
import {
  applyDetection,
  documentLanguage,
  lookupFolderLanguages,
  noDetector,
  resolveSentenceLanguages,
  resolveSpanLanguages,
  type SentenceDetector,
} from "../src/index.ts";

const none = {};
describe("resolveSpanLanguages precedence", () => {
  it("uses markup first", () => {
    const r = resolveSpanLanguages(
      { languages: ["a"] },
      { file: ["b"], folder: ["c"], config: ["d"], default: "z" },
    );
    expect(r).toEqual({ languages: ["a"], source: "markup" });
  });
  it("then file", () => {
    expect(
      resolveSpanLanguages(none, { file: ["b"], folder: ["c"], config: ["d"], default: "z" })
        .source,
    ).toBe("file");
  });
  it("then folder", () => {
    expect(resolveSpanLanguages(none, { folder: ["c"], config: ["d"], default: "z" }).source).toBe(
      "folder",
    );
  });
  it("then config", () => {
    expect(resolveSpanLanguages(none, { config: ["d", "e"], default: "z" })).toEqual({
      languages: ["d", "e"],
      source: "config",
    });
  });
  it("then the default", () => {
    expect(resolveSpanLanguages(none, { default: "z" })).toEqual({
      languages: ["z"],
      source: "default",
    });
  });
  it("treats empty lists as undeclared", () => {
    expect(
      resolveSpanLanguages({ languages: [] }, { file: [], config: ["d"], default: "z" }).source,
    ).toBe("config");
  });
  it("keeps order and drops duplicates", () => {
    const r = resolveSpanLanguages({ languages: ["swh", "en", "swh", "fr"] }, { default: "z" });
    expect(r.languages).toEqual(["swh", "en", "fr"]);
  });
  it("does not merge markup with config", () => {
    expect(
      resolveSpanLanguages({ languages: ["a"] }, { config: ["d"], default: "z" }).languages,
    ).toEqual(["a"]);
  });
});

describe("lookupFolderLanguages", () => {
  const map = { "": ["en"], texts: ["swh"], "texts/legal": ["en", "swh"] };
  it("takes the longest folder prefix", () => {
    expect(lookupFolderLanguages(map, "texts/legal/a.md")).toEqual(["en", "swh"]);
    expect(lookupFolderLanguages(map, "texts/a.md")).toEqual(["swh"]);
    expect(lookupFolderLanguages(map, "other/a.md")).toEqual(["en"]);
  });
  it("matches whole segments only", () => {
    expect(lookupFolderLanguages({ texts: ["swh"] }, "textsX/a.md")).toBeUndefined();
  });
  it("normalises separators", () => {
    expect(lookupFolderLanguages({ "texts/": ["swh"] }, "texts\\a.md")).toEqual(["swh"]);
  });
});

describe("detection seam", () => {
  const declared = { languages: ["swh", "en"], source: "config" } as const;
  it("is undetected by default", async () => {
    expect(await resolveSentenceLanguages(declared, "hello", noDetector)).toBe(declared);
  });
  it("moves the detected language first", () => {
    expect(applyDetection(declared, { kind: "detected", language: "en" }).languages).toEqual([
      "en",
      "swh",
    ]);
  });
  it("ignores a language outside the declared set", () => {
    expect(applyDetection(declared, { kind: "detected", language: "fr" })).toBe(declared);
  });
  it("lets markup beat detection and never calls the detector", async () => {
    let called = false;
    const detector: SentenceDetector = {
      detect: () => {
        called = true;
        return { kind: "detected", language: "en" };
      },
    };
    const markup = { languages: ["swh", "en"], source: "markup" } as const;
    expect(await resolveSentenceLanguages(markup, "x", detector)).toBe(markup);
    expect(called).toBe(false);
  });
  it("passes the declared set to an async detector", async () => {
    const detector: SentenceDetector = {
      detect: async (_s, candidates) => ({ kind: "detected", language: candidates[1] ?? "" }),
    };
    expect((await resolveSentenceLanguages(declared, "x", detector)).languages).toEqual([
      "en",
      "swh",
    ]);
  });
});

describe("documentLanguage", () => {
  it("is primary at exactly 90%", () => {
    const r = documentLanguage({ swh: 90, en: 10 }, "swh");
    expect(r).toMatchObject({ kind: "primary", language: "swh", assumed: false });
  });
  it("is multilingual just under 90%", () => {
    const r = documentLanguage({ swh: 89, en: 11 }, "swh");
    expect(r.kind).toBe("multilingual");
    expect(r.shares.map((s) => s.language)).toEqual(["swh", "en"]);
  });
  it("is multilingual for 899 of 1000", () => {
    expect(documentLanguage({ swh: 899, en: 101 }, "swh").kind).toBe("multilingual");
    expect(documentLanguage({ swh: 900, en: 100 }, "swh").kind).toBe("primary");
  });
  it("is primary at 100% with one language", () => {
    expect(documentLanguage(new Map([["en", 4]]), "swh")).toMatchObject({
      kind: "primary",
      language: "en",
      assumed: false,
    });
  });
  it("is multilingual on a tie, keeping input order", () => {
    const r = documentLanguage({ en: 5, swh: 5 }, "en");
    expect(r.kind).toBe("multilingual");
    expect(r.shares.map((s) => s.language)).toEqual(["en", "swh"]);
  });
  it("gives shares that sum to 1", () => {
    const r = documentLanguage({ a: 1, b: 2, c: 3 }, "a");
    expect(r.shares.reduce((s, x) => s + x.share, 0)).toBeCloseTo(1);
  });
  it("assumes the primary when nothing parses", () => {
    expect(documentLanguage({}, "swh")).toEqual({
      kind: "primary",
      language: "swh",
      assumed: true,
      shares: [],
    });
    expect(documentLanguage({ swh: 0, en: 0 }, "swh")).toMatchObject({ assumed: true });
  });
  it("ignores negative and non-finite counts", () => {
    expect(documentLanguage({ en: -3, swh: Number.NaN }, "x")).toMatchObject({
      assumed: true,
      language: "x",
    });
  });
});
