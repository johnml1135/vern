import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  visible: [] as { document: { uri: { toString(): string } } }[],
  shown: [] as unknown[],
  shownOpts: [] as unknown[],
  revealed: [] as { range: unknown; type: number }[],
  lines: ["plain line", 'a = "😀" bad = 1', "é = 2"] as string[],
}));

vi.mock("vscode", () => ({
  ViewColumn: { One: 1 },
  TextEditorRevealType: { InCenterIfOutsideViewport: 2 },
  Position: class {
    readonly line: number;
    readonly character: number;
    constructor(line: number, character: number) {
      this.line = line;
      this.character = character;
    }
  },
  Range: class {
    readonly start: unknown;
    readonly end: unknown;
    constructor(start: unknown, end: unknown) {
      this.start = start;
      this.end = end;
    }
  },
  Uri: {
    file: (fsPath: string) => ({ fsPath, toString: () => `file://${fsPath}` }),
  },
  workspace: {
    openTextDocument: async (u: unknown) => ({
      uri: u,
      get lineCount() {
        return h.lines.length;
      },
      lineAt: (i: number) => ({ text: h.lines[i] ?? "" }),
    }),
  },
  window: {
    get visibleTextEditors() {
      return h.visible;
    },
    showTextDocument: async (target: unknown, opts?: unknown) => {
      h.shown.push(target);
      h.shownOpts.push(opts);
      return {
        revealRange: (range: unknown, type: number) => h.revealed.push({ range, type }),
      };
    },
  },
}));

const { openPlace, openRefusedFile } = await import("./open-place.ts");
const { refusalLocation, scalarColumnToUtf16Offset } = await import("./refusal-location.ts");

const uri = { toString: () => "file:///note.fw.md" } as never;
const range = {} as never;

/** An FWMD Rich editor of the file, active or in the background; `reveal` succeeds either way. */
const editors = (active: boolean) => {
  const reveal = vi.fn(async () => true);
  const view = active ? { live: true, document: { uri } } : undefined;
  return { reveal, active: () => view } as never as Parameters<typeof openPlace>[0] & {
    reveal: typeof reveal;
  };
};

describe("openPlace", () => {
  beforeEach(() => {
    h.visible = [];
    h.shown = [];
    h.shownOpts = [];
    h.revealed = [];
  });

  it("reveals in a Rich editor when no text editor shows the file", async () => {
    const e = editors(false);
    await openPlace(e, uri, range);
    expect(e.reveal).toHaveBeenCalledWith(uri, range);
    expect(h.shown).toEqual([]);
  });

  it("takes a visible text editor over a Rich editor that is not the active one", async () => {
    h.visible = [{ document: { uri } }];
    const e = editors(false);
    await openPlace(e, uri, range);
    expect(e.reveal).not.toHaveBeenCalled();
    expect(h.shown).toEqual([uri]);
  });

  it("takes the active Rich editor over a text editor beside it", async () => {
    h.visible = [{ document: { uri } }];
    const e = editors(true);
    await openPlace(e, uri, range);
    expect(e.reveal).toHaveBeenCalled();
    expect(h.shown).toEqual([]);
  });
});

describe("refusalLocation and scalarColumnToUtf16Offset", () => {
  it("extracts valid 1-based line and column and ignores missing or invalid values", () => {
    expect(refusalLocation(undefined)).toBeUndefined();
    expect(refusalLocation({})).toBeUndefined();
    expect(refusalLocation({ line: 0, column: 2 })).toBeUndefined();
    expect(refusalLocation({ line: 1.5 })).toBeUndefined();
    expect(refusalLocation({ line: 3 })).toEqual({ line: 3 });
    expect(refusalLocation({ line: 3, column: 0 })).toEqual({ line: 3 });
    expect(refusalLocation({ line: 2, column: 9 })).toEqual({ line: 2, column: 9 });
  });

  it("converts 1-based Unicode scalar columns to 0-based UTF-16 offsets with clamping", () => {
    expect(scalarColumnToUtf16Offset("abc", undefined)).toBe(0);
    expect(scalarColumnToUtf16Offset("abc", 1)).toBe(0);
    expect(scalarColumnToUtf16Offset("abc", 3)).toBe(2);
    expect(scalarColumnToUtf16Offset("abc", 99)).toBe(3);
    // BMP non-ASCII character takes 1 UTF-16 code unit.
    expect(scalarColumnToUtf16Offset("é = 2", 3)).toBe(2);
    // Astral character `😀` is 1 Unicode scalar but 2 UTF-16 code units:
    // scalar 9 (`b`) is at UTF-16 offset 9 (`a = "😀" ` has length 9).
    expect(scalarColumnToUtf16Offset('a = "😀" bad = 1', 9)).toBe(9);
    expect(scalarColumnToUtf16Offset('a = "😀" bad = 1', 6)).toBe(5);
    expect(scalarColumnToUtf16Offset('a = "😀" bad = 1', 7)).toBe(7);
  });
});

describe("openRefusedFile", () => {
  beforeEach(() => {
    h.visible = [];
    h.shown = [];
    h.shownOpts = [];
    h.revealed = [];
    h.lines = ["plain line", 'a = "😀" bad = 1', "é = 2"];
  });

  it("opens normally when no location is given", async () => {
    await openRefusedFile("/w/.pangloss/word-lists.ta.toml");
    expect(h.shown).toHaveLength(1);
    expect(h.shownOpts).toEqual([undefined]);
    expect(h.revealed).toEqual([]);
  });

  it("selects and reveals the exact UTF-16 offset for astral characters", async () => {
    await openRefusedFile("/w/.pangloss/word-lists.ta.toml", { line: 2, column: 9 });
    expect(h.shownOpts[0]).toMatchObject({
      selection: {
        start: { line: 1, character: 9 },
        end: { line: 1, character: 9 },
      },
    });
    expect(h.revealed).toEqual([
      {
        range: {
          start: { line: 1, character: 9 },
          end: { line: 1, character: 9 },
        },
        type: 2,
      },
    ]);
  });

  it("clamps out-of-range line and column and defaults omitted column to 0", async () => {
    await openRefusedFile("/w/.pangloss/word-lists.ta.toml", { line: 99, column: 999 });
    expect(h.shownOpts[0]).toMatchObject({
      selection: {
        start: { line: 2, character: 5 },
        end: { line: 2, character: 5 },
      },
    });
    await openRefusedFile("/w/.pangloss/word-lists.ta.toml", { line: 1 });
    expect(h.shownOpts[1]).toMatchObject({
      selection: {
        start: { line: 0, character: 0 },
        end: { line: 0, character: 0 },
      },
    });
  });
});
