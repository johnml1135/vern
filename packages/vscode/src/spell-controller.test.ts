import type {
  AcceptedCount,
  CheckVerdict,
  PanGlossEngine,
  RoutedWord,
  SuggestOutcome,
} from "@vern/engine";
import { SpellEngine, type SpellSource } from "@vern/engine";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SEVERITY, type SpellFinding } from "./spell-checker.ts";
import {
  type AcceptedShare,
  SpellController,
  type SpellDoc,
  type SpellSettings,
} from "./spell-controller.ts";

interface Doc extends SpellDoc {
  version: number;
}

const word = (
  text: string,
  start: number,
  lang?: string,
  dictionary?: true,
  languages?: string[],
): RoutedWord => ({
  text,
  start,
  end: start + text.length,
  project: "/p",
  ...(lang ? { lang } : {}),
  ...(dictionary ? { dictionary } : {}),
  ...(languages ? { languages } : {}),
});

function setup(
  opts: {
    caps?: string[];
    settings?: Partial<SpellSettings>;
    words?: RoutedWord[];
    /** Holds `words` until released, so a test can act mid-run. */
    gate?: Promise<void>;
    /** Ignore list per language ("" = the session language). */
    ignore?: Record<string, string[]>;
    verdict?: (w: string) => CheckVerdict;
    sourceOf?: (lang: string | undefined, hasGrammar: boolean) => SpellSource;
    /** Offers made for a dictionary-only language; returns whether there was anything to offer. */
    offer?: (lang: string) => boolean;
    /** The binary takes `serve --dictionary` (known before any pack is loaded). */
    flag?: boolean;
    /** The `ready` capabilities of the engine's state (default: not ready). */
    ready?: string[];
    /** The project guesses roots (the `vern.pangloss.guess` setting is on). */
    guessing?: boolean;
    /** The run covers only part of the document (the #103 shape). */
    covers?: boolean;
    /** `suggest` waits until its signal aborts, then answers `cancelled` (the signals it got are `suggestSignals`). */
    hang?: boolean;
    /**
     * PanGloss advertises staging: `suggest` sends a first answer (`fix`, incomplete), then waits for `finish()`
     * and answers the final one (`fix`, `fix2`), or `cancelled` when its signal aborts first.
     */
    staged?: boolean;
    /** With `staged`: the first answer is held until `sendPartial()`, as a first answer that comes after an edit or a cancel. */
    late?: boolean;
    /** `suggest` answers this error. */
    suggestError?: { code: string; message: string };
  } = {},
) {
  const caps = opts.caps ?? ["check", "suggest"];
  const calls = { words: 0, check: 0, suggest: 0 };
  const suggestLanguages: (string[] | undefined)[] = [];
  const checkLanguages: (string[] | undefined)[] = [];
  const asked: string[] = [];
  const banners: string[] = [];
  const refused: string[] = [];
  const signals: AbortSignal[] = [];
  const suggestSignals: AbortSignal[] = [];
  let finish: () => void = () => {};
  const stagedGate = new Promise<void>((r) => {
    finish = r;
  });
  let sendPartial: () => void = () => {};
  const lateGate = new Promise<void>((r) => {
    sendPartial = r;
  });
  const suggestOnPartial: boolean[] = [];
  const staged = { asks: [] as { firstAnswerMs?: number; timeoutMs?: number }[] };
  const published: [string, SpellFinding[]][] = [];
  const cleared: string[] = [];
  const shares: [string, AcceptedShare | undefined][] = [];
  const logs: string[] = [];
  const state = { enabled: true, eligible: true };
  const engine = {
    state: opts.staged
      ? {
          kind: "ready",
          project: "/p",
          loadMs: 1,
          capabilities: [...caps, "screen"],
          suggestStaging: { firstAnswerMs: 1000, timeoutMs: 3000 },
        }
      : opts.ready
        ? { kind: "ready", project: "/p", loadMs: 1, capabilities: opts.ready }
        : { kind: "idle" },
    check: async (
      words: string[],
      o?: { languages?: string[] },
    ): Promise<
      { ok: true; value: CheckVerdict[] } | { ok: false; error: { code: string; message: string } }
    > => {
      calls.check++;
      asked.push(...words);
      checkLanguages.push(o?.languages);
      if (!caps.includes("check"))
        return { ok: false, error: { code: "unsupported_op", message: "no" } };
      return {
        ok: true,
        value: words.map(
          (w) =>
            opts.verdict?.(w) ??
            ({ status: w === "ok" ? "accepted" : "misspelled" } as CheckVerdict),
        ),
      };
    },
    suggest: async (
      _w: string,
      o?: {
        languages?: string[];
        signal?: AbortSignal;
        firstAnswerMs?: number;
        timeoutMs?: number;
        onPartial?: (p: SuggestOutcome) => void;
      },
    ) => {
      calls.suggest++;
      if (opts.staged) {
        staged.asks.push({ firstAnswerMs: o?.firstAnswerMs, timeoutMs: o?.timeoutMs });
        if (o?.signal) suggestSignals.push(o.signal);
        suggestOnPartial.push(o?.onPartial !== undefined);
        if (opts.late) await lateGate;
        o?.onPartial?.({
          status: "suggestions",
          complete: false,
          stopReason: "stage",
          suggestions: [{ word: "fix", kind: "edit", edits: 1 }],
        });
        const sig = o?.signal;
        const aborted = new Promise<"abort">((r) => {
          if (sig?.aborted) r("abort");
          else sig?.addEventListener("abort", () => r("abort"));
        });
        if ((await Promise.race([stagedGate.then(() => "done" as const), aborted])) === "abort")
          return { ok: false, error: { code: "cancelled", message: "request cancelled" } };
        return {
          ok: true,
          value: {
            status: "suggestions",
            complete: true,
            suggestions: [
              { word: "fix", kind: "edit", edits: 1 },
              { word: "fix2", kind: "edit", edits: 2 },
            ],
          } satisfies SuggestOutcome,
        };
      }
      if (opts.hang && o?.signal) {
        suggestSignals.push(o.signal);
        const sig = o.signal;
        await new Promise<void>((r) => sig.addEventListener("abort", () => r()));
        return { ok: false, error: { code: "cancelled", message: "request cancelled" } };
      }
      suggestLanguages.push(o?.languages);
      if (!caps.includes("suggest"))
        return { ok: false, error: { code: "unsupported_op", message: "no" } };
      if (opts.suggestError) return { ok: false, error: opts.suggestError };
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
      severity: DEFAULT_SEVERITY,
      debounceMs: 500,
      ...opts.settings,
    }),
    eligible: () => state.eligible,
    words: async (_d, signal) => {
      calls.words++;
      signals.push(signal);
      await opts.gate;
      return opts.words ?? [word("bad", 0), word("ok", 4)];
    },
    ...(opts.sourceOf
      ? {
          sourceOf: (_p: string, l: string | undefined, g: boolean) =>
            opts.sourceOf?.(l, g) ?? "grammar",
        }
      : {}),
    ...(opts.offer ? { offerDictionary: opts.offer } : {}),
    ...(opts.guessing !== undefined
      ? { guessing: () => opts.guessing === true, banner: (m: string) => banners.push(m) }
      : {}),
    dictionaryFlag: async () => opts.flag === true,
    suggestRefused: (m: string) => refused.push(m),
    spellOf: async () => spell,
    ignored: async (_d, lang) => new Set(opts.ignore?.[lang ?? ""] ?? []),
    publish: (d, f) => published.push([d.key, [...f]]),
    clear: (d) => cleared.push(d.key),
    ...(opts.covers === false ? { covers: () => false } : {}),
    accepted: (d, share) => void shares.push([d.key, share]),
    log: (l) => logs.push(l),
  });
  return {
    c,
    calls,
    signals,
    suggestSignals,
    finish: () => finish(),
    sendPartial: () => sendPartial(),
    suggestOnPartial,
    staged,
    published,
    cleared,
    shares,
    logs,
    state,
    suggestLanguages,
    checkLanguages,
    asked,
    banners,
    refused,
  };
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

  it("a check that answers after the project was closed publishes nothing (#494)", async () => {
    let release: () => void = () => {};
    const t = setup({ gate: new Promise<void>((r) => (release = r)) });
    t.c.schedule(doc);
    await vi.advanceTimersByTimeAsync(500);
    // Closing makes every document ineligible and rechecks: the run in flight is dropped.
    t.state.eligible = false;
    t.c.refresh([doc]);
    release();
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.published).toEqual([]);
    expect(t.c.findings(doc.key)).toEqual([]);
  });

  it("a document forgotten by key (deleted) drops a late result and its findings", async () => {
    let release: () => void = () => {};
    const t = setup({ gate: new Promise<void>((r) => (release = r)) });
    t.c.schedule(doc);
    await vi.advanceTimersByTimeAsync(500);
    t.c.forget(doc.key);
    release();
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.published).toEqual([]);
    expect(t.c.findings(doc.key)).toEqual([]);
  });

  it("a word put on a list while a run is in flight rechecks that document instead", async () => {
    let release: () => void = () => {};
    const t = setup({ gate: new Promise<void>((r) => (release = r)) });
    t.c.schedule(doc);
    await vi.advanceTimersByTimeAsync(600);
    t.c.dropWords([doc], undefined, ["bad"]);
    release();
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.calls.words).toBe(2);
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

  it("asks suggest only for a quick fix, and only for the word at that place", async () => {
    const t = setup();
    t.c.schedule(doc, 0);
    await vi.advanceTimersByTimeAsync(10);
    expect(t.calls.suggest).toBe(0);
    expect((await t.c.fixesFor(doc, 0, "bad"))?.fixes).toEqual([
      { title: 'Change to "fix"', replacement: "fix" },
    ]);
    expect(t.calls.suggest).toBe(1);
    // A diagnostic left from before an edit points at other text: no suggestion, no request.
    expect(await t.c.fixesFor(doc, 0, "other")).toBeUndefined();
    expect(t.calls.suggest).toBe(1);
  });

  describe("a suggest in flight (#447)", () => {
    const edit = [{ start: 1, oldLength: 0, newLength: 1 }];
    const open = async (t: ReturnType<typeof setup>) => {
      t.c.schedule(doc, 0);
      await vi.advanceTimersByTimeAsync(10);
      const p = t.c.fixesFor(doc, 0, "bad");
      await vi.advanceTimersByTimeAsync(10);
      return { p };
    };

    it("is cancelled by an edit in its document, says nothing in the output, and leaves no fixes", async () => {
      const t = setup({ hang: true });
      const { p } = await open(t);
      expect(t.suggestSignals[0]?.aborted).toBe(false);
      t.c.schedule({ ...doc, version: 2 }, undefined, edit);
      expect(t.suggestSignals[0]?.aborted).toBe(true);
      expect((await await p)?.fixes).toEqual([]);
      expect(t.logs).toEqual([]);
      expect(t.refused).toEqual([]);
    });

    it("is left running by a scroll or an open (a schedule with no edit)", async () => {
      const t = setup({ hang: true });
      await open(t);
      t.c.schedule({ ...doc, version: 2 });
      expect(t.suggestSignals[0]?.aborted).toBe(false);
    });

    it("is cancelled by a refresh", async () => {
      const t = setup({ hang: true });
      await open(t);
      t.c.refresh([doc]);
      expect(t.suggestSignals[0]?.aborted).toBe(true);
    });

    it("is cancelled when the document closes, and nothing stays registered", async () => {
      const t = setup({ hang: true });
      await open(t);
      t.c.close(doc);
      expect(t.suggestSignals[0]?.aborted).toBe(true);
      await vi.advanceTimersByTimeAsync(10);
      t.c.close(doc);
    });

    it("leaves another document's ask alone", async () => {
      const t = setup({ hang: true });
      await open(t);
      t.c.schedule({ key: "file:///b.txt", version: 1 }, undefined, edit);
      expect(t.suggestSignals[0]?.aborted).toBe(false);
    });

    it("does not cancel a quick fix opened after the edit", async () => {
      const t = setup();
      t.c.schedule(doc, 0);
      await vi.advanceTimersByTimeAsync(10);
      t.c.schedule({ ...doc, version: 2 }, undefined, edit);
      expect((await t.c.fixesFor(doc, 0, "bad"))?.fixes).toEqual([
        { title: 'Change to "fix"', replacement: "fix" },
      ]);
      expect(t.logs).toEqual([]);
    });
  });

  describe("a first answer, then the final one (#447)", () => {
    const edit = [{ start: 1, oldLength: 0, newLength: 1 }];
    const first = async (t: ReturnType<typeof setup>) => {
      t.c.schedule(doc, 0);
      await vi.advanceTimersByTimeAsync(10);
      return t.c.fixesFor(doc, 0, "bad");
    };

    it("returns at the first answer, marked, asking with the times PanGloss advertised", async () => {
      const t = setup({ staged: true, caps: ["check", "suggest"] });
      const r = await first(t);
      expect(r?.stillLooking).toBe(true);
      expect(r?.fixes).toEqual([{ title: 'Change to "fix"', replacement: "fix" }]);
      expect(t.staged.asks).toEqual([{ firstAnswerMs: 1000, timeoutMs: 3000 }]);
    });

    it("answered() waits for the final answer, and a second ask is a new request for PanGloss to answer", async () => {
      const t = setup({ staged: true });
      const r = await first(t);
      let done = false;
      void t.c.answered(doc, 0, "bad").then(() => {
        done = true;
      });
      await vi.advanceTimersByTimeAsync(10);
      expect(done).toBe(false);
      t.finish();
      await vi.advanceTimersByTimeAsync(10);
      expect(done).toBe(true);
      expect(r?.stillLooking).toBe(true);
      // Nothing is waited for once the final answer is in.
      await t.c.answered(doc, 0, "bad");
    });

    it("a word whose final answer came is asked again without a first answer, so the entry does not come back", async () => {
      const t = setup({ staged: true });
      const r = await first(t);
      expect(r?.stillLooking).toBe(true);
      t.finish();
      await t.c.answered(doc, 0, "bad");
      // PanGloss does not keep an answer that stopped at its deadline: the second ask runs again, plain, to its final one.
      const again = await t.c.fixesFor(doc, 0, "bad");
      expect(again?.stillLooking).toBeUndefined();
      expect(again?.fixes.map((x) => x.replacement)).toEqual(["fix", "fix2"]);
      expect(t.suggestOnPartial).toEqual([true, false]);
      // An edit forgets it: the next ask is staged again.
      t.c.schedule({ ...doc, version: 2 }, undefined, edit);
      expect(await t.c.answered(doc, 0, "bad")).toBeUndefined();
    });

    it("an edit cancels the request that is still looking, and answered() then returns", async () => {
      const t = setup({ staged: true });
      await first(t);
      expect(t.suggestSignals[0]?.aborted).toBe(false);
      t.c.schedule({ ...doc, version: 2 }, undefined, edit);
      expect(t.suggestSignals[0]?.aborted).toBe(true);
      await t.c.answered(doc, 0, "bad");
      expect(t.logs).toEqual([]);
    });

    describe("a first answer that arrives after the ask was ended is never shown", () => {
      const ended: [string, (t: ReturnType<typeof setup>, menu: AbortController) => void][] = [
        ["an edit", (t) => t.c.schedule({ ...doc, version: 2 }, undefined, edit)],
        ["the menu being cancelled", (_t, menu) => menu.abort()],
        ["the document closing", (t) => t.c.close(doc)],
      ];
      for (const [name, end] of ended)
        it(`after ${name}`, async () => {
          const t = setup({ staged: true, late: true });
          t.c.schedule(doc, 0);
          await vi.advanceTimersByTimeAsync(10);
          const menu = new AbortController();
          const pending = t.c.fixesFor(doc, 0, "bad", menu.signal);
          await vi.advanceTimersByTimeAsync(10);
          end(t, menu);
          // The first answer comes after the ask was ended, before PanGloss's cancelled reply.
          t.sendPartial();
          const r = await pending;
          expect(r?.stillLooking).toBeUndefined();
          expect(r?.fixes ?? []).toEqual([]);
          await t.c.answered(doc, 0, "bad");
          expect(t.logs).toEqual([]);
        });
    });

    it("the menu's own token ending does not cancel the request that is still looking", async () => {
      const t = setup({ staged: true });
      t.c.schedule(doc, 0);
      await vi.advanceTimersByTimeAsync(10);
      const menu = new AbortController();
      const r = await t.c.fixesFor(doc, 0, "bad", menu.signal);
      expect(r?.stillLooking).toBe(true);
      menu.abort();
      expect(t.suggestSignals[0]?.aborted).toBe(false);
      t.finish();
    });
  });

  it("offers no quick fix when PanGloss lacks suggest", async () => {
    const t = setup({ caps: ["check"] });
    t.c.schedule(doc, 0);
    await vi.advanceTimersByTimeAsync(10);
    expect((await t.c.fixesFor(doc, 0, "bad"))?.fixes).toEqual([]);
  });

  it("surfaces a bad_request from suggest once, as well as logging it (#301)", async () => {
    const t = setup({
      suggestError: { code: "bad_request", message: '"costTable.schemaVersion" is required' },
    });
    t.c.schedule(doc, 0);
    await vi.advanceTimersByTimeAsync(10);
    expect((await t.c.fixesFor(doc, 0, "bad"))?.fixes).toEqual([]);
    await t.c.fixesFor(doc, 0, "bad");
    expect(t.refused).toHaveLength(1);
    expect(t.refused[0]).toContain("costTable.schemaVersion");
    expect(t.logs.filter((l) => l.includes("refused the suggest request"))).toHaveLength(1);
  });

  it("warns once for each distinct message when PanGloss refuses suggest for a long word (#448)", async () => {
    // The 64-character rule is PanGloss's: vern sends the word and PanGloss answers bad_request naming its length.
    const t = setup({
      suggestError: {
        code: "bad_request",
        message:
          '"word" must be one word of at most 64 characters in NFC, without spaces; it has 70',
      },
    });
    t.c.schedule(doc, 0);
    await vi.advanceTimersByTimeAsync(10);
    expect((await t.c.fixesFor(doc, 0, "bad"))?.fixes).toEqual([]);
    expect((await t.c.fixesFor(doc, 0, "bad"))?.fixes).toEqual([]);
    expect(t.refused).toHaveLength(1);
    // The check of the next batch is not affected.
    t.c.schedule({ ...doc, version: 2 }, 0);
    await vi.advanceTimersByTimeAsync(10);
    expect(t.published.at(-1)?.[1].map((f) => f.word)).toEqual(["bad"]);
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

describe("SpellController categories, ignore list and wrong-script", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  const run = async (t: ReturnType<typeof setup>) => {
    t.c.schedule(doc, 0);
    await vi.advanceTimersByTimeAsync(10);
    return t.published.at(-1)?.[1] ?? [];
  };

  it("calls a grammar rejection notRecognized and a dictionary one misspelled", async () => {
    const t = setup({
      words: [word("bad", 0), word("dic", 4)],
      verdict: (w) => ({ status: "misspelled", ...(w === "dic" ? { source: "dictionary" } : {}) }),
    });
    expect((await run(t)).map((f) => f.category)).toEqual(["notRecognized", "misspelled"]);
  });

  it("drops a category set to off and keeps an incomplete word only when asked", async () => {
    const slow = (): CheckVerdict => ({ status: "incomplete", limits: ["timed_out"] });
    expect(await run(setup({ words: [word("x", 0)], verdict: slow }))).toEqual([]);
    const on = setup({
      words: [word("x", 0)],
      verdict: slow,
      settings: { severity: { ...DEFAULT_SEVERITY, incomplete: "hint" } },
    });
    expect((await run(on)).map((f) => f.category)).toEqual(["incomplete"]);
    const off = setup({
      settings: { severity: { ...DEFAULT_SEVERITY, notRecognized: "off" } },
    });
    expect(await run(off)).toEqual([]);
  });

  it("applies the ignore list after the verdict, per language, by NFC form", async () => {
    const t = setup({
      words: [word("bad", 0, "sw"), word("bad", 4, "xx"), word("cafe\u0301", 8)],
      ignore: { sw: ["bad"], "": ["caf\u00e9"] },
    });
    const out = await run(t);
    expect(out.map((f) => [f.word, f.lang])).toEqual([["bad", "xx"]]);
    expect(t.calls.check).toBe(3);
  });

  it("offers the verdict's fix for a wrong-script word without asking suggest, and lists fix-all", async () => {
    const fix = {
      word: "kitabu",
      changes: [{ at: 3, from: "\u0430", to: "a", fromScript: "Cyrl", toScript: "Latn" }],
    };
    const t = setup({
      words: [word("kit\u0430bu", 0), word("bad", 8)],
      verdict: (w) => (w === "bad" ? { status: "misspelled" } : { status: "wrong-script", fix }),
    });
    await run(t);
    const r = await t.c.fixesFor(doc, 0, "kit\u0430bu");
    expect(r?.fixes).toEqual([
      { title: 'Change to "kitabu" (Cyrillic \u0430 to Latin a)', replacement: "kitabu" },
    ]);
    expect(t.calls.suggest).toBe(0);
    expect(t.c.scriptFixes(doc)).toEqual([
      { start: 0, end: 6, word: "kit\u0430bu", replacement: "kitabu" },
    ]);
  });

  it("ignoring a word also covers its capitalised form (written-then-lower)", async () => {
    const t = setup({ words: [word("Bad", 0), word("bad", 4)], ignore: { "": ["bad"] } });
    expect(await run(t)).toEqual([]);
  });
});

describe("SpellController sources", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  const run = async (t: ReturnType<typeof setup>) => {
    t.c.schedule(doc);
    await vi.advanceTimersByTimeAsync(600);
  };
  const mixed = [word("bad", 0, "sw"), word("wrong", 4, "en"), word("ok", 10, "en")];

  it("checks a dictionary language only when PanGloss advertises dictionaries", async () => {
    const t = setup({
      words: mixed,
      ready: ["check", "dictionaries"],
      sourceOf: (l) => (l === "en" ? "dictionary" : "grammar"),
    });
    await run(t);
    expect(t.published[0]?.[1].map((f) => f.word)).toEqual(["bad", "wrong"]);
    expect(t.calls.check).toBe(2);
    expect(t.logs).toEqual([]);
  });

  it("leaves a dictionary language unchecked with one quiet line when it does not (capability absent)", async () => {
    const t = setup({
      words: mixed,
      ready: ["check"],
      sourceOf: (l) => (l === "en" ? "dictionary" : "grammar"),
    });
    await run(t);
    t.c.schedule(doc);
    await vi.advanceTimersByTimeAsync(600);
    expect(t.published.at(-1)?.[1].map((f) => f.word)).toEqual(["bad"]);
    expect(t.calls.check).toBe(2);
    expect(t.logs.filter((l) => l.includes("dictionary"))).toHaveLength(1);
    expect(t.logs[0]).toContain("#914");
  });

  it("drops off and sourceless languages, saying the sourceless one once", async () => {
    const t = setup({
      words: mixed,
      ready: ["check", "dictionaries"],
      sourceOf: (l) => (l === "en" ? "unchecked" : l === "sw" ? "off" : "grammar"),
    });
    await run(t);
    expect(t.published[0]?.[1]).toEqual([]);
    expect(t.calls.check).toBe(0);
    expect(t.logs).toHaveLength(1);
    expect(t.logs[0]).toContain("no spelling source");
  });
});

describe("SpellController words in a language with no grammar (owner 2026-12-09 Q4)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  const run = async (t: ReturnType<typeof setup>) => {
    t.c.schedule(doc);
    await vi.advanceTimersByTimeAsync(600);
  };
  const noGrammar = (hasGrammar: boolean) => (hasGrammar ? "grammar" : "unchecked");
  const mixedDoc = [word("bad", 0, "sw"), word("wrong", 4, "en", true), word("ok", 10, "en", true)];

  it("checks it with an installed dictionary and the project's grammar words alongside", async () => {
    const t = setup({
      words: mixedDoc,
      ready: ["check", "dictionaries"],
      sourceOf: (_l, g) => (g ? "grammar" : "dictionary"),
    });
    await run(t);
    expect(t.published[0]?.[1].map((f) => f.word)).toEqual(["bad", "wrong"]);
    expect(t.logs).toEqual([]);
  });

  it("offers the pinned dictionary once per run, quietly leaving the words unchecked", async () => {
    const offered: string[] = [];
    const t = setup({
      words: mixedDoc,
      ready: ["check"],
      flag: true,
      sourceOf: (_l, g) => noGrammar(g),
      offer: (l) => {
        offered.push(l);
        return true;
      },
    });
    await run(t);
    expect(t.published[0]?.[1].map((f) => f.word)).toEqual(["bad"]);
    expect(offered).toEqual(["en", "en"]);
    expect(t.logs).toEqual([]);
  });

  it("says once, and offers nothing, for a language with no dictionary to offer", async () => {
    const t = setup({
      words: mixedDoc,
      ready: ["check"],
      flag: true,
      sourceOf: (_l, g) => noGrammar(g),
      offer: () => false,
    });
    await run(t);
    await run(t);
    expect(t.logs.filter((l) => l.includes("no spelling source"))).toHaveLength(1);
  });

  it("is dormant without dictionary support: nothing checked, nothing offered, one line per language", async () => {
    const offered: string[] = [];
    const t = setup({
      words: mixedDoc,
      ready: ["check"],
      flag: false,
      sourceOf: (_l, g) => noGrammar(g),
      offer: (l) => {
        offered.push(l);
        return true;
      },
    });
    await run(t);
    await run(t);
    expect(offered).toEqual([]);
    expect(t.published.at(-1)?.[1].map((f) => f.word)).toEqual(["bad"]);
    expect(t.logs.filter((l) => l.includes("#914"))).toHaveLength(1);
  });

  it("a language set to off stays silent", async () => {
    const t = setup({
      words: mixedDoc,
      ready: ["check", "dictionaries"],
      flag: true,
      sourceOf: (_l, g) => (g ? "grammar" : "off"),
    });
    await run(t);
    expect(t.published[0]?.[1].map((f) => f.word)).toEqual(["bad"]);
    expect(t.logs).toEqual([]);
  });
});

describe("SpellController suggestions in language order (O24)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  const order = ["swh", "en", "fr"];
  const grammarOrDict = (l: string | undefined, g: boolean): SpellSource =>
    g ? "grammar" : l === "fr" ? "unchecked" : "dictionary";

  it("asks suggest for the span's languages in their order, leaving out one with no source", async () => {
    const t = setup({
      words: [word("bad", 0, "swh", undefined, order)],
      ready: ["check", "suggest", "dictionaries"],
      sourceOf: grammarOrDict,
    });
    t.c.schedule(doc, 0);
    await vi.advanceTimersByTimeAsync(10);
    await t.c.fixesFor(doc, 0, "bad");
    expect(t.suggestLanguages).toEqual([["swh", "en"]]);
  });

  it("sends check and suggest the same filtered set: a language turned off is left out of both (#180)", async () => {
    const t = setup({
      words: [word("bad", 0, "swh", undefined, ["swh", "en"])],
      ready: ["check", "suggest", "dictionaries"],
      sourceOf: (l, g) => (g ? "grammar" : l === "en" ? "off" : "dictionary"),
    });
    t.c.schedule(doc, 0);
    await vi.advanceTimersByTimeAsync(10);
    await t.c.fixesFor(doc, 0, "bad");
    expect(t.checkLanguages).toEqual([["swh"]]);
    expect(t.suggestLanguages).toEqual([["swh"]]);
  });

  it("sends check the same ordered set as suggest when every language has a source (#180)", async () => {
    const t = setup({
      words: [word("bad", 0, "swh", undefined, ["en", "swh"])],
      ready: ["check", "suggest", "dictionaries"],
      sourceOf: grammarOrDict,
    });
    t.c.schedule(doc, 0);
    await vi.advanceTimersByTimeAsync(10);
    await t.c.fixesFor(doc, 0, "bad");
    expect(t.checkLanguages).toEqual([["en", "swh"]]);
    expect(t.suggestLanguages).toEqual(t.checkLanguages);
  });

  it("keeps the vernacular language first when the span lists a national language before it", async () => {
    const t = setup({
      words: [word("bad", 0, "swh", undefined, ["en", "swh"])],
      ready: ["check", "suggest", "dictionaries"],
      sourceOf: grammarOrDict,
    });
    t.c.schedule(doc, 0);
    await vi.advanceTimersByTimeAsync(10);
    await t.c.fixesFor(doc, 0, "bad");
    expect(t.suggestLanguages).toEqual([["en", "swh"]]);
  });

  it("asks only the word's language when PanGloss takes no dictionaries", async () => {
    const t = setup({
      words: [word("bad", 0, "swh", undefined, order)],
      ready: ["check", "suggest"],
      sourceOf: grammarOrDict,
    });
    t.c.schedule(doc, 0);
    await vi.advanceTimersByTimeAsync(10);
    await t.c.fixesFor(doc, 0, "bad");
    expect(t.suggestLanguages).toEqual([["swh"]]);
  });
});

describe("SpellController guess banner (L7)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("says once that findings are relative to guessing when the project guesses", async () => {
    const t = setup({ guessing: true });
    t.c.schedule(doc, 0);
    await vi.advanceTimersByTimeAsync(10);
    t.c.schedule(doc, 0);
    await vi.advanceTimersByTimeAsync(10);
    expect(t.banners).toHaveLength(1);
    expect(t.banners[0]).toMatch(/guess/i);
  });

  it("says nothing when guessing is off", async () => {
    const t = setup({ guessing: false });
    t.c.schedule(doc, 0);
    await vi.advanceTimersByTimeAsync(10);
    expect(t.banners).toEqual([]);
  });
});

describe("SpellController pre-screen (#234)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("never asks PanGloss for words with no letter in the language's script, and keeps a look-alike mix", async () => {
    const t = setup({
      words: [
        word("\u0b85\u0b85", 0, "ta"),
        word("hello", 5, "ta"),
        word("user_id", 11, "ta"),
        word("2024", 19, "ta"),
        // Latin a inside Tamil letters: a wrong-script look-alike, which PanGloss reports.
        word("\u0b85a\u0b85", 24, "ta"),
      ],
      verdict: () => ({ status: "accepted", language: "ta" }),
    });
    t.c.schedule(doc);
    await vi.advanceTimersByTimeAsync(600);
    expect(t.asked.sort()).toEqual(["\u0b85\u0b85", "\u0b85a\u0b85"].sort());
    // Words never asked are not unknown either.
    expect(t.shares[0]?.[1]?.unknown).toBe(0);
  });

  it("does not flag a word wholly in another script (kept until PanGloss says a word is another language: BLOCKED-PANGLOSS on #448)", async () => {
    const t = setup({
      words: [
        // A Cyrillic look-alike of a Latin word, typed entirely in Cyrillic, in a Latin project.
        word("\u043e\u0440", 0, "sw"),
        // Latin transliteration in a Tamil project.
        word("sellvaal", 4, "ta"),
        word("kitabu", 13, "sw"),
      ],
    });
    t.c.schedule(doc);
    await vi.advanceTimersByTimeAsync(600);
    expect(t.asked).toEqual(["kitabu"]);
    expect(t.shares[0]?.[1]?.unknown).toBe(1);
  });

  it("with no known script drops only the words that have no letter", async () => {
    const t = setup({ words: [word("hello", 0), word("2024", 6), word("___", 11)] });
    t.c.schedule(doc);
    await vi.advanceTimersByTimeAsync(600);
    expect(t.asked).toEqual(["hello"]);
  });
});

describe("SpellController language share (O30)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const ofLanguage = (w: string): CheckVerdict => ({
    status: w === "bad" ? "misspelled" : "accepted",
    language: w.startsWith("en") ? "en" : "swh",
  });

  it("publishes the accepted word characters per deciding language, once after a burst of edits", async () => {
    const t = setup({
      words: [word("kitabu", 0), word("kitabu", 7), word("english", 14), word("bad", 22)],
      verdict: (w) => ofLanguage(w === "english" ? "en" : w),
    });
    for (let i = 0; i < 5; i++) {
      t.c.schedule(doc);
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(t.shares).toEqual([]);
    await vi.advanceTimersByTimeAsync(500);
    expect(t.shares).toHaveLength(1);
    const [key, share] = t.shares[0] ?? [];
    const counts = share?.counts;
    expect(share?.complete).toBe(true);
    expect(key).toBe(doc.key);
    // Each occurrence counts, so a repeated word weighs twice; a misspelled word counts for no language.
    expect([...(counts ?? [])].sort((a, b) => a.language.localeCompare(b.language))).toEqual([
      { language: "en", chars: 7, words: 1 },
      { language: "swh", chars: 12, words: 2 },
    ]);
  });

  it("credits the second language of a [swh, en] span when PanGloss decides it there (#180)", async () => {
    const t = setup({
      words: [
        word("kitabu", 0, "swh", undefined, ["swh", "en"]),
        word("english", 7, "swh", undefined, ["swh", "en"]),
      ],
      verdict: (w) => ofLanguage(w === "english" ? "en" : w),
    });
    t.c.schedule(doc);
    await vi.advanceTimersByTimeAsync(600);
    expect(t.checkLanguages).toEqual([["swh", "en"]]);
    const counts = [...(t.shares[0]?.[1]?.counts ?? [])];
    expect(counts.sort((a, b) => a.language.localeCompare(b.language))).toEqual([
      { language: "en", chars: 7, words: 1 },
      { language: "swh", chars: 6, words: 1 },
    ]);
  });

  it("publishes an empty count when nothing was accepted, so the host can say it assumed a language", async () => {
    const t = setup({ words: [word("bad", 0)] });
    t.c.schedule(doc);
    await vi.advanceTimersByTimeAsync(600);
    expect(t.shares).toEqual([[doc.key, { counts: [], unknown: 1, complete: true }]]);
  });

  it("counts the words not known beside the accepted ones, an ignored word in neither (#230)", async () => {
    const t = setup({
      words: [word("kitabu", 0), word("bad", 7), word("bad", 11), word("zzz", 15)],
      verdict: (w) => ({ status: w === "kitabu" ? "accepted" : "misspelled", language: "swh" }),
      ignore: { "": ["zzz"] },
    });
    t.c.schedule(doc);
    await vi.advanceTimersByTimeAsync(600);
    expect(t.shares[0]?.[1]?.unknown).toBe(2);
    expect(t.shares[0]?.[1]?.counts).toEqual([{ language: "swh", chars: 6, words: 1 }]);
  });

  it("takes the checked language when the verdict names none", async () => {
    const t = setup({ words: [word("ok", 0, "swh")] });
    t.c.schedule(doc);
    await vi.advanceTimersByTimeAsync(600);
    expect(t.shares[0]?.[1]?.counts).toEqual([{ language: "swh", chars: 2, words: 1 }]);
  });

  it("publishes no share for a run a newer edit superseded", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const d: Doc = { key: "file:///b.txt", version: 1 };
    const t = setup({ gate });
    t.c.schedule(d);
    await vi.advanceTimersByTimeAsync(600);
    d.version = 2;
    release();
    await vi.advanceTimersByTimeAsync(10);
    expect(t.shares).toEqual([]);
  });

  it("publishes no share, not an empty one, from a PanGloss that lacks check", async () => {
    const t = setup({ caps: ["suggest"] });
    t.c.schedule(doc);
    await vi.advanceTimersByTimeAsync(600);
    expect(t.shares).toEqual([[doc.key, undefined]]);
  });

  it("says a run that covers part of the document is not complete", async () => {
    const t = setup({ covers: false });
    t.c.schedule(doc);
    await vi.advanceTimersByTimeAsync(600);
    expect(t.shares[0]?.[1]).toMatchObject({ complete: false });
  });

  it("publishes no share for a document with no words", async () => {
    const t = setup({ words: [] });
    t.c.schedule(doc);
    await vi.advanceTimersByTimeAsync(600);
    expect(t.shares).toEqual([[doc.key, undefined]]);
  });
});
