import { describe, expect, test } from "vitest";
import {
  CachingEngine,
  type EngineState,
  emptyDocument,
  FakeEngine,
  type WordAnalysis,
} from "../src/index.ts";

const word = (w: string, over: Partial<WordAnalysis> = {}): WordAnalysis => ({
  word: w,
  detail: "full",
  status: "ok",
  analyses: [],
  capped: false,
  guessed: false,
  workSteps: 0,
  elapsedMs: 0,
  ...over,
});

/** A FakeEngine whose reported grammar the test changes, and which counts the analyses it is asked for. */
class Counting extends FakeEngine {
  calls: string[] = [];
  grammar: { grammarId: string; configHash?: string; cacheable: boolean } | undefined = {
    grammarId: "g1",
    configHash: "h1",
    cacheable: true,
  };
  override get state(): EngineState {
    const st = super.state;
    return st.kind === "ready" ? { ...st, ...(this.grammar ? { grammar: this.grammar } : {}) } : st;
  }
  override analyze(w: string, o?: Parameters<FakeEngine["analyze"]>[1]) {
    this.calls.push(`${o?.detail ?? "full"}:${w}`);
    return super.analyze(w, o);
  }
}

async function setup(analyses: Record<string, WordAnalysis> = { a: word("a") }) {
  const inner = new Counting({ analyses, known: [] });
  await inner.loadProject("/p");
  return { inner, e: new CachingEngine(inner) };
}

describe("CachingEngine", () => {
  test("answers a repeated word from memory", async () => {
    const { inner, e } = await setup();
    await e.analyze("a");
    await e.analyze("a");
    expect(inner.calls).toEqual(["full:a"]);
  });

  test("a changed configHash or grammarId drops the old answers", async () => {
    const { inner, e } = await setup();
    await e.analyze("a");
    inner.grammar = { grammarId: "g1", configHash: "h2", cacheable: true };
    await e.analyze("a");
    inner.grammar = { grammarId: "g2", configHash: "h2", cacheable: true };
    await e.analyze("a");
    expect(inner.calls).toHaveLength(3);
  });

  test("a reload to another project does not serve the old project's answers", async () => {
    const { inner, e } = await setup();
    await e.analyze("a");
    await inner.loadProject("/q");
    await e.analyze("a");
    expect(inner.calls).toHaveLength(2);
  });

  test("an engine that is not cacheable, or reports no grammar, is never cached", async () => {
    const { inner, e } = await setup();
    inner.grammar = { grammarId: "g+unknown", cacheable: false };
    await e.analyze("a");
    await e.analyze("a");
    inner.grammar = undefined;
    await e.analyze("a");
    await e.analyze("a");
    expect(inner.calls).toHaveLength(4);
  });

  test("does not keep a capped, unfinished or failed parse", async () => {
    const { inner, e } = await setup({
      c: word("c", { capped: true, status: "cap" }),
      t: word("t", { status: "timeout" }),
    });
    for (const w of ["c", "c", "t", "t"]) await e.analyze(w);
    await e.analyze("x", { signal: AbortSignal.abort() });
    await e.analyze("x", { signal: AbortSignal.abort() });
    expect(inner.calls).toHaveLength(6);
  });

  test("a full result satisfies a light request, not the reverse", async () => {
    const { inner, e } = await setup();
    await e.analyze("a", { detail: "light" });
    await e.analyze("a", { detail: "full" });
    await e.analyze("a", { detail: "light" });
    expect(inner.calls).toEqual(["light:a", "full:a"]);
  });

  test("two requests for one word in flight send one", async () => {
    const { inner, e } = await setup();
    await Promise.all([e.analyze("a"), e.analyze("a")]);
    expect(inner.calls).toEqual(["full:a"]);
  });

  test("an answer that arrives after the grammar changed is not stored", async () => {
    const { inner, e } = await setup();
    const pending = e.analyze("a");
    inner.grammar = { grammarId: "g2", configHash: "h1", cacheable: true };
    // The grammar moved on while the old answer was in flight: peek (which notices the change) must not see it.
    expect(e.peek("a")).toBeUndefined();
    await pending;
    expect(e.peek("a")).toBeUndefined();
    await e.analyze("a");
    expect(inner.calls).toHaveLength(2);
  });

  test("evicts the least recently used past its limit", async () => {
    const inner = new Counting({ analyses: {}, known: [] });
    await inner.loadProject("/p");
    const e = new CachingEngine(inner, { limit: 2 });
    for (const w of ["a", "b", "a", "c"]) await e.analyze(w); // a was used after b, so c evicts b
    expect(e.peek("a")).toBeDefined();
    expect(e.peek("c")).toBeDefined();
    expect(e.peek("b")).toBeUndefined();
  });

  test("peek answers a finished cached result synchronously, never asks the engine, and follows the grammar", async () => {
    const { inner, e } = await setup();
    expect(e.peek("a")).toBeUndefined();
    await e.analyze("a");
    expect(e.peek("a")?.word).toBe("a");
    expect(e.peek("a", "light")?.word).toBe("a");
    expect(inner.calls).toEqual(["full:a"]);
    inner.grammar = { grammarId: "g1", configHash: "h2", cacheable: true };
    expect(e.peek("a")).toBeUndefined();
  });
});

describe("CachingEngine and new Added stems (#710)", () => {
  const stems = { a: [] };

  test("says so once PanGloss took them, to whoever asked to hear", async () => {
    const inner = new Counting({ analyses: {}, known: [], stems });
    await inner.loadProject("/p");
    const e = new CachingEngine(inner);
    let heard = 0;
    const stop = e.onLexicon(() => void heard++);
    await e.lexicon(emptyDocument("g", "", null));
    expect(heard).toBe(1);
    stop();
    await e.lexicon(emptyDocument("g", "", null));
    expect(heard).toBe(1);
  });

  test("says nothing when PanGloss refused them", async () => {
    const { e } = await setup();
    let heard = 0;
    e.onLexicon(() => void heard++);
    await e.lexicon(emptyDocument("g", "", null));
    expect(heard).toBe(0);
  });

  test("does not remember an answer asked for before them and given after", async () => {
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    class Slow extends Counting {
      override async analyze(w: string, o?: Parameters<FakeEngine["analyze"]>[1]) {
        const r = await super.analyze(w, o);
        await gate;
        return r;
      }
    }
    const inner = new Slow({ analyses: { a: word("a") }, known: [], stems });
    await inner.loadProject("/p");
    const e = new CachingEngine(inner);
    const early = e.analyze("a");
    await e.lexicon(emptyDocument("g", "", null));
    release();
    await early;
    expect(e.peek("a")).toBeUndefined();
  });
});
