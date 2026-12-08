import type { AnalyzeOptions, Result, WordAnalysis } from "@vern/engine";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AnalysisController, type Analyzer } from "./analysis-controller.ts";

const result = (word: string, detail: "full" | "light"): WordAnalysis => ({
  word,
  detail,
  status: "ok",
  analyses:
    detail === "full" ? [{ id: "a", index: 0, surface: word, morphs: [], guessed: false }] : [],
  capped: false,
  guessed: false,
  workSteps: 0,
  elapsedMs: 0,
});

/** An engine whose replies the test releases one by one. */
class FakeAnalyzer implements Analyzer {
  calls: { word: string; detail: string }[] = [];
  private waiting: (() => void)[] = [];
  manual = false;
  failOn: string | undefined;

  async analyze(word: string, opts?: AnalyzeOptions): Promise<Result<WordAnalysis>> {
    const detail = opts?.detail ?? "full";
    this.calls.push({ word, detail });
    if (this.manual) await new Promise<void>((r) => this.waiting.push(r));
    if (word === this.failOn) return { ok: false, error: { code: "boom", message: "engine died" } };
    return { ok: true, value: result(word, detail) };
  }

  release(n = 1): void {
    for (const r of this.waiting.splice(0, n)) r();
  }
}

function setup(over: { key?: () => string | undefined; fullLimit?: number } = {}) {
  const engine = new FakeAnalyzer();
  const changes: number[] = [];
  let key: string | undefined = "g1";
  const c = new AnalysisController({
    analyzer: async () => engine,
    grammarKey: over.key ?? (() => key),
    onChange: () => changes.push(changes.length),
    ...(over.fullLimit ? { fullLimit: over.fullLimit } : {}),
  });
  return { engine, c, changes, setKey: (k: string | undefined) => (key = k) };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("cursor following", () => {
  it("waits 150 ms and analyzes only the last word", async () => {
    const { c, engine } = setup();
    c.cursor("a");
    await vi.advanceTimersByTimeAsync(100);
    c.cursor("b");
    await vi.advanceTimersByTimeAsync(149);
    expect(engine.calls).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(engine.calls).toEqual([{ word: "b", detail: "full" }]);
    expect(c.state.analysis?.word).toBe("b");
    expect(c.state.busy).toBe(false);
  });

  it("sends one request when a hover and the cursor ask for the same word at once", async () => {
    const { c, engine } = setup();
    engine.manual = true;
    const hover = c.analyze("a");
    const click = c.showNow("a");
    await vi.advanceTimersByTimeAsync(0);
    engine.release(5);
    await Promise.all([hover, click]);
    expect(engine.calls.map((x) => x.word)).toEqual(["a"]);
  });

  it("serves a repeat from the cache with no engine call and no delay", async () => {
    const { c, engine } = setup();
    c.cursor("a");
    await vi.advanceTimersByTimeAsync(150);
    c.cursor("b");
    await vi.advanceTimersByTimeAsync(150);
    c.cursor("a");
    expect(c.state.analysis?.word).toBe("a");
    expect(engine.calls.map((x) => x.word)).toEqual(["a", "b"]);
  });

  it("drops a slow result when the cursor has moved on", async () => {
    const { c, engine } = setup();
    engine.manual = true;
    c.cursor("slow");
    await vi.advanceTimersByTimeAsync(150);
    expect(c.state.busy).toBe(true);
    c.cursor("fast");
    await vi.advanceTimersByTimeAsync(150);
    engine.release(2);
    await vi.advanceTimersByTimeAsync(0);
    expect(c.state.analysis?.word).toBe("fast");
    expect(c.state.busy).toBe(false);
  });

  it("keys the cache by grammar, so a reload re-analyzes", async () => {
    const { c, engine, setKey } = setup();
    c.cursor("a");
    await vi.advanceTimersByTimeAsync(150);
    setKey("g2");
    c.cursor("b");
    await vi.advanceTimersByTimeAsync(150);
    c.cursor("a");
    await vi.advanceTimersByTimeAsync(150);
    expect(engine.calls.map((x) => x.word)).toEqual(["a", "b", "a"]);
  });

  it("shows the engine's error as a message", async () => {
    const { c, engine } = setup();
    engine.failOn = "bad";
    c.cursor("bad");
    await vi.advanceTimersByTimeAsync(150);
    expect(c.state.message).toBe("engine died");
    expect(c.state.busy).toBe(false);
  });

  it("invalidate clears the shown word and the cache", async () => {
    const { c, engine } = setup();
    c.cursor("a");
    await vi.advanceTimersByTimeAsync(150);
    c.invalidate();
    expect(c.state.analysis).toBeUndefined();
    c.cursor("a");
    await vi.advanceTimersByTimeAsync(150);
    expect(engine.calls).toHaveLength(2);
  });
});

describe("selection", () => {
  it("analyzes unique words serially in full detail with progress", async () => {
    const { c, engine, changes } = setup();
    engine.manual = true;
    const done = c.selection(["a", "b", "a", "c"]);
    await vi.advanceTimersByTimeAsync(0);
    expect(c.state.selection).toMatchObject({ mode: "full", done: 0, total: 3 });
    expect(engine.calls).toHaveLength(1);
    engine.release();
    await vi.advanceTimersByTimeAsync(0);
    expect(c.state.selection?.done).toBe(1);
    expect(engine.calls).toHaveLength(2);
    engine.release();
    await vi.advanceTimersByTimeAsync(0);
    engine.release();
    await done;
    expect(c.state.selection?.items.map((i) => i.word)).toEqual(["a", "b", "c"]);
    expect(c.state.busy).toBe(false);
    expect(engine.calls.every((x) => x.detail === "full")).toBe(true);
    expect(changes.length).toBeGreaterThan(3);
  });

  it("falls back to light detail beyond 50 unique words", async () => {
    const { c, engine } = setup();
    const words = Array.from({ length: 51 }, (_, i) => `w${i}`);
    await c.selection([...words, "w0"]);
    expect(c.state.selection).toMatchObject({ mode: "light", done: 51, total: 51 });
    expect(engine.calls.every((x) => x.detail === "light")).toBe(true);
    expect(c.state.selection?.items[0]?.analysis.detail).toBe("light");
  });

  it("takes exactly 50 words in full", async () => {
    const { c } = setup();
    await c.selection(Array.from({ length: 50 }, (_, i) => `w${i}`));
    expect(c.state.selection?.mode).toBe("full");
  });

  it("stops when a newer selection arrives", async () => {
    const { c, engine } = setup();
    engine.manual = true;
    const first = c.selection(["a", "b", "c"]);
    await vi.advanceTimersByTimeAsync(0);
    const second = c.selection(["x"]);
    await vi.advanceTimersByTimeAsync(0);
    engine.release(5);
    await vi.advanceTimersByTimeAsync(0);
    engine.release(5);
    await Promise.all([first, second]);
    expect(c.state.selection?.items.map((i) => i.word)).toEqual(["x"]);
    expect(engine.calls.map((x) => x.word)).not.toContain("c");
  });

  it("ends the progress of a selection run that a cursor move supersedes", async () => {
    const { c, engine } = setup();
    engine.manual = true;
    const run = c.selection(["a", "b", "c"]);
    await vi.advanceTimersByTimeAsync(0);
    engine.release(1);
    await vi.advanceTimersByTimeAsync(0);
    c.cursor("z");
    await vi.advanceTimersByTimeAsync(150);
    engine.release(5);
    await run;
    const sel = c.state.selection;
    expect(sel && sel.done >= sel.total).toBe(true);
  });

  it("reuses full results for light requests", async () => {
    const { c, engine } = setup();
    c.cursor("w0");
    await vi.advanceTimersByTimeAsync(150);
    await c.selection(Array.from({ length: 51 }, (_, i) => `w${i}`));
    expect(engine.calls.filter((x) => x.word === "w0")).toHaveLength(1);
  });

  it("stops on an engine error", async () => {
    const { c, engine } = setup();
    engine.failOn = "b";
    await c.selection(["a", "b", "c"]);
    expect(c.state.message).toBe("engine died");
    expect(c.state.selection?.items.map((i) => i.word)).toEqual(["a"]);
  });
});

describe("whole document", () => {
  it("uses a plain parse even for a few words, deduped by wordform", async () => {
    const { c, engine } = setup();
    await c.selection(["a", "b", "a"], { scope: "document" });
    expect(engine.calls).toEqual([
      { word: "a", detail: "light" },
      { word: "b", detail: "light" },
    ]);
    expect(c.state.selection).toMatchObject({
      mode: "light",
      scope: "document",
      done: 2,
      total: 2,
    });
    expect(c.state.busy).toBe(false);
  });

  it("says when it stopped at the cap", async () => {
    const c = new AnalysisController({
      analyzer: async () => new FakeAnalyzer(),
      grammarKey: () => "g1",
      onChange: () => {},
      selectionCap: 3,
    });
    await c.selection(["a", "b", "c", "d", "e"], { scope: "document" });
    expect(c.state.selection?.total).toBe(3);
    expect(c.state.message).toBe("Showing the first 3 of 5 words.");
  });

  it("keeps running when the cursor moves, and the cursor word still shows in full", async () => {
    const { c, engine } = setup();
    engine.manual = true;
    const run = c.selection(["a", "b", "c"], { scope: "document" });
    await vi.advanceTimersByTimeAsync(0);
    c.cursor("z");
    await vi.advanceTimersByTimeAsync(150);
    engine.release(10);
    await vi.advanceTimersByTimeAsync(0);
    engine.release(10);
    await vi.advanceTimersByTimeAsync(0);
    engine.release(10);
    await vi.advanceTimersByTimeAsync(0);
    engine.release(10);
    await run;
    expect(c.state.selection).toMatchObject({ done: 3, total: 3 });
    expect(c.state.analysis?.word).toBe("z");
    expect(c.state.busy).toBe(false);
  });

  it("is cancelled by a newer selection", async () => {
    const { c, engine } = setup();
    engine.manual = true;
    const first = c.selection(["a", "b", "c"], { scope: "document" });
    await vi.advanceTimersByTimeAsync(0);
    const second = c.selection(["x"]);
    await vi.advanceTimersByTimeAsync(0);
    engine.release(10);
    await vi.advanceTimersByTimeAsync(0);
    engine.release(10);
    await Promise.all([first, second]);
    expect(c.state.selection?.items.map((i) => i.word)).toEqual(["x"]);
    expect(engine.calls.map((x) => x.word)).not.toContain("b");
  });

  it("falls back to a plain parse beyond 50 words and keeps the cap note after a cursor move", async () => {
    const c = new AnalysisController({
      analyzer: async () => new FakeAnalyzer(),
      grammarKey: () => "g1",
      onChange: () => {},
      selectionCap: 51,
    });
    const words = Array.from({ length: 60 }, (_, i) => `w${i}`);
    await c.selection(words, { scope: "document" });
    expect(c.state.selection).toMatchObject({ mode: "light", total: 51 });
    await c.showNow("w0");
    expect(c.state.message).toBe("Showing the first 51 of 60 words.");
  });

  it("is ended by a newer multi-word selection, unlike a cursor move", async () => {
    const { c, engine } = setup();
    engine.manual = true;
    const doc = c.selection(["a", "b", "c"], { scope: "document" });
    await vi.advanceTimersByTimeAsync(0);
    const sel = c.selection(["x", "y"]);
    engine.release(10);
    await vi.advanceTimersByTimeAsync(0);
    engine.release(10);
    await vi.advanceTimersByTimeAsync(0);
    engine.release(10);
    await Promise.all([doc, sel]);
    expect(c.state.selection?.scope).toBe("selection");
    expect(engine.calls.map((x) => x.word)).not.toContain("c");
  });

  it("is cancelled by invalidate", async () => {
    const { c, engine } = setup();
    engine.manual = true;
    const run = c.selection(["a", "b"], { scope: "document" });
    await vi.advanceTimersByTimeAsync(0);
    c.invalidate();
    engine.release(10);
    await run;
    expect(engine.calls).toHaveLength(1);
    expect(c.state.selection).toBeUndefined();
  });
});

describe("invalidate", () => {
  it("makes the next request ask the engine again (a changed guess setting)", async () => {
    const { c, engine } = setup();
    await c.analyze("a");
    await c.analyze("a");
    expect(engine.calls).toHaveLength(1);
    c.invalidate();
    await c.analyze("a");
    expect(engine.calls).toHaveLength(2);
  });
});

describe("lookup", () => {
  it("keeps the engine error for the hover", async () => {
    const { c, engine } = setup();
    engine.failOn = "b";
    const r = await c.lookup("b");
    expect(r).toMatchObject({ ok: false, error: { message: "engine died" } });
  });
});

describe("showNow and analyze", () => {
  it("shows a word at once, without the debounce", async () => {
    const { c } = setup();
    const a = await c.showNow("a");
    expect(a?.word).toBe("a");
    expect(c.state.analysis?.word).toBe("a");
  });

  it("analyze answers hover from the cache", async () => {
    const { c, engine } = setup();
    await c.analyze("a");
    await c.analyze("a");
    await c.analyze("a", "light");
    expect(engine.calls).toHaveLength(1);
  });

  it("has no cache when no grammar is loaded", async () => {
    const { c, engine } = setup({ key: () => undefined });
    await c.analyze("a");
    await c.analyze("a");
    expect(engine.calls).toHaveLength(2);
  });
});
