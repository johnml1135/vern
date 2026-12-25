import { describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  text: "",
  texts: {} as Record<string, string>,
  edits: [] as { path?: string; range: { start: number; end: number }; to: string }[],
  lastQp: undefined as
    | {
        canSelectMany?: boolean;
        keepScrollPosition?: boolean;
        title?: string;
        placeholder?: string;
        matchOnDescription?: boolean;
        matchOnDetail?: boolean;
        items: { label: string; description?: string; filePath?: string; isFileHeader?: true }[];
        selectedItems: {
          label: string;
          description?: string;
          filePath?: string;
          isFileHeader?: true;
        }[];
        select(
          next: {
            label: string;
            description?: string;
            filePath?: string;
            isFileHeader?: true;
          }[],
        ): void;
        accept(): void;
      }
    | undefined,
  onQpShow: undefined as (() => void) | undefined,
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
  window: {
    createQuickPick: () => {
      let onSelect: (items: typeof qp.selectedItems) => void = () => {};
      let onAccept: () => void = () => {};
      let onHide: () => void = () => {};
      const qp = {
        canSelectMany: false,
        keepScrollPosition: false,
        title: undefined as string | undefined,
        placeholder: undefined as string | undefined,
        matchOnDescription: false,
        matchOnDetail: false,
        items: [] as NonNullable<typeof h.lastQp>["items"],
        selectedItems: [] as NonNullable<typeof h.lastQp>["selectedItems"],
        onDidChangeSelection(fn: typeof onSelect) {
          onSelect = fn;
          return { dispose() {} };
        },
        onDidAccept(fn: typeof onAccept) {
          onAccept = fn;
          return { dispose() {} };
        },
        onDidHide(fn: typeof onHide) {
          onHide = fn;
          return { dispose() {} };
        },
        select(next: NonNullable<typeof h.lastQp>["selectedItems"]) {
          qp.selectedItems = next;
          onSelect(next);
        },
        accept() {
          onAccept();
        },
        show() {
          h.onQpShow?.();
        },
        hide() {
          onHide();
        },
        dispose() {},
      };
      h.lastQp = qp;
      return qp;
    },
  },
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
        return { occurrences: [...bAll, ...cAll], scanned: new Set([bPath, cPath]) };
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

  it("keeps existing sites and accurate unlisted count when rescan only covers some or zero paths (#561)", async () => {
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
    h.texts = {
      [`/${aPath}`]: makeLine(60),
      [`/${bPath}`]: makeLine(45),
      [`/${cPath}`]: makeLine(20),
    };
    const uris = new Map(
      [aPath, bPath, cPath].map((p) => [
        p,
        { path: `/${p}`, fsPath: `/${p}`, toString: () => `file:///${p}` },
      ]),
    );
    const plan = planFix(w, "tay", {
      occurrences: [...aAll, ...bAll.slice(0, 40)],
      count: 125,
      perFile: new Map([
        [aPath, 60],
        [bPath, 45],
        [cPath, 20],
      ]),
    });

    // Empty scanned set preserves all 100 kept sites and the 25 unlisted count.
    h.edits = [];
    let emptyPlaceHolder = "";
    const emptyOut = await applyScriptFix(
      plan,
      (p) => uris.get(p) as never,
      async (items, options) => {
        emptyPlaceHolder = options.placeHolder ?? "";
        return items;
      },
      async () => ({ occurrences: [], scanned: new Set() }),
    );
    expect(emptyOut).toEqual({ changed: 100, files: 2, skipped: 0, cancelled: false });
    expect(emptyPlaceHolder).toContain("25 more places not listed");

    // Partial rescan (b succeeded, c omitted by scope) expands b to 45 and leaves c's 20 unlisted.
    h.edits = [];
    let partialPlaceHolder = "";
    const partialOut = await applyScriptFix(
      plan,
      (p) => uris.get(p) as never,
      async (items, options) => {
        partialPlaceHolder = options.placeHolder ?? "";
        return items;
      },
      async () => ({ occurrences: bAll, scanned: new Set([bPath]) }),
    );
    expect(partialOut).toEqual({ changed: 105, files: 2, skipped: 0, cancelled: false });
    expect(partialPlaceHolder).toContain("105 places in 2 files.");
    expect(partialPlaceHolder).toContain("20 more places not listed");
  });

  it("pickWithGrouping keeps scroll position, live-syncs file headers and places, and applies only ticked items (#561)", async () => {
    const w = "t\u0430y";
    h.texts = {
      "/a.txt": `${w} ${w}`,
      "/b.txt": `${w} ${w}`,
    };
    h.edits = [];
    const occ = (path: string, col: number) => ({
      path,
      line: 0,
      column: col,
      start: col,
      end: col + 3,
    });
    const plan = planFix(w, "tay", {
      occurrences: [occ("/a.txt", 0), occ("/a.txt", 4), occ("/b.txt", 0), occ("/b.txt", 4)],
      count: 4,
      perFile: new Map([
        ["/a.txt", 2],
        ["/b.txt", 2],
      ]),
    });
    const uris = new Map(
      ["/a.txt", "/b.txt"].map((p) => [p, { path: p, fsPath: p, toString: () => `file://${p}` }]),
    );

    let headerADescAfterUntick = "";
    let headerBDescAfterSingle = "";
    h.onQpShow = () => {
      const qp = h.lastQp;
      if (!qp) return;
      expect(qp.canSelectMany).toBe(true);
      expect(qp.keepScrollPosition).toBe(true);
      expect(qp.matchOnDescription).toBe(true);
      expect(qp.matchOnDetail).toBe(true);
      const headerA = qp.items.find((i) => i.isFileHeader && i.filePath === "/a.txt");
      const headerB = qp.items.find((i) => i.isFileHeader && i.filePath === "/b.txt");
      const bFirst = qp.items.find((i) => !i.isFileHeader && i.filePath === "/b.txt");
      // Untick file header A -> both A places clear and description updates to "0 of 2 places".
      qp.select(qp.selectedItems.filter((i) => i !== headerA));
      headerADescAfterUntick = headerA?.description ?? "";
      expect(qp.selectedItems.some((i) => i.filePath === "/a.txt")).toBe(false);
      // Untick first place in B -> header B clears and description updates to "1 of 2 places".
      qp.select(qp.selectedItems.filter((i) => i !== bFirst));
      headerBDescAfterSingle = headerB?.description ?? "";
      expect(qp.selectedItems.includes(headerB as NonNullable<typeof headerB>)).toBe(false);
      qp.accept();
    };
    try {
      const out = await applyScriptFix(plan, (p) => uris.get(p) as never);
      expect(headerADescAfterUntick).toBe("0 of 2 places");
      expect(headerBDescAfterSingle).toBe("1 of 2 places");
      expect(out).toEqual({ changed: 1, files: 1, skipped: 0, cancelled: false });
      expect(h.edits).toEqual([{ path: "/b.txt", range: { start: 4, end: 7 }, to: "tay" }]);
    } finally {
      h.onQpShow = undefined;
    }
  });
});
