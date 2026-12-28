import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AnalyzeOptions, Result, WordAnalysis } from "@vern/engine";
import { CachingEngine, EnginePool, emptyDocument, FakeEngine, posSignature } from "@vern/engine";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { saveStems } from "./added-stems.ts";
import { AnalysisController, type Analyzer, caretOrigin } from "./analysis-controller.ts";
import { sendRoots } from "./roots-send.ts";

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
  peek?: Analyzer["peek"];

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

const pick = (
  c: AnalysisController,
  words: readonly string[],
  opts?: Parameters<AnalysisController["selection"]>[1],
) =>
  c.selection(
    words.map((word) => ({ word })),
    opts,
  );

function setup(over: { fullLimit?: number } = {}) {
  const engine = new FakeAnalyzer();
  const changes: number[] = [];
  const c = new AnalysisController({
    analyzer: async () => engine,
    onChange: () => changes.push(changes.length),
    ...(over.fullLimit ? { fullLimit: over.fullLimit } : {}),
  });
  return { engine, c, changes };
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

  it("a caret move inside the word being traced sends no second trace", async () => {
    const { c, engine } = setup();
    engine.manual = true;
    c.cursor("a");
    await vi.advanceTimersByTimeAsync(150);
    c.cursor("a");
    await vi.advanceTimersByTimeAsync(150);
    expect(engine.calls).toEqual([{ word: "a", detail: "full" }]);
    engine.release();
    await vi.advanceTimersByTimeAsync(0);
    expect(c.state.analysis?.word).toBe("a");
    expect(c.state.busy).toBe(false);
  });

  it("the word being traced is traced again after a reload, a lexicon change, a manual re-ask or its answer", async () => {
    const { c, engine } = setup();
    engine.manual = true;
    const caret = async () => {
      c.cursor("a");
      await vi.advanceTimersByTimeAsync(150);
    };
    await caret();
    c.invalidate();
    await caret();
    expect(engine.calls).toHaveLength(2);

    c.rootsChanged(() => true);
    await caret();
    expect(engine.calls).toHaveLength(2);
    // Owed to the stems change: asked once the running trace is in.
    engine.release(2);
    await vi.advanceTimersByTimeAsync(0);
    expect(engine.calls).toHaveLength(3);

    void c.showNow("a");
    await vi.advanceTimersByTimeAsync(0);
    expect(engine.calls).toHaveLength(4);

    engine.release(2);
    await vi.advanceTimersByTimeAsync(0);
    await caret();
    expect(engine.calls).toHaveLength(5);
  });

  it("a trace that threw is asked again when the caret moves inside the same word", async () => {
    const { c, engine } = setup();
    const analyze = engine.analyze.bind(engine);
    engine.analyze = async () => {
      engine.analyze = analyze;
      throw new Error("engine build failed");
    };
    await expect(c.showNow("a")).rejects.toThrow("engine build failed");
    c.cursor("a");
    await vi.advanceTimersByTimeAsync(150);
    expect(engine.calls).toEqual([{ word: "a", detail: "full" }]);
    expect(c.state.analysis?.word).toBe("a");
  });

  it("back on a word whose first trace is still running, after another word, shows that word", async () => {
    const { c, engine } = setup();
    engine.manual = true;
    for (const word of ["a", "b", "a"]) {
      c.cursor(word);
      await vi.advanceTimersByTimeAsync(150);
    }
    engine.release(3);
    await vi.advanceTimersByTimeAsync(0);
    expect(c.state.analysis?.word).toBe("a");
    expect(c.state.busy).toBe(false);
  });

  it("a word read for a caret move is dropped when a command asked for another word since, even from the cache", async () => {
    const { c, engine } = setup();
    // `membaca` is already analysed, so a caret on it is answered from the cache at once.
    engine.peek = (word) => result(word, "full");
    const moved = c.asked;
    await c.showNow("waefrathi");
    // The read for the caret move finishes after the command: its word must not replace the one asked for.
    c.cursor("membaca", undefined, moved);
    await vi.advanceTimersByTimeAsync(500);
    expect(c.state.analysis?.word).toBe("waefrathi");
    expect(engine.calls).toEqual([{ word: "waefrathi", detail: "full" }]);
    // A caret move after the command is the person's new word.
    c.cursor("membaca", undefined, c.asked);
    expect(c.state.analysis?.word).toBe("membaca");
  });

  it("a caret event that fires while a command is still being answered does not replace its word", async () => {
    const { c, engine } = setup();
    engine.peek = (word) => result(word, "full");
    engine.manual = true;
    const shown = c.showNow("waefrathi");
    // The caret event comes after the command began (the panel opening raises one), and its read is a cache hit.
    await vi.advanceTimersByTimeAsync(0);
    c.cursor("membaca", undefined, c.asked);
    engine.release();
    await shown;
    expect(c.state.analysis?.word).toBe("waefrathi");
  });

  it("a caret event from the command's own origin during its answer does not replace its word", async () => {
    const { c, engine } = setup();
    engine.peek = (word) => result(word, "full");
    engine.manual = true;
    const shown = c.showNow("waefrathi", undefined, "doc#1:0-1:0");
    await vi.advanceTimersByTimeAsync(0);
    c.cursor("membaca", undefined, c.asked, "doc#1:0-1:0");
    engine.release();
    await shown;
    expect(c.state.analysis?.word).toBe("waefrathi");
  });

  it("a caret event from the command's origin raised while the panel opens is not a move", async () => {
    const { c, engine } = setup();
    engine.peek = (word) => result(word, "full");
    // The panel opens after the answer, as showAnalysis does; its caret events arrive then.
    const opened = vi.fn(() => c.cursor("membaca", undefined, c.asked, "doc#1:0-1:0"));
    await c.showNow("waefrathi", undefined, "doc#1:0-1:0", opened);
    expect(opened).toHaveBeenCalled();
    expect(c.state.analysis?.word).toBe("waefrathi");
  });

  it("caretOrigin names the document and the selection", () => {
    expect(caretOrigin("file:///a.txt", { line: 1, character: 2 }, { line: 3, character: 4 })).toBe(
      "file:///a.txt#1:2-3:4",
    );
  });

  it("a real move to another place during a slow answer wins", async () => {
    const { c, engine } = setup();
    engine.peek = (word) => result(word, "full");
    engine.manual = true;
    const shown = c.showNow("waefrathi", undefined, "doc#1:0-1:0");
    await vi.advanceTimersByTimeAsync(0);
    c.cursor("membaca", undefined, c.asked, "doc#4:2-4:2");
    engine.release();
    await shown;
    expect(c.state.analysis?.word).toBe("membaca");
  });

  it("a caret move after the command has been answered is the person's new word", async () => {
    const { c, engine } = setup();
    engine.peek = (word) => result(word, "full");
    await c.showNow("waefrathi");
    c.cursor("membaca", undefined, c.asked);
    expect(c.state.analysis?.word).toBe("membaca");
  });

  it("shows the engine's error as a message", async () => {
    const { c, engine } = setup();
    engine.failOn = "bad";
    c.cursor("bad");
    await vi.advanceTimersByTimeAsync(150);
    expect(c.state.message).toBe("engine died");
    expect(c.state.busy).toBe(false);
  });

  it("invalidate clears the shown word", async () => {
    const { c } = setup();
    c.cursor("a");
    await vi.advanceTimersByTimeAsync(150);
    c.invalidate();
    expect(c.state.analysis).toBeUndefined();
    expect(c.state.analysis).toBeUndefined();
  });
});

describe("selection", () => {
  it("analyzes unique words serially in full detail with progress", async () => {
    const { c, engine, changes } = setup();
    engine.manual = true;
    const done = pick(c, ["a", "b", "a", "c"]);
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
    await pick(c, [...words, "w0"]);
    expect(c.state.selection).toMatchObject({ mode: "light", done: 51, total: 51 });
    expect(engine.calls.every((x) => x.detail === "light")).toBe(true);
    expect(c.state.selection?.items[0]?.analysis.detail).toBe("light");
  });

  it("takes exactly 50 words in full", async () => {
    const { c } = setup();
    await pick(
      c,
      Array.from({ length: 50 }, (_, i) => `w${i}`),
    );
    expect(c.state.selection?.mode).toBe("full");
  });

  it("stops when a newer selection arrives", async () => {
    const { c, engine } = setup();
    engine.manual = true;
    const first = pick(c, ["a", "b", "c"]);
    await vi.advanceTimersByTimeAsync(0);
    const second = pick(c, ["x"]);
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
    const run = pick(c, ["a", "b", "c"]);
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

  it("stops on an engine error", async () => {
    const { c, engine } = setup();
    engine.failOn = "b";
    await pick(c, ["a", "b", "c"]);
    expect(c.state.message).toBe("engine died");
    expect(c.state.selection?.items.map((i) => i.word)).toEqual(["a"]);
  });

  it("carries skippedNoLanguage when positive and clears it on a clean selection", async () => {
    const { c } = setup();
    await pick(c, ["a", "b"], { skippedNoLanguage: 3 });
    expect(c.state.selection?.skippedNoLanguage).toBe(3);
    await pick(c, ["a", "b"], { skippedNoLanguage: 0 });
    expect(c.state.selection?.skippedNoLanguage).toBeUndefined();
    await pick(c, ["a", "b"], { skippedNoLanguage: 2 });
    expect(c.state.selection?.skippedNoLanguage).toBe(2);
    await pick(c, ["a", "b"]);
    expect(c.state.selection?.skippedNoLanguage).toBeUndefined();
  });
});

describe("whole document", () => {
  it("uses a plain parse even for a few words, deduped by wordform", async () => {
    const { c, engine } = setup();
    await pick(c, ["a", "b", "a"], { scope: "document" });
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
      onChange: () => {},
      selectionCap: 3,
    });
    await pick(c, ["a", "b", "c", "d", "e"], { scope: "document" });
    expect(c.state.selection?.total).toBe(3);
    expect(c.state.message).toBe("Showing the first 3 of 5 words.");
  });

  it("keeps running when the cursor moves, and the cursor word still shows in full", async () => {
    const { c, engine } = setup();
    engine.manual = true;
    const run = pick(c, ["a", "b", "c"], { scope: "document" });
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
    const first = pick(c, ["a", "b", "c"], { scope: "document" });
    await vi.advanceTimersByTimeAsync(0);
    const second = pick(c, ["x"]);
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
      onChange: () => {},
      selectionCap: 51,
    });
    const words = Array.from({ length: 60 }, (_, i) => `w${i}`);
    await pick(c, words, { scope: "document" });
    expect(c.state.selection).toMatchObject({ mode: "light", total: 51 });
    await c.showNow("w0");
    expect(c.state.message).toBe("Showing the first 51 of 60 words.");
  });

  it("is ended by a newer multi-word selection, unlike a cursor move", async () => {
    const { c, engine } = setup();
    engine.manual = true;
    const doc = pick(c, ["a", "b", "c"], { scope: "document" });
    await vi.advanceTimersByTimeAsync(0);
    const sel = pick(c, ["x", "y"]);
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
    const run = pick(c, ["a", "b"], { scope: "document" });
    await vi.advanceTimersByTimeAsync(0);
    c.invalidate();
    engine.release(10);
    await run;
    expect(engine.calls).toHaveLength(1);
    expect(c.state.selection).toBeUndefined();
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
});

describe("the panel over the engine's memo (#74)", () => {
  /** The pool's engine handle over a FakeEngine whose reported grammar the test changes; `reload` fires the state change. */
  async function memo() {
    const g = { grammarId: "g1", configHash: "h1", cacheable: true };
    const calls: string[] = [];
    class Inner extends FakeEngine {
      override get state() {
        const st = super.state;
        return st.kind === "ready" ? { ...st, grammar: { ...g } } : st;
      }
      override analyze(w: string, o?: AnalyzeOptions) {
        calls.push(w);
        return super.analyze(w, o);
      }
    }
    const inner = new Inner({ analyses: {}, known: [] });
    await inner.loadProject("/cached/p");
    // The real wiring: consumers get pool.engine(), not the bare serve engine.
    const pool = new EnginePool({ create: () => inner });
    const engine = pool.engine("/cached/p");
    await engine.loadProject("/cached/p");
    const c = new AnalysisController({ analyzer: async () => engine, onChange: () => {} });
    return {
      c,
      calls,
      change: async (configHash: string) => {
        g.configHash = configHash;
        await inner.loadProject("/cached/p");
      },
    };
  }

  it("does not serve an old analysis after a root or config change under the same project path", async () => {
    const { c, calls, change } = await memo();
    await c.showNow("a");
    await c.showNow("a");
    expect(calls).toHaveLength(1);
    await change("h2");
    // The reload asks for the shown word again by itself; asking before it answers would trace twice.
    await vi.waitFor(() => expect(c.state.analysis?.word).toBe("a"));
    await c.showNow("a");
    expect(calls).toHaveLength(2);
  });

  it("re-analyzes the shown word when the grammar changes under it", async () => {
    const { c, calls, change } = await memo();
    c.cursor("a");
    await vi.advanceTimersByTimeAsync(150);
    const before = c.state.analysis;
    expect(before?.word).toBe("a");
    await change("h2");
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toEqual(["a", "a"]);
    expect(c.state.analysis).toBeDefined();
    expect(c.state.analysis).not.toBe(before);
  });

  it("shows a cached word at once, with no debounce, and debounces only misses", async () => {
    const { c, calls } = await memo();
    c.cursor("a");
    await vi.advanceTimersByTimeAsync(150);
    c.cursor("b");
    await vi.advanceTimersByTimeAsync(150);
    c.cursor("a");
    expect(c.state.analysis?.word).toBe("a");
    c.cursor("z");
    expect(c.state.analysis?.word).toBe("a");
    expect(calls).toEqual(["a", "b"]);
  });
});

describe("analysis under the project of the word's span (#95)", () => {
  function twoProjects() {
    const engines = new Map<string, FakeAnalyzer>([
      ["ind", new FakeAnalyzer()],
      ["swh", new FakeAnalyzer()],
    ]);
    const asked: (string | undefined)[] = [];
    const c = new AnalysisController({
      analyzer: async (project) => {
        asked.push(project);
        return engines.get(project ?? "ind");
      },
      onChange: () => {},
    });
    return { c, engines, asked };
  }

  it("analyses a word with the engine of its project and remembers which", async () => {
    const { c, engines } = twoProjects();
    const a = await c.showNow("kitabu", "swh");
    expect(a?.word).toBe("kitabu");
    expect(engines.get("swh")?.calls.map((x) => x.word)).toEqual(["kitabu"]);
    expect(engines.get("ind")?.calls).toEqual([]);
    expect(c.state.analysisProject).toBe("swh");
  });

  it("hover's lookup goes to the project it names", async () => {
    const { c, engines } = twoProjects();
    await c.lookup("buku", "full", "ind");
    expect(engines.get("ind")?.calls.map((x) => x.word)).toEqual(["buku"]);
    expect(engines.get("swh")?.calls).toEqual([]);
  });

  it("a selection analyses each word under its own project, and the same spelling in two projects is two items", async () => {
    const { c, engines } = twoProjects();
    await c.selection([
      { word: "buku", project: "ind" },
      { word: "kitabu", project: "swh" },
      { word: "kitabu", project: "ind" },
      { word: "kitabu", project: "swh" },
    ]);
    expect(engines.get("ind")?.calls.map((x) => x.word)).toEqual(["buku", "kitabu"]);
    expect(engines.get("swh")?.calls.map((x) => x.word)).toEqual(["kitabu"]);
    expect(c.state.selection?.items.map((i) => [i.word, i.project])).toEqual([
      ["buku", "ind"],
      ["kitabu", "swh"],
      ["kitabu", "ind"],
    ]);
  });

  it("the cursor shows the cached word of its own project, not another's", async () => {
    const { c, engines } = twoProjects();
    for (const [p, steps] of [
      ["ind", 1],
      ["swh", 2],
    ] as const)
      (engines.get(p) as FakeAnalyzer).peek = (word) => ({
        ...result(word, "full"),
        workSteps: steps,
      });
    // Resolve both engines so each is remembered.
    await c.lookup("x", "full", "ind");
    await c.lookup("x", "full", "swh");
    c.cursor("buku", "swh");
    expect(c.state.analysis?.workSteps).toBe(2);
    expect(c.state.analysisProject).toBe("swh");
    c.cursor("buku", "ind");
    expect(c.state.analysis?.workSteps).toBe(1);
  });
});

describe("a reload of the project a word was shown for (#336)", () => {
  it("does not ask the old copy again, so it cannot supersede a request made on the new one", async () => {
    vi.useRealTimers();
    const listeners: (() => void)[] = [];
    const calls: string[] = [];
    const old = {
      grammar: "g1" as string | undefined,
      analyze: async (word: string): Promise<Result<WordAnalysis>> => {
        calls.push(word);
        return { ok: true, value: result(word, "full") };
      },
      onStateChange: (l: () => void) => {
        listeners.push(l);
        return () => {};
      },
    };
    let open = true;
    const c = new AnalysisController({
      analyzer: async () => old,
      onChange: () => {},
      stillOpen: () => open,
    });
    await c.showNow("w", "/cache/old/swh.fwdata");
    expect(c.state.analysis?.word).toBe("w");
    // The reload moves the project to another copy and stops the old serve, which changes its grammar identity.
    open = false;
    old.grammar = "g2";
    for (const l of listeners) l();
    await new Promise((r) => setTimeout(r, 0));
    expect(calls).toEqual(["w"]);
    expect(c.state.analysis).toBeUndefined();
  });
});

/** A FakeAnalyzer that says when PanGloss took other Added stems, as CachingEngine does. */
class StemAnalyzer extends FakeAnalyzer {
  private readonly stems = new Set<() => void>();
  onLexicon(listener: () => void): () => void {
    this.stems.add(listener);
    return () => this.stems.delete(listener);
  }
  stemsChanged(): void {
    for (const l of this.stems) l();
  }
}

describe("the added words changed under the panel (#710)", () => {
  function panel() {
    const engine = new StemAnalyzer();
    const view = { visible: true, open: true, asked: [] as (string | undefined)[] };
    const c = new AnalysisController({
      analyzer: async (project) => {
        view.asked.push(project);
        return engine;
      },
      onChange: () => {},
      stillOpen: () => view.open,
      visible: () => view.visible,
    });
    return { c, engine, view };
  }
  const settle = () => vi.advanceTimersByTimeAsync(0);
  const words = (engine: FakeAnalyzer) => engine.calls.map((x) => x.word);

  it("analyzes the shown word again, without counting as a request of the person's", async () => {
    const { c, engine } = panel();
    await c.showNow("a");
    const asked = c.asked;
    engine.stemsChanged();
    await settle();
    expect(words(engine)).toEqual(["a", "a"]);
    expect(c.asked).toBe(asked);
  });

  it("does nothing with no word shown", async () => {
    const { c, engine } = panel();
    await c.analyze("a");
    engine.stemsChanged();
    await settle();
    expect(words(engine)).toEqual(["a"]);
  });

  it("asks once more for a word in flight, however many changes arrive", async () => {
    const { c, engine } = panel();
    await c.showNow("a");
    engine.manual = true;
    void c.showNow("b");
    await settle();
    engine.stemsChanged();
    engine.stemsChanged();
    expect(words(engine)).toEqual(["a", "b"]);
    engine.release();
    await settle();
    expect(words(engine)).toEqual(["a", "b", "b"]);
    engine.release();
    await settle();
    expect(words(engine)).toEqual(["a", "b", "b"]);
    expect(c.state.busy).toBe(false);
  });

  it("asks once more when the change arrives during the repeat", async () => {
    const { c, engine } = panel();
    await c.showNow("a");
    engine.manual = true;
    engine.stemsChanged();
    await settle();
    engine.stemsChanged();
    engine.release();
    await settle();
    expect(words(engine)).toEqual(["a", "a", "a"]);
  });

  it("asks for the shown word again when a document run ends", async () => {
    const { c, engine } = panel();
    await c.showNow("a");
    engine.manual = true;
    void pick(c, ["x", "y"], { scope: "document" });
    await settle();
    engine.stemsChanged();
    engine.release();
    await settle();
    expect(words(engine)).toEqual(["a", "x", "y"]);
    engine.release();
    await settle();
    expect(words(engine)).toEqual(["a", "x", "y", "a"]);
  });

  it("asks nothing and shows nothing of a project that is no longer open", async () => {
    const { c, engine, view } = panel();
    await c.showNow("a", "/old");
    view.open = false;
    view.asked.length = 0;
    engine.stemsChanged();
    await settle();
    expect(view.asked).toEqual([]);
    expect(c.state).toEqual({ busy: false, analysisProject: undefined });
  });

  it("waits for a closed panel to be shown, then asks once", async () => {
    const { c, engine, view } = panel();
    await c.showNow("a");
    view.visible = false;
    engine.stemsChanged();
    engine.stemsChanged();
    await settle();
    expect(words(engine)).toEqual(["a"]);
    view.visible = true;
    c.catchUp();
    c.catchUp();
    await settle();
    expect(words(engine)).toEqual(["a", "a"]);
  });

  it("asks again when the caret leaves words before a new word was asked for", async () => {
    const { c, engine } = panel();
    await c.showNow("a");
    c.cursor("b");
    engine.stemsChanged();
    c.cursor(undefined);
    await vi.advanceTimersByTimeAsync(200);
    expect(words(engine)).toEqual(["a", "a"]);
  });

  it("forgets what it owes when the panel is cleared", async () => {
    const { c, engine, view } = panel();
    await c.showNow("a");
    view.visible = false;
    engine.stemsChanged();
    c.invalidate();
    view.visible = true;
    c.catchUp();
    await settle();
    expect(words(engine)).toEqual(["a"]);
  });

  it("marks the selection list as from before the change, and a new list is not marked", async () => {
    const { c, engine } = panel();
    await pick(c, ["a", "b"]);
    engine.stemsChanged();
    await settle();
    expect(c.state.selection?.stemsChanged).toBe(true);
    expect(words(engine)).toEqual(["a", "b", "a"]);
    await pick(c, ["a", "b"]);
    expect(c.state.selection?.stemsChanged).toBeUndefined();
  });
});

describe("every way of changing the stems reaches the panel (#710)", () => {
  async function real() {
    const fake = new FakeEngine({ analyses: {}, known: [], stems: { a: [] } });
    await fake.loadProject("/p");
    const engine = new CachingEngine(fake);
    let asked = 0;
    const analyze = fake.analyze.bind(fake);
    fake.analyze = (word, opts) => {
      asked++;
      return analyze(word, opts);
    };
    const c = new AnalysisController({ analyzer: async () => engine, onChange: () => {} });
    await c.showNow("a");
    return { c, engine, asked: () => asked };
  }

  it("a stem saved by the spelling fix, the Root finder, Words or Add Root", async () => {
    const { engine, asked } = await real();
    const dir = mkdtempSync(join(tmpdir(), "vern-stems-changed-"));
    const saved = await saveStems(
      {
        engineFor: async () => ({ ok: true, value: engine }),
        store: () => ({
          ok: true,
          value: { workspaceDir: dir, lang: "sw", grammarName: "g", glossLanguage: "en" },
        }),
      },
      "/p",
      [{ stem: "ba", gloss: "", class: posSignature({ id: "n", label: "noun" }, 1) }],
    );
    rmSync(dir, { recursive: true, force: true });
    expect(saved.ok).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(asked()).toBe(2);
  });

  it("the roots file changed on disk", async () => {
    const { engine, asked } = await real();
    await sendRoots(
      [{ project: "/p", engine }],
      // Any roots PanGloss does not hold yet; the fake does not read them.
      () => ({ ...emptyDocument("g", "", null), entries: [{ id: "s", stem: "ba" }] }) as never,
      () => {},
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(asked()).toBe(2);
  });
});
