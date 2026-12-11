import type { AcceptedCount, LensSpan } from "@vern/engine";
import { languageBreakdown } from "@vern/engine";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  LARGE_DOCUMENT_CHARS,
  LanguageLensController,
  type LensDoc,
  type LensState,
  lensPickItems,
  sameLanguageScript,
  spansInRanges,
  VernacularPainter,
  vernacularPlan,
  vernacularSpans,
  vernacularStyleOf,
} from "./language-lens.ts";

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
      breakdown: languageBreakdown,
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
      breakdown: languageBreakdown,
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
      breakdown: languageBreakdown,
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

  it("the style picks the one decoration type that holds the spans", () => {
    expect(vernacularPlan(spans, "color", ws).color).toHaveLength(3);
    const bold = vernacularPlan(spans, "bold", ws);
    expect(bold.bold).toHaveLength(3);
    expect(bold.color).toEqual([]);
    expect(vernacularPlan(spans, "colorBold", ws).colorBold).toHaveLength(3);
  });

  it("style off removes every decoration, and a change from one style to another moves the spans", () => {
    const off = vernacularPlan(spans, "off", ws);
    expect([off.color, off.bold, off.colorBold]).toEqual([[], [], []]);
    const live = vernacularPlan(spans, "bold", ws);
    expect([live.color.length, live.bold.length]).toEqual([0, 3]);
    expect(vernacularPlan(undefined, "color", ws).color).toEqual([]);
  });

  it("a large document is decorated in the ranges given only, from the same spans", () => {
    const plan = vernacularPlan(spans, "color", ws, [[15, 35]]);
    expect(plan.color.map((s) => s.start)).toEqual([20]);
    expect(spansInRanges(spans, [])).toEqual([]);
  });

  it("an unknown setting value is the default", () => {
    expect(vernacularStyleOf(undefined)).toBe("color");
    expect(vernacularStyleOf("rainbow")).toBe("color");
    expect(vernacularStyleOf("colorBold")).toBe("colorBold");
    expect(vernacularStyleOf("off")).toBe("off");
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
    const calls: { type: string; starts: number[] }[] = [];
    let style: "color" | "bold" | "colorBold" | "off" = "color";
    let released = 0;
    const painter = new VernacularPainter<typeof doc, object>({
      style: () => style,
      writingSystems: () => ws,
      length: (d) => d.length,
      visible: () => [[0, 100]],
      set: (_e, type, spans) => void calls.push({ type, starts: spans.map((s) => s.start) }),
      release: () => void released++,
    });
    const held = (type: string) => calls.filter((c) => c.type === type).at(-1)?.starts;
    return {
      doc,
      painter,
      calls,
      held,
      setStyle: (s: typeof style) => (style = s),
      released: () => released,
    };
  }
  const editor = {};

  it("draws the vernacular spans with no lens setting involved (the lens being off is not an input)", () => {
    const t = setup();
    t.painter.paint(t.doc, editor, state(1));
    expect(t.held("color")).toEqual([10, 150_000]);
    expect(t.held("bold")).toEqual([]);
  });

  it("a style change moves the spans to the new type and off clears all", () => {
    const t = setup();
    t.painter.paint(t.doc, editor, state(1));
    t.setStyle("colorBold");
    t.painter.paint(t.doc, editor, state(1));
    expect(t.held("color")).toEqual([]);
    expect(t.held("colorBold")).toEqual([10, 150_000]);
    t.setStyle("off");
    t.painter.paint(t.doc, editor, state(1));
    expect(t.held("colorBold")).toEqual([]);
  });

  it("undefined state clears; a state older than the document is not drawn", () => {
    const t = setup();
    t.painter.paint(t.doc, editor, undefined);
    expect(t.held("color")).toEqual([]);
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
    expect(t.held("color")).toEqual([10]); // 150000 is outside [0,100]
    t.calls.length = 0;
    t.doc.version = 2; // edited, the debounce has not published yet
    t.painter.scrolled(t.doc, editor, state(1));
    expect(t.calls).toEqual([]);
    t.painter.scrolled(t.doc, editor, undefined);
    expect(t.calls).toEqual([]);
  });
});
