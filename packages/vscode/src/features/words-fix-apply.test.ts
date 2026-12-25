import { describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  text: "",
  texts: {} as Record<string, string>,
  edits: [] as { path?: string; range: { start: number; end: number }; to: string }[],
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
      u: { path?: string },
      r: { start: { character: number }; end: { character: number } },
      to: string,
    ) {
      h.edits.push({
        ...(u.path ? { path: u.path } : {}),
        range: { start: r.start.character, end: r.end.character },
        to,
      });
    }
  },
  workspace: {
    openTextDocument: async (uri: { path: string; fsPath: string }) => {
      const content = h.texts[uri.path] ?? h.text;
      return {
        uri,
        languageId: "markdown",
        isDirty: false,
        lineCount: 1,
        lineAt: () => ({ text: content }),
        offsetAt: (p: { character: number }) => p.character,
        getText: (r?: { start: { character: number }; end: { character: number } }) =>
          r ? content.slice(r.start.character, r.end.character) : content,
      };
    },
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
    expect(h.edits).toEqual([{ path: "/a.md", range: { start, end }, to: "&#2962;\u0b95\u0bcd" }]);
  });
});

describe("Fix Look-alike Letters on a word with bold inside it (#686)", () => {
  it("changes the letter and leaves the markers where they were", async () => {
    h.text = "un**h\u0430py** x";
    h.texts = {};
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
    expect(h.edits).toEqual([{ path: "/a.md", range: { start: 0, end }, to: "un**hapy" }]);
  });
});

describe("Fix Look-alike Letters grouping and >100 places (#561)", () => {
  it("groups preview items by file and rescans files with unlisted places so all 125 are fixed in one pass", async () => {
    const w = "t\u0430y";
    const makeLine = (n: number) => Array.from({ length: n }, () => w).join(" ");
    const makeOccs = (path: string, n: number) =>
      Array.from({ length: n }, (_, i) => ({
        path,
        line: 0,
        column: i * 4,
        start: i * 4,
        end: i * 4 + 3,
      }));
    const aPath = "texts/a.txt";
    const bPath = "texts/b.txt";
    const cPath = "texts/c.txt";
    const aAll = makeOccs(aPath, 60);
    const bAll = makeOccs(bPath, 45);
    const cAll = makeOccs(cPath, 20);
    h.texts = {
      [`/${aPath}`]: makeLine(60),
      [`/${bPath}`]: makeLine(45),
      [`/${cPath}`]: makeLine(20),
    };
    h.edits = [];
    const plan = planFix(w, "tay", {
      // Simulate the scan's 100-place cap: all 60 of a, first 40 of b, none of c.
      occurrences: [...aAll, ...bAll.slice(0, 40)],
      count: 125,
      perFile: new Map([
        [aPath, 60],
        [bPath, 45],
        [cPath, 20],
      ]),
    });
    const uris = new Map(
      [aPath, bPath, cPath].map((p) => [
        p,
        { path: `/${p}`, fsPath: `/${p}`, toString: () => `file:///${p}` },
      ]),
    );
    const rescanned: string[][] = [];
    let previewLabels: string[] = [];
    let previewPlaceHolder = "";
    const out = await applyScriptFix(
      plan,
      (p) => uris.get(p) as never,
      async (items, options) => {
        previewLabels = items
          .filter((i) => i.isFileHeader)
          .map((i) => `${i.label} (${i.description})`);
        previewPlaceHolder = options.placeHolder ?? "";
        return items;
      },
      async (paths) => {
        rescanned.push([...paths]);
        return [...bAll, ...cAll];
      },
    );
    expect(rescanned).toEqual([[bPath, cPath]]);
    expect(previewLabels).toEqual([
      "$(file) a.txt (60 places)",
      "$(file) b.txt (45 places)",
      "$(file) c.txt (20 places)",
    ]);
    expect(previewPlaceHolder).toContain("125 places in 3 files.");
    expect(previewPlaceHolder).not.toContain("not listed");
    expect(out).toEqual({ changed: 125, files: 3, skipped: 0, cancelled: false });
    expect(h.edits).toHaveLength(125);
  });
});
