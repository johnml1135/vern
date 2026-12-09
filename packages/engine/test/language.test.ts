import { describe, expect, it } from "vitest";
import {
  applyDetection,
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
