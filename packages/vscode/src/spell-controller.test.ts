import type { CheckVerdict, PanGlossEngine, RoutedWord, SuggestOutcome } from "@vern/engine";
import { SpellEngine } from "@vern/engine";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SpellFinding } from "./spell-checker.ts";
import { SpellController, type SpellDoc, type SpellSettings } from "./spell-controller.ts";

interface Doc extends SpellDoc {
  version: number;
}

const word = (text: string, start: number, lang?: string): RoutedWord => ({
  text,
  start,
  end: start + text.length,
  project: "/p",
  ...(lang ? { lang } : {}),
});

function setup(
  opts: {
    caps?: string[];
    settings?: Partial<SpellSettings>;
    words?: RoutedWord[];
    /** Holds `words` until released, so a test can act mid-run. */
    gate?: Promise<void>;
  } = {},
) {
  const caps = opts.caps ?? ["check", "suggest"];
  const calls = { words: 0, check: 0, suggest: 0 };
  const signals: AbortSignal[] = [];
  const published: [string, SpellFinding[]][] = [];
  const cleared: string[] = [];
  const logs: string[] = [];
  const state = { enabled: true, eligible: true };
  const engine = {
    state: { kind: "idle" },
    check: async (
      words: string[],
    ): Promise<
      { ok: true; value: CheckVerdict[] } | { ok: false; error: { code: string; message: string } }
    > => {
      calls.check++;
      if (!caps.includes("check"))
        return { ok: false, error: { code: "unsupported_op", message: "no" } };
      return {
        ok: true,
        value: words.map((w) => ({
          status: w === "ok" ? "accepted" : "misspelled",
        })) as CheckVerdict[],
      };
    },
    suggest: async () => {
      calls.suggest++;
      if (!caps.includes("suggest"))
        return { ok: false, error: { code: "unsupported_op", message: "no" } };
      const v: SuggestOutcome = {
        status: "suggestions",
        complete: true,
        suggestions: [{ word: "fix", kind: "edit", edits: 1 }],
      };
      return { ok: true, value: v };
    },
  } as unknown as PanGlossEngine;
  const spell = new SpellEngine(engine);
  const c = new SpellController<Doc>({
    settings: () => ({
      enabled: state.enabled,
      incomplete: "off",
      debounceMs: 500,
      maxWords: 100,
      ...opts.settings,
    }),
    eligible: () => state.eligible,
    words: async (_d, signal) => {
      calls.words++;
      signals.push(signal);
      await opts.gate;
      return opts.words ?? [word("bad", 0), word("ok", 4)];
    },
    spellOf: async () => spell,
    publish: (d, f) => published.push([d.key, [...f]]),
    clear: (d) => cleared.push(d.key),
    log: (l) => logs.push(l),
  });
  return { c, calls, signals, published, cleared, logs, state };
}

const doc: Doc = { key: "file:///a.txt", version: 1 };

describe("SpellController lifecycle", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("checks once after the debounce, however many edits came", async () => {
    const t = setup();
    for (let i = 0; i < 5; i++) {
      t.c.schedule(doc);
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(t.calls.words).toBe(0);
    await vi.advanceTimersByTimeAsync(500);
    expect(t.calls.words).toBe(1);
    expect(t.published).toHaveLength(1);
    expect(t.published[0]?.[1].map((f) => f.word)).toEqual(["bad"]);
    expect(t.calls.suggest).toBe(0);
  });

  it("aborts the run in flight when the document changes", async () => {
    const t = setup();
    t.c.schedule(doc);
    await vi.advanceTimersByTimeAsync(500);
    t.c.schedule({ ...doc, key: doc.key, version: 2 });
    expect(t.signals[0]?.aborted).toBe(true);
  });

  it("does nothing and clears when disabled, and again when enabled", async () => {
    const t = setup();
    t.state.enabled = false;
    t.c.schedule(doc);
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.calls.words).toBe(0);
    expect(t.cleared).toEqual([doc.key]);
    t.state.enabled = true;
    t.c.schedule(doc);
    await vi.advanceTimersByTimeAsync(600);
    expect(t.published).toHaveLength(1);
  });

  it("never publishes for a document closed during the run", async () => {
    let release: () => void = () => {};
    const t = setup({ gate: new Promise<void>((r) => (release = r)) });
    t.c.schedule(doc);
    await vi.advanceTimersByTimeAsync(500);
    t.c.close(doc);
    release();
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.published).toEqual([]);
    expect(t.c.findings(doc.key)).toEqual([]);
  });

  it("a project change refreshes each document once, through the same runner", async () => {
    const t = setup();
    t.c.refresh([doc]);
    t.c.refresh([doc]);
    await vi.advanceTimersByTimeAsync(10);
    expect(t.calls.words).toBe(1);
    // An edit right after replaces the refresh instead of racing it.
    t.c.refresh([doc]);
    t.c.schedule(doc);
    await vi.advanceTimersByTimeAsync(600);
    expect(t.calls.words).toBe(2);
  });

  it("is quiet on a PanGloss without check: one output line, no findings", async () => {
    const t = setup({ caps: ["parse"] });
    for (let i = 0; i < 3; i++) {
      t.c.schedule(doc, 0);
      await vi.advanceTimersByTimeAsync(10);
    }
    expect(t.published.every(([, f]) => f.length === 0)).toBe(true);
    expect(t.logs.filter((l) => l.includes("lacks the check op"))).toHaveLength(1);
  });

  it("skips a document over the word cap with one note", async () => {
    const many = Array.from({ length: 5 }, (_, i) => word(`w${i}`, i * 3));
    const t = setup({ words: many, settings: { maxWords: 3 } });
    for (let i = 0; i < 2; i++) {
      t.c.schedule(doc, 0);
      await vi.advanceTimersByTimeAsync(10);
    }
    expect(t.published).toEqual([]);
    expect(t.cleared).toEqual([doc.key, doc.key]);
    expect(t.logs.filter((l) => l.includes("not checked"))).toHaveLength(1);
  });

  it("asks suggest only for a quick fix, and only for the word at that place", async () => {
    const t = setup();
    t.c.schedule(doc, 0);
    await vi.advanceTimersByTimeAsync(10);
    expect(t.calls.suggest).toBe(0);
    expect(await t.c.fixesFor(doc, 0, "bad")).toEqual([
      { title: 'Change to "fix"', replacement: "fix" },
    ]);
    expect(t.calls.suggest).toBe(1);
    // A diagnostic left from before an edit points at other text: no suggestion, no request.
    expect(await t.c.fixesFor(doc, 0, "other")).toBeUndefined();
    expect(t.calls.suggest).toBe(1);
  });

  it("offers no quick fix when PanGloss lacks suggest", async () => {
    const t = setup({ caps: ["check"] });
    t.c.schedule(doc, 0);
    await vi.advanceTimersByTimeAsync(10);
    expect(await t.c.fixesFor(doc, 0, "bad")).toEqual([]);
  });

  it("does not allocate a runner for a document that is not eligible", async () => {
    const t = setup();
    t.state.eligible = false;
    t.c.schedule(doc);
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.calls.words).toBe(0);
    expect(t.cleared).toEqual([doc.key]);
  });
});
