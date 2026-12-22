import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  visible: [] as { document: { uri: { toString(): string } } }[],
  shown: [] as unknown[],
}));

vi.mock("vscode", () => ({
  ViewColumn: { One: 1 },
  window: {
    get visibleTextEditors() {
      return h.visible;
    },
    showTextDocument: async (uri: unknown) => void h.shown.push(uri),
  },
}));

const { openPlace } = await import("./open-place.ts");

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
