import { describe, expect, it } from "vitest";
import { EXTRACT_SOURCE, extractProblems } from "./extract-problems.ts";

describe("extractProblems", () => {
  const text = "ab\r\ncd\nef";
  it("maps raw ranges to line and character, with the source and the code", () => {
    const [p] = extractProblems(text, [
      { severity: "warning", code: "json.truncated", raw: [4, 6], message: "cut off" },
    ]);
    expect(p).toEqual({
      range: { start: { line: 1, character: 0 }, end: { line: 1, character: 2 } },
      message: "cut off",
      code: "json.truncated",
      source: EXTRACT_SOURCE,
      severity: "warning",
    });
    expect(EXTRACT_SOURCE).toBe("vern extract");
  });

  it("shows an error as a warning: extraction problems are never errors", () => {
    const [p] = extractProblems(text, [
      { severity: "error", code: "xml.malformed", raw: [0, 0], message: "m" },
      { severity: "info", code: "code.x", raw: [8, 9], message: "i" },
    ]);
    expect(p?.severity).toBe("warning");
    const all = extractProblems(text, [
      { severity: "info", code: "code.x", raw: [8, 9], message: "i" },
    ]);
    expect(all[0]?.severity).toBe("information");
    expect(all[0]?.range.start).toEqual({ line: 2, character: 1 });
  });

  it("clamps a range past the end of the text", () => {
    const [p] = extractProblems("ab", [
      { severity: "info", code: "c", raw: [1, 99], message: "m" },
    ]);
    expect(p?.range.end).toEqual({ line: 0, character: 2 });
  });
});
