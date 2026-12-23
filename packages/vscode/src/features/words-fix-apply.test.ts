import { describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  text: "",
  edits: [] as { range: { start: number; end: number }; to: string }[],
}));

// One-line documents: a column is an offset.
vi.mock("vscode", () => ({
  Range: class {
    start: { line: number; character: number };
    end: { line: number; character: number };
    constructor(a: number, b: number, c: number, d: number) {
      this.start = { line: a, character: b };
      this.end = { line: c, character: d };
    }
  },
  Uri: {},
  window: {},
  WorkspaceEdit: class {
    replace(
      _u: unknown,
      r: { start: { character: number }; end: { character: number } },
      to: string,
    ) {
      h.edits.push({ range: { start: r.start.character, end: r.end.character }, to });
    }
  },
  workspace: {
    openTextDocument: async (uri: { path: string; fsPath: string }) => ({
      uri,
      languageId: "markdown",
      isDirty: false,
      lineCount: 1,
      lineAt: () => ({ text: h.text }),
      offsetAt: (p: { character: number }) => p.character,
      getText: (r?: { start: { character: number }; end: { character: number } }) =>
        r ? h.text.slice(r.start.character, r.end.character) : h.text,
    }),
    applyEdit: async () => true,
  },
}));

import { planFix } from "../words-fix.ts";
import { applyScriptFix } from "./words-fix-apply.ts";

const WORD = "\u0b90\u0b95\u0bcd";
const uri = { path: "/a.md", fsPath: "/a.md", toString: () => "file:///a.md" };

describe("Fix Look-alike Letters on a letter saved as a code (#685)", () => {
  it("changes the place and keeps the code the bold needs", async () => {
    h.text = "**\u0b85\u0bb5\u0ba9\u0bcd.**&#2960;\u0b95\u0bcd";
    h.edits = [];
    const start = h.text.indexOf("&#");
    const end = h.text.length;
    const plan = planFix(WORD, "\u0b92\u0b95\u0bcd", {
      occurrences: [{ path: "/a.md", line: 0, column: start, start, end }],
      count: 1,
    } as never);
    const out = await applyScriptFix(
      plan,
      () => uri as never,
      async (items) => items,
    );
    expect(out).toMatchObject({ changed: 1, skipped: 0 });
    expect(h.edits).toEqual([{ range: { start, end }, to: "&#2962;\u0b95\u0bcd" }]);
  });
});

describe("Fix Look-alike Letters on a word with bold inside it (#686)", () => {
  it("changes the letter and leaves the markers where they were", async () => {
    h.text = "un**h\u0430py** x";
    h.edits = [];
    const end = h.text.lastIndexOf("**");
    const plan = planFix("unh\u0430py", "unhapy", {
      occurrences: [{ path: "/a.md", line: 0, column: 0, start: 0, end }],
      count: 1,
    } as never);
    const out = await applyScriptFix(
      plan,
      () => uri as never,
      async (items) => items,
    );
    expect(out).toMatchObject({ changed: 1, skipped: 0 });
    expect(h.edits).toEqual([{ range: { start: 0, end }, to: "un**hapy" }]);
  });
});
