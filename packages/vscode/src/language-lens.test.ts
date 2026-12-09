import type { LensSpan } from "@vern/engine";
import { languageBreakdown } from "@vern/engine";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  LanguageLensController,
  type LensDoc,
  type LensState,
  lensPickItems,
  lensStatus,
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

describe("status bar text", () => {
  it("shows the primary language, or multilingual when none reaches 90%", () => {
    expect(lensStatus(languageBreakdown([sp("swh", 95), sp("id", 5)]))?.text).toBe("$(globe) swh");
    expect(lensStatus(languageBreakdown([sp("swh", 90), sp("id", 10)]))?.text).toBe("$(globe) swh");
    const m = lensStatus(languageBreakdown([sp("swh", 80), sp("id", 20)]));
    expect(m?.text).toBe("$(globe) multilingual");
    expect(m?.tooltip).toContain("swh 80%, id 20%");
    expect(lensStatus(languageBreakdown([]))).toBeUndefined();
  });

  it("lists every language in the quick pick, primary first", () => {
    const items = lensPickItems(languageBreakdown([sp("id", 20), sp("swh", 80)]));
    expect(items.map((i) => [i.label, i.description])).toEqual([
      ["swh", "80% (primary)"],
      ["id", "20%"],
    ]);
    expect(items[0]?.detail).toBe("1 span, 80 characters");
  });
});
