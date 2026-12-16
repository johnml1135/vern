import type { LensSpan } from "@vern/engine";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type DrawDoc, LensDrawer } from "./lens-draw.ts";
import { SLICE_ITEMS } from "./slices.ts";

interface Doc extends DrawDoc {
  key: string;
}
const span = (language: string, start: number): LensSpan => ({
  start,
  end: start + 1,
  chars: 1,
  language,
  source: "markup",
});
const many = (n: number, language = "ta") => Array.from({ length: n }, (_, i) => span(language, i));
const big = 3 * SLICE_ITEMS + 1; // four slices

/** A drawer over a fake document and fake time: every slice of ranges takes 20 ms, so each slice end is a turn of the loop. */
function setup(editors = 1) {
  const doc: Doc = { key: "a", version: 1, isClosed: false };
  const made: number[] = []; // the running count of ranges made, at each one
  const set: { editor: number; language: string; ranges: number }[] = [];
  let during: (slice: number) => void = () => {};
  let languages = ["ta"];
  const drawer = new LensDrawer<Doc, number, [number, number]>({
    editors: () => Array.from({ length: editors }, (_, i) => i),
    keyOf: (d) => d.key,
    rangeOf: (_d, s) => {
      made.push(made.length + 1);
      if (made.length % SLICE_ITEMS === 0) {
        during(made.length / SLICE_ITEMS);
        vi.advanceTimersByTime(20);
      }
      return [s.start, s.end];
    },
    languages: () => languages,
    setLens: (editor, language, ranges) =>
      void set.push({ editor, language, ranges: ranges.length }),
  });
  return {
    doc,
    drawer,
    made,
    set,
    onSlice: (f: (slice: number) => void) => {
      during = f;
    },
    setLanguages: (l: string[]) => {
      languages = l;
    },
  };
}

describe("LensDrawer (#442)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("a document of few spans is drawn at once, with no turn of the loop", () => {
    const t = setup(2);
    const ticket = t.drawer.begin(t.doc);
    void t.drawer.lens(t.doc, many(10), 1, ticket);
    expect(t.set).toEqual([
      { editor: 0, language: "ta", ranges: 10 },
      { editor: 1, language: "ta", ranges: 10 },
    ]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("no editor, no work", async () => {
    const t = setup(0);
    await t.drawer.lens(t.doc, many(big), 1, t.drawer.begin(t.doc));
    expect(t.made).toEqual([]);
    expect(t.set).toEqual([]);
  });

  it("one slice of a large document makes at most SLICE_ITEMS ranges before the loop turns", async () => {
    const t = setup();
    const done = t.drawer.lens(t.doc, many(big), 1, t.drawer.begin(t.doc));
    expect(t.made).toHaveLength(SLICE_ITEMS); // counted before any timer ran
    expect(t.set).toEqual([]); // nothing half-built is set
    await vi.advanceTimersByTimeAsync(1000);
    await done;
    expect(t.made).toHaveLength(big);
    expect(t.set).toEqual([{ editor: 0, language: "ta", ranges: big }]);
  });

  it("sets every language's ranges, an empty list for a language with none", async () => {
    const t = setup();
    t.setLanguages(["ta", "en"]);
    const done = t.drawer.lens(t.doc, many(big), 1, t.drawer.begin(t.doc));
    await vi.advanceTimersByTimeAsync(1000);
    await done;
    expect(t.set).toEqual([
      { editor: 0, language: "ta", ranges: big },
      { editor: 0, language: "en", ranges: 0 },
    ]);
  });

  it("an edit during the pass: nothing is set and no slice runs after it", async () => {
    const t = setup();
    t.onSlice((n) => n === 1 && t.doc.version++);
    const done = t.drawer.lens(t.doc, many(big), 1, t.drawer.begin(t.doc));
    await vi.advanceTimersByTimeAsync(1000);
    await done;
    expect(t.made).toHaveLength(SLICE_ITEMS);
    expect(t.set).toEqual([]);
  });

  it("a close during the pass: nothing is set", async () => {
    const t = setup();
    t.onSlice((n) => {
      if (n === 1) t.doc.isClosed = true;
    });
    const done = t.drawer.lens(t.doc, many(big), 1, t.drawer.begin(t.doc));
    await vi.advanceTimersByTimeAsync(1000);
    await done;
    expect(t.made).toHaveLength(SLICE_ITEMS);
    expect(t.set).toEqual([]);
  });

  it("forgotten, as the controller clears a closed document: the pass stops", async () => {
    const t = setup();
    t.onSlice((n) => n === 1 && t.drawer.forget(t.doc));
    const done = t.drawer.lens(t.doc, many(big), 1, t.drawer.begin(t.doc));
    await vi.advanceTimersByTimeAsync(1000);
    await done;
    expect(t.made).toHaveLength(SLICE_ITEMS);
    expect(t.set).toEqual([]);
  });

  it("close and reopen: the older pass stops and only the pass for the reopened document sets", async () => {
    const t = setup();
    const reopened: Doc = { key: "a", version: 1, isClosed: false };
    t.onSlice((n) => {
      if (n === 1) {
        t.drawer.forget(t.doc);
        t.doc.isClosed = true;
        t.onSlice(() => {});
        void t.drawer.lens(reopened, many(big), 1, t.drawer.begin(reopened));
      }
    });
    const first = t.drawer.lens(t.doc, many(big), 1, t.drawer.begin(t.doc));
    await vi.advanceTimersByTimeAsync(2000);
    await first;
    expect(t.set).toEqual([{ editor: 0, language: "ta", ranges: big }]);
    expect(t.made).toHaveLength(SLICE_ITEMS + big);
  });

  it("a newer draw (a settings change, a new share) passes the older one", async () => {
    const t = setup();
    t.onSlice((n) => {
      if (n === 1) {
        t.onSlice(() => {});
        void t.drawer.lens(t.doc, many(big), 1, t.drawer.begin(t.doc));
      }
    });
    const first = t.drawer.lens(t.doc, many(big), 1, t.drawer.begin(t.doc));
    await vi.advanceTimersByTimeAsync(2000);
    await first;
    expect(t.set).toHaveLength(1);
    expect(t.made).toHaveLength(SLICE_ITEMS + big);
  });

  it("the lens switched off during the pass: the clear stands and the older pass sets nothing", async () => {
    const t = setup();
    t.onSlice((n) => {
      if (n === 1) void t.drawer.lens(t.doc, [], 1, t.drawer.begin(t.doc)); // the lens off draws no spans
    });
    const first = t.drawer.lens(t.doc, many(big), 1, t.drawer.begin(t.doc));
    await vi.advanceTimersByTimeAsync(2000);
    await first;
    expect(t.set).toEqual([{ editor: 0, language: "ta", ranges: 0 }]);
  });

  it("ranges for the colour: few at once; many in slices, set only when all are made, stale ones dropped", async () => {
    const t = setup();
    const got: number[] = [];
    void t.drawer.rangesOf(t.doc, many(5), (r) => got.push(r.length));
    expect(got).toEqual([5]);

    t.drawer.begin(t.doc);
    const done = t.drawer.rangesOf(t.doc, many(big), (r) => got.push(r.length));
    expect(t.made).toHaveLength(5 + SLICE_ITEMS);
    await vi.advanceTimersByTimeAsync(1000);
    await done;
    expect(got).toEqual([5, big]);
  });

  it.each([
    ["an edit", (t: ReturnType<typeof setup>) => t.doc.version++],
    ["a newer draw", (t: ReturnType<typeof setup>) => t.drawer.begin(t.doc)],
    [
      "a close",
      (t: ReturnType<typeof setup>) => {
        t.doc.isClosed = true;
      },
    ],
  ])("ranges for the colour are dropped after %s during the pass", async (_name, stop) => {
    const t = setup();
    const got: number[] = [];
    t.drawer.begin(t.doc);
    t.onSlice((n) => n === 1 && stop(t));
    const done = t.drawer.rangesOf(t.doc, many(big), (r) => got.push(r.length));
    await vi.advanceTimersByTimeAsync(1000);
    await done;
    expect(t.made).toHaveLength(SLICE_ITEMS);
    expect(got).toEqual([]);
  });
});
