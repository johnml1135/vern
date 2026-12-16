import type { AcceptedCount, LensSpan } from "@vern/engine";
import { BreakdownTally, languageBreakdown } from "@vern/engine";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  fontFor,
  LARGE_DOCUMENT_CHARS,
  LanguageLensController,
  type LensDoc,
  type LensState,
  lensPickItems,
  lensSpansInSlices,
  sameLanguageScript,
  spansInRanges,
  type VernacularLook,
  VernacularPainter,
  vernacularPlan,
  vernacularSpans,
} from "./language-lens.ts";
import { inSlices, SLICE_ITEMS, SLICE_MS, type SliceClock } from "./slices.ts";
import { DEFAULT_MARKS, type VernacularMarks } from "./vernacular-style.ts";

const sp = (language: string, chars: number): LensSpan => ({
  start: 0,
  end: chars,
  chars,
  language,
  source: "markup",
});

describe("LanguageLensController", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function setup(eligible = true) {
    const doc: LensDoc & { version: number } = { key: "a", version: 1 };
    const spans = vi.fn(
      async (_doc?: unknown, _signal?: AbortSignal) =>
        [sp("swh", 80), sp("id", 20)] as readonly LensSpan[] | undefined,
    );
    const published: LensState[] = [];
    const cleared: string[] = [];
    const c = new LanguageLensController<typeof doc>({
      debounceMs: () => 500,
      eligible: () => eligible,
      spans,
      tally: () => new BreakdownTally(),
      publish: (_d, s) => void published.push(s),
      clear: (d) => void cleared.push(d.key),
    });
    return { doc, c, spans, published, cleared };
  }

  it("recomputes once after a burst of edits, not per keystroke", async () => {
    const { doc, c, spans, published } = setup();
    for (let i = 0; i < 5; i++) {
      doc.version++;
      c.schedule(doc);
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(spans).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(500);
    expect(spans).toHaveBeenCalledTimes(1);
    expect(published).toHaveLength(1);
    expect(published[0]?.breakdown).toMatchObject({ primary: "swh", multilingual: true });
    expect(c.state("a")?.version).toBe(doc.version);
  });

  it("drops a result for a version the document has moved past", async () => {
    const t = setup();
    t.spans.mockImplementation(async () => {
      t.doc.version++; // edited while the spans were being read
      return [sp("swh", 1)];
    });
    t.c.schedule(t.doc, 0);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.published).toEqual([]);
    expect(t.c.state("a")).toBeUndefined();
  });

  it("a close cancels the pending run and forgets the state", async () => {
    const { doc, c, spans, published } = setup();
    c.schedule(doc);
    c.forget(doc.key);
    await vi.advanceTimersByTimeAsync(1000);
    expect(spans).not.toHaveBeenCalled();
    expect(published).toEqual([]);
    expect(c.state("a")).toBeUndefined();
  });

  it("a close aborts a run in flight", async () => {
    const { doc, c, spans } = setup();
    let seen: AbortSignal | undefined;
    spans.mockImplementation(async (_d, signal) => {
      seen = signal;
      await new Promise(() => {});
      return undefined;
    });
    c.schedule(doc, 0);
    await vi.advanceTimersByTimeAsync(0);
    c.forget(doc.key);
    expect(seen?.aborted).toBe(true);
  });

  it("resetRunners and dispose cancel what is waiting", async () => {
    const { doc, c, spans } = setup();
    c.schedule(doc);
    c.resetRunners();
    await vi.advanceTimersByTimeAsync(1000);
    c.schedule(doc);
    c.dispose();
    await vi.advanceTimersByTimeAsync(1000);
    expect(spans).not.toHaveBeenCalled();
  });

  it("clears a document that is not eligible and one that cannot be read", async () => {
    const no = setup(false);
    no.c.schedule(no.doc, 0);
    expect(no.cleared).toEqual(["a"]);
    const unread = setup();
    unread.spans.mockResolvedValue(undefined);
    unread.c.schedule(unread.doc, 0);
    await vi.advanceTimersByTimeAsync(0);
    expect(unread.cleared).toEqual(["a"]);
    expect(unread.c.state("a")).toBeUndefined();
  });
});

describe("quick pick", () => {
  it("lists every language in the quick pick, primary first", () => {
    const items = lensPickItems(languageBreakdown([sp("id", 20), sp("swh", 80)]));
    expect(items.map((i) => [i.label, i.description])).toEqual([
      ["swh", "80% (primary)"],
      ["id", "20%"],
    ]);
    expect(items[0]?.detail).toBe("1 span, 80 characters");
  });
});

const full = (counts: AcceptedCount[]) => ({ counts, complete: true });

describe("LanguageLensController accepted share (O30)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function setup() {
    const doc: LensDoc & { version: number } = { key: "a", version: 1 };
    const published: LensState[] = [];
    const c = new LanguageLensController<typeof doc>({
      debounceMs: () => 500,
      eligible: () => true,
      spans: async () => [sp("swh", 100)],
      tally: () => new BreakdownTally(),
      publish: (_d, s) => void published.push(s),
      clear: () => {},
    });
    return { doc, c, published };
  }

  it("shows the declared share until the check has answered", async () => {
    const { doc, c, published } = setup();
    c.schedule(doc);
    await vi.advanceTimersByTimeAsync(600);
    expect(published.at(-1)).toMatchObject({ basis: "declared" });
  });

  it("shows the share of accepted words once the check has answered, and 90% makes a language primary", async () => {
    const { doc, c, published } = setup();
    c.schedule(doc);
    await vi.advanceTimersByTimeAsync(600);
    c.setAccepted(
      doc,
      full([
        { language: "swh", chars: 90, words: 9 },
        { language: "en", chars: 10, words: 1 },
      ]),
    );
    const s = published.at(-1);
    expect(s?.basis).toBe("accepted");
    expect(s?.breakdown).toMatchObject({ primary: "swh", multilingual: false });
    c.setAccepted(
      doc,
      full([
        { language: "swh", chars: 89, words: 9 },
        { language: "en", chars: 11, words: 1 },
      ]),
    );
    expect(published.at(-1)?.breakdown).toMatchObject({ primary: "swh", multilingual: true });
  });

  it("carries the words not known into the state, so the status can say how many (#230)", async () => {
    const { doc, c, published } = setup();
    c.schedule(doc);
    await vi.advanceTimersByTimeAsync(600);
    c.setAccepted(doc, {
      counts: [{ language: "swh", chars: 10, words: 5 }],
      unknown: 5,
      complete: true,
    });
    expect(published.at(-1)).toMatchObject({ basis: "accepted", words: { known: 5, unknown: 5 } });
    c.setAccepted(doc, { counts: [], unknown: 3, complete: true });
    expect(published.at(-1)).toMatchObject({ basis: "assumed", words: { known: 0, unknown: 3 } });
  });

  it("marks the declared primary language as assumed when no word was accepted", async () => {
    const { doc, c, published } = setup();
    c.schedule(doc);
    await vi.advanceTimersByTimeAsync(600);
    c.setAccepted(doc, full([]));
    expect(published.at(-1)).toMatchObject({ basis: "assumed", assumed: "swh" });
  });

  it("recomputes after the spans arrive when the check answered first", async () => {
    const { doc, c, published } = setup();
    c.setAccepted(doc, full([{ language: "en", chars: 5, words: 1 }]));
    expect(published).toEqual([]); // no spans yet: nothing to show or hover
    c.schedule(doc);
    await vi.advanceTimersByTimeAsync(600);
    expect(published.at(-1)).toMatchObject({ basis: "accepted" });
    expect(published.at(-1)?.breakdown.primary).toBe("en");
  });

  it("falls back to the declared share when the accepted share is withdrawn", async () => {
    const { doc, c, published } = setup();
    c.schedule(doc);
    await vi.advanceTimersByTimeAsync(600);
    c.setAccepted(doc, full([{ language: "en", chars: 5, words: 1 }]));
    c.setAccepted(doc, undefined);
    expect(published.at(-1)).toMatchObject({ basis: "declared" });
  });

  it("keeps the last complete share when a partial run reports, and the declared one when there is none", async () => {
    const { doc, c, published } = setup();
    c.schedule(doc);
    await vi.advanceTimersByTimeAsync(600);
    c.setAccepted(doc, { counts: [{ language: "en", chars: 5, words: 1 }], complete: false });
    expect(published.at(-1)).toMatchObject({ basis: "declared" });
    c.setAccepted(doc, full([{ language: "en", chars: 50, words: 5 }]));
    c.setAccepted(doc, { counts: [{ language: "swh", chars: 5, words: 1 }], complete: false });
    expect(published.at(-1)?.basis).toBe("accepted");
    expect(published.at(-1)?.breakdown.primary).toBe("en");
  });

  it("shows nothing assumed for a document with no words", async () => {
    const t = setup();
    const empty = new LanguageLensController<typeof t.doc>({
      debounceMs: () => 500,
      eligible: () => true,
      spans: async () => [],
      tally: () => new BreakdownTally(),
      publish: (_d, s) => void t.published.push(s),
      clear: () => {},
    });
    empty.schedule(t.doc);
    await vi.advanceTimersByTimeAsync(600);
    empty.setAccepted(t.doc, full([]));
    expect(t.published.at(-1)?.assumed).toBeUndefined();
  });
});

describe("vernacular style", () => {
  const ws = [
    { id: "ta", kind: "vern" },
    { id: "ta-Taml", kind: "vern" },
    { id: "en", kind: "analysis" },
  ];
  const at = (
    language: string,
    start: number,
    source: LensSpan["source"] = "markup",
  ): LensSpan => ({
    start,
    end: start + 5,
    chars: 5,
    language,
    source,
  });
  const spans = [
    at("en", 0),
    at("ta", 10),
    at("TA-taml", 20),
    at("fr", 30),
    at("ta", 40, "default"),
  ];

  it("a vernacular span is decorated, an analysis span and another language are not", () => {
    expect(vernacularSpans(spans, ws).map((s) => s.start)).toEqual([10, 20, 40]);
  });

  it("an assumed-primary span counts only because the primary is vernacular", () => {
    expect(vernacularSpans([at("ta", 0, "default")], ws)).toHaveLength(1);
    expect(vernacularSpans([at("en", 0, "default")], ws)).toHaveLength(0);
  });

  it("a language that is both vernacular and analysis is not marked, and no project marks nothing", () => {
    expect(vernacularSpans([at("ta", 0)], [...ws, { id: "ta", kind: "analysis" }])).toEqual([]);
    expect(vernacularSpans(spans, [])).toEqual([]);
  });

  const look = (
    marks: Partial<VernacularMarks> = {},
    fonts: Record<string, string>[] = [],
  ): VernacularLook => ({
    marks: { ...DEFAULT_MARKS, ...marks },
    fonts,
  });
  const held = (plan: ReturnType<typeof vernacularPlan>) =>
    [...plan.values()].map((p) => ({ spec: p.spec, starts: p.spans.map((s) => s.start) }));

  it("the default look draws the vernacular spans in the fern colour and nothing else", () => {
    expect(held(vernacularPlan(spans, look(), ws))).toEqual([
      { spec: { themeColor: "vern.vernacularForeground" }, starts: [10, 20, 40] },
    ]);
  });

  it("colour none with no mark draws nothing, and no spans draw nothing", () => {
    expect(vernacularPlan(spans, look({ color: "none" }), ws).size).toBe(0);
    expect(vernacularPlan(undefined, look(), ws).size).toBe(0);
    expect(held(vernacularPlan(spans, look({ color: "none", bold: true }), ws))[0]?.spec).toEqual({
      fontWeight: "bold",
    });
  });

  it("spans of two languages with two fonts draw under two looks, one without a font", () => {
    const two = [at("ta", 10), at("sw", 20)];
    const both = [...ws, { id: "sw", kind: "vern" }];
    const plan = vernacularPlan(two, look({ font: "" }, [{ ta: "Noto Sans Tamil" }]), both);
    expect(held(plan)).toEqual([
      {
        spec: {
          themeColor: "vern.vernacularForeground",
          textDecoration: "none; font-family: 'Noto Sans Tamil'",
        },
        starts: [10],
      },
      { spec: { themeColor: "vern.vernacularForeground" }, starts: [20] },
    ]);
  });

  it("a large document is decorated in the ranges given only, from the same spans", () => {
    const plan = vernacularPlan(spans, look(), ws, [[15, 35]]);
    expect([...plan.values()].flatMap((p) => p.spans.map((s) => s.start))).toEqual([20]);
    expect(spansInRanges(spans, [])).toEqual([]);
  });

  it("the font: an explicit family wins, off drops it, else the first source with the language's script, plain names only", () => {
    const fonts: Record<string, string>[] = [
      { "ta-Taml": "Front Matter Font" },
      { ta: "Project Font" },
    ];
    expect(fontFor(look({ font: "" }, fonts), "ta")).toBe("Front Matter Font");
    expect(fontFor(look({ font: "" }, [{}, { ta: "Project Font" }]), "TA")).toBe("Project Font");
    expect(fontFor(look({ font: "" }, fonts), "sw")).toBeUndefined();
    expect(fontFor(look({ font: "Charis SIL" }, fonts), "ta")).toBe("Charis SIL");
    expect(fontFor(look({ font: "off" }, fonts), "ta")).toBeUndefined();
    expect(fontFor(look({}, fonts), "ta")).toBeUndefined(); // off is the default
    expect(fontFor(look({ font: "" }, [{ ta: "x'; color: red" }]), "ta")).toBeUndefined();
  });
});

describe("sameLanguageScript", () => {
  it("matches a bare tag to its script tag, both ways, and not another script or language", () => {
    expect(sameLanguageScript("ta", "ta-Taml")).toBe(true);
    expect(sameLanguageScript("ta-Taml", "ta")).toBe(true);
    expect(sameLanguageScript("TA", "ta-taml")).toBe(true);
    expect(sameLanguageScript("ta", "ta-Latn")).toBe(false);
    expect(sameLanguageScript("ta", "ml")).toBe(false);
    expect(sameLanguageScript("not a tag", "NOT A TAG")).toBe(true);
    expect(sameLanguageScript("not a tag", "ta")).toBe(false);
  });

  it("a span tagged ta is vernacular in a project whose vernacular is ta-Taml, and the reverse", () => {
    const span = (language: string): LensSpan => ({
      start: 0,
      end: 5,
      chars: 5,
      language,
      source: "markup",
    });
    const en = { id: "en", kind: "analysis" };
    expect(vernacularSpans([span("ta")], [{ id: "ta-Taml", kind: "vern" }, en])).toHaveLength(1);
    expect(vernacularSpans([span("ta-Taml")], [{ id: "ta", kind: "vern" }, en])).toHaveLength(1);
    expect(vernacularSpans([span("ta-Latn")], [{ id: "ta", kind: "vern" }, en])).toHaveLength(0);
  });
});

describe("VernacularPainter wiring", () => {
  const ws = [
    { id: "ta", kind: "vern" },
    { id: "en", kind: "analysis" },
  ];
  const span = (language: string, start: number): LensSpan => ({
    start,
    end: start + 5,
    chars: 5,
    language,
    source: "markup",
  });
  const state = (version: number): LensState => ({
    version,
    spans: [span("ta", 10), span("en", 30), span("ta", 150_000)],
    breakdown: languageBreakdown([span("ta", 1)]),
    basis: "declared",
  });

  function setup(length = 1000) {
    const doc = { version: 1, length };
    const calls: { key: string; starts: number[] }[] = [];
    let marks: VernacularMarks = DEFAULT_MARKS;
    let released = 0;
    const painter = new VernacularPainter<typeof doc, object>({
      look: () => ({ marks, fonts: [] }),
      writingSystems: () => ws,
      length: (d) => d.length,
      visible: () => [[0, 100]],
      set: (_e, key, _spec, spans) => void calls.push({ key, starts: spans.map((s) => s.start) }),
      release: () => void released++,
    });
    const held = (key: string) => calls.filter((c) => c.key === key).at(-1)?.starts;
    return {
      doc,
      painter,
      calls,
      held,
      setMarks: (m: Partial<VernacularMarks>) => (marks = { ...DEFAULT_MARKS, ...m }),
      released: () => released,
    };
  }
  const editor = {};
  const FERN = JSON.stringify({ themeColor: "vern.vernacularForeground" });
  const FERN_BOLD = JSON.stringify({ themeColor: "vern.vernacularForeground", fontWeight: "bold" });

  it("draws the vernacular spans with no lens setting involved (the lens being off is not an input)", () => {
    const t = setup();
    t.painter.paint(t.doc, editor, state(1));
    expect(t.held(FERN)).toEqual([10, 150_000]);
    expect(t.calls).toHaveLength(1);
  });

  it("a change of marks moves the spans to the new look and clears the old one; none clears all", () => {
    const t = setup();
    t.painter.paint(t.doc, editor, state(1));
    t.setMarks({ bold: true });
    t.painter.paint(t.doc, editor, state(1));
    expect(t.held(FERN)).toEqual([]);
    expect(t.held(FERN_BOLD)).toEqual([10, 150_000]);
    t.setMarks({ color: "none" });
    t.painter.paint(t.doc, editor, state(1));
    expect(t.held(FERN_BOLD)).toEqual([]);
  });

  it("undefined state clears what was drawn; a state older than the document is not drawn", () => {
    const t = setup();
    t.painter.paint(t.doc, editor, state(1));
    t.painter.paint(t.doc, editor, undefined);
    expect(t.held(FERN)).toEqual([]);
    t.calls.length = 0;
    t.doc.version = 2;
    t.painter.paint(t.doc, editor, state(1));
    expect(t.calls).toEqual([]);
  });

  it("dispose releases the types and draws nothing after", () => {
    const t = setup();
    t.painter.dispose();
    t.painter.paint(t.doc, editor, state(1));
    expect(t.released()).toBe(1);
    expect(t.calls).toEqual([]);
  });

  it("a scroll in a small document redraws nothing", () => {
    const t = setup(1000);
    t.painter.scrolled(t.doc, editor, state(1));
    expect(t.calls).toEqual([]);
  });

  it("a scroll in a big document redraws the visible range, and not from a stale state", () => {
    const t = setup(LARGE_DOCUMENT_CHARS + 1);
    t.painter.scrolled(t.doc, editor, state(1));
    expect(t.held(FERN)).toEqual([10]); // 150000 is outside [0,100]
    t.calls.length = 0;
    t.doc.version = 2; // edited, the debounce has not published yet
    t.painter.scrolled(t.doc, editor, state(1));
    expect(t.calls).toEqual([]);
    t.painter.scrolled(t.doc, editor, undefined);
    expect(t.calls).toEqual([]);
  });
});

/** A clock the test moves: a slice that does work moves it, and `yield` counts its turns. */
function fakeClock() {
  const c = { t: 0, turns: 0 };
  const clock: SliceClock = {
    now: () => c.t,
    yield: async () => {
      c.turns++;
    },
  };
  return { c, clock };
}

describe("inSlices: what one slice does is bounded by count (#442)", () => {
  it("hands out slices of at most the size, and never the whole list at once", async () => {
    const seen: number[] = [];
    await inSlices(
      Array.from({ length: 10 }, (_, i) => i),
      (slice) => void seen.push(slice.length),
      () => false,
      undefined,
      3,
    );
    expect(seen).toEqual([3, 3, 3, 1]);
    const big: number[] = [];
    await inSlices(
      Array.from({ length: 140_401 }, (_, i) => i),
      (slice) => void big.push(slice.length),
      () => false,
    );
    expect(Math.max(...big)).toBeLessThanOrEqual(SLICE_ITEMS);
    expect(SLICE_ITEMS).toBeLessThanOrEqual(2_000);
    expect(big.reduce((a, b) => a + b, 0)).toBe(140_401);
  });

  it("a list that fits in one slice does not yield and does not ask stale", async () => {
    const { c, clock } = fakeClock();
    const stale = vi.fn(() => true);
    const ok = await inSlices(
      [1, 2, 3],
      () => {
        c.t += 1000;
      },
      stale,
      clock,
      10,
    );
    expect(ok).toBe(true);
    expect(c.turns).toBe(0);
    expect(stale).not.toHaveBeenCalled();
  });

  it("yields only once the slice time has passed, and stops when stale after a turn", async () => {
    const { c, clock } = fakeClock();
    let calls = 0;
    const ok = await inSlices(
      Array.from({ length: 9 }, (_, i) => i),
      () => {
        calls++;
        c.t += SLICE_MS; // each slice takes a whole slice time
      },
      () => calls >= 2,
      clock,
      3,
    );
    expect(ok).toBe(false);
    expect(calls).toBe(2);
    expect(c.turns).toBe(2);
  });
});

describe("lensSpansInSlices gives the spans one pass gives", () => {
  const sources = { default: "swh" } as never;
  const spans = Array.from({ length: 5_001 }, (_, i) => ({
    text: `word${i}`,
    raw: [i * 10, i * 10 + 5] as [number, number],
    map: {
      checkpoints: [],
      toRaw: (x: number) => x,
      rangeToRaw: (r: readonly [number, number]) => [...r] as [number, number],
    },
    ...(i % 3 === 0 ? { languages: ["id"] } : {}),
  }));
  it("is equal to lensSpans over the whole list", async () => {
    const { lensSpans } = await import("@vern/engine");
    const whole = lensSpans({ spans } as never, sources);
    const cut = await lensSpansInSlices({ spans } as never, sources, () => false, undefined, 700);
    expect(cut).toEqual(whole);
    expect(cut).toHaveLength(5_001);
  });
  it("gives nothing when the pass is stale after a turn of the loop", async () => {
    const { c, clock } = fakeClock();
    let n = 0;
    const stale = () => {
      n++;
      return true;
    };
    // Each now() moves time on, so every slice boundary yields.
    const ticking: SliceClock = { now: () => (c.t += SLICE_MS), yield: clock.yield };
    expect(
      await lensSpansInSlices({ spans } as never, sources, stale, ticking, 700),
    ).toBeUndefined();
    expect(n).toBe(1);
  });
});

describe("LanguageLensController: a long pass over many spans (#442)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const many = (n: number) => Array.from({ length: n }, () => sp("swh", 10));

  /** A controller whose tally takes 20 ms of fake time per slice, so each slice boundary is a turn of the loop. */
  function slow(n: number, during: (slice: number) => void = () => {}) {
    const doc: LensDoc & { version: number; isClosed?: boolean } = { key: "a", version: 1 };
    const adds: number[] = [];
    const published: { doc: unknown; state: LensState }[] = [];
    const spans = vi.fn(async () => many(n));
    const c = new LanguageLensController<typeof doc>({
      debounceMs: () => 0,
      eligible: () => true,
      spans,
      tally: () => {
        const t = new BreakdownTally();
        const add = t.add.bind(t);
        t.add = (slice) => {
          adds.push(slice.length);
          during(adds.length);
          vi.advanceTimersByTime(20);
          return add(slice);
        };
        return t;
      },
      publish: (d, state) => void published.push({ doc: d, state }),
      clear: () => {},
    });
    return { doc, c, adds, published, spans };
  }
  const big = 3 * SLICE_ITEMS + 1; // four slices

  it("publishes the same state as one pass, from slices no larger than the bound", async () => {
    const { doc, c, adds, published } = slow(big);
    c.schedule(doc, 0);
    await vi.advanceTimersByTimeAsync(1000);
    expect(adds).toEqual([SLICE_ITEMS, SLICE_ITEMS, SLICE_ITEMS, 1]);
    expect(published).toHaveLength(1);
    expect(published[0]?.state.breakdown).toEqual(languageBreakdown(many(big)));
  });

  it("an edit during the pass: nothing is published for the old text and no slice runs after it", async () => {
    const t: { doc?: { version: number } } = {};
    const s = slow(big, (n) => {
      if (n === 1) t.doc && t.doc.version++;
    });
    t.doc = s.doc;
    s.c.schedule(s.doc, 0);
    await vi.advanceTimersByTimeAsync(1000);
    expect(s.adds).toHaveLength(1);
    expect(s.published).toEqual([]);
    expect(s.c.state("a")).toBeUndefined();
  });

  it("a close during the pass: nothing is published", async () => {
    const t: { c?: { forget(k: string): void } } = {};
    const s = slow(big, (n) => {
      if (n === 1) {
        s0.isClosed = true;
        t.c?.forget("a");
      }
    });
    const s0: { isClosed?: boolean } = s.doc;
    t.c = s.c;
    s.c.schedule(s.doc, 0);
    await vi.advanceTimersByTimeAsync(1000);
    expect(s.adds).toHaveLength(1);
    expect(s.published).toEqual([]);
  });

  it("a document closed without a forget stops its pass too", async () => {
    const t: { doc?: { isClosed?: boolean } } = {};
    const s = slow(big, (n) => {
      if (n === 1 && t.doc) t.doc.isClosed = true;
    });
    t.doc = s.doc;
    s.c.schedule(s.doc, 0);
    await vi.advanceTimersByTimeAsync(1000);
    expect(s.adds).toHaveLength(1);
    expect(s.published).toEqual([]);
  });

  it("close and reopen: only the pass for the reopened document publishes", async () => {
    const reopened = { key: "a", version: 1, isClosed: false };
    const t: { c?: LanguageLensController<typeof reopened> } = {};
    const s = slow(big, (n) => {
      if (n === 1) {
        t.c?.forget("a");
        t.c?.schedule(reopened, 0);
      }
    });
    t.c = s.c as never;
    s.c.schedule(s.doc, 0);
    await vi.advanceTimersByTimeAsync(2000);
    expect(s.published).toHaveLength(1);
    expect(s.published[0]?.doc).toBe(reopened);
    // The first pass stopped after its first slice; the second ran all four.
    expect(s.adds).toEqual([SLICE_ITEMS, SLICE_ITEMS, SLICE_ITEMS, SLICE_ITEMS, 1]);
  });

  it("a project change (a new run) replaces a pass in flight", async () => {
    const t: {
      c?: LanguageLensController<{ key: string; version: number }>;
      doc?: LensDoc & { version: number };
    } = {};
    let again = true;
    const s = slow(big, (n) => {
      if (n === 1 && again) {
        again = false;
        t.c?.schedule(t.doc as never, 0);
      }
    });
    t.c = s.c as never;
    t.doc = s.doc;
    s.c.schedule(s.doc, 0);
    await vi.advanceTimersByTimeAsync(2000);
    expect(s.published).toHaveLength(1);
    expect(s.adds.filter((n) => n === 1)).toHaveLength(1);
  });

  it("a document that fits in one slice never waits for the event loop", async () => {
    const { doc, c, published } = slow(5);
    c.schedule(doc, 0);
    // No timer is needed beyond the run's own start: the publish happens without a turn of the loop.
    await vi.advanceTimersByTimeAsync(0);
    expect(published).toHaveLength(1);
  });
});

describe("VernacularPainter in slices (#442)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const ws = [
    { id: "ta", kind: "vern" },
    { id: "en", kind: "analysis" },
  ];
  const n = 3 * SLICE_ITEMS + 1;
  const spans = Array.from(
    { length: n },
    (_, i): LensSpan => ({
      start: i * 10,
      end: i * 10 + 5,
      chars: 5,
      language: "ta",
      source: "markup",
    }),
  );
  const state = (version: number): LensState => ({
    version,
    spans,
    breakdown: languageBreakdown(spans),
    basis: "declared",
  });

  function setup() {
    const doc = { version: 1, isClosed: false };
    const sets: number[] = [];
    let seen = 0;
    let during: (slice: number) => void = () => {};
    const painter = new VernacularPainter<typeof doc, object>({
      look: () => ({ marks: DEFAULT_MARKS, fonts: [] }),
      writingSystems: () => {
        // One call per paint, plus one per slice of spans: counted so a slice is seen to be bounded.
        return ws;
      },
      length: () => 1000,
      visible: () => [[0, 1e9]],
      closed: (d) => d.isClosed,
      set: (_e, _k, _s, s) => void sets.push(s.length),
      release: () => {},
    });
    // The pass costs 20 ms of fake time per slice: wrap the spans so reading one slice advances the clock.
    const timed = new Proxy(spans, {
      get(target, prop, recv) {
        if (prop === "slice")
          return (a: number, b: number) => {
            seen++;
            during(seen);
            vi.advanceTimersByTime(20);
            return target.slice(a, b);
          };
        return Reflect.get(target, prop, recv);
      },
    });
    return {
      doc,
      painter,
      sets,
      seen: () => seen,
      onSlice: (f: (s: number) => void) => {
        during = f;
      },
      state: (version: number): LensState => ({ ...state(version), spans: timed }),
    };
  }
  const editor = {};

  it("plans a large list a slice at a time and draws once, when all are planned", async () => {
    const t = setup();
    const done = t.painter.paint(t.doc, editor, t.state(1));
    expect(t.seen()).toBe(1); // one slice before the loop first turns
    expect(t.sets).toEqual([]);
    await vi.advanceTimersByTimeAsync(1000);
    await done;
    expect(t.seen()).toBe(4);
    expect(t.sets).toEqual([n]);
  });

  it("an edit, a close, a newer paint of the editor or a dispose stop the older pass before it draws", async () => {
    for (const stop of [
      (t: ReturnType<typeof setup>) => t.doc.version++,
      (t: ReturnType<typeof setup>) => {
        t.doc.isClosed = true;
      },
      (t: ReturnType<typeof setup>) =>
        void t.painter.paint(t.doc, editor, { ...t.state(1), spans: [] }),
      (t: ReturnType<typeof setup>) => t.painter.dispose(),
    ]) {
      const t = setup();
      t.onSlice((s) => s === 1 && stop(t));
      const done = t.painter.paint(t.doc, editor, t.state(1));
      await vi.advanceTimersByTimeAsync(1000);
      await done;
      expect(t.seen()).toBe(1);
      expect(t.sets.filter((c) => c > 0)).toEqual([]);
    }
  });
});
