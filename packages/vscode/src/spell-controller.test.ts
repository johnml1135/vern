import type {
  CheckOptions,
  CheckReply,
  CheckVerdict,
  EngineState,
  PanGlossEngine,
  Result,
  RoutedWord,
  SuggestOutcome,
} from "@vern/engine";
import { EnginePool, SpellEngine, type SpellSource } from "@vern/engine";
import { type Block, type BlockOutline, type Oversize, stringSource } from "@vern/extract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SEVERITY, type SpellFinding } from "./spell-checker.ts";
import {
  type AcceptedShare,
  LARGE_FILE_CHARS,
  LARGE_FILE_LINES,
  type OversizeDiagnostic,
  type PreparedSpellDoc,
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

interface BlockSpec {
  key: string;
  start: number;
  end: number;
  words: RoutedWord[];
  oversize?: Oversize;
}

function makeOutline(blocks: BlockSpec[], length: number): BlockOutline {
  const list: Block[] = blocks.map((b) => ({
    start: b.start,
    end: b.end,
    key: b.key,
    ...(b.oversize ? { oversize: b.oversize } : {}),
    definitions: [],
    openDivs: [],
  }));
  return {
    format: { kind: "plain" },
    length,
    blocks: list,
    frontMatterEnd: 0,
    indexAt: (o) => list.findIndex((b) => o >= b.start && o <= b.end),
  };
}

function setup(
  opts: {
    caps?: string[];
    settings?: Partial<SpellSettings>;
    words?: RoutedWord[];
    /** Custom `prepare` builder per doc, for multi-block / memo / degradation tests. */
    prepare?: (doc: Doc, signal: AbortSignal) => Promise<PreparedSpellDoc | undefined>;
    /** Holds `prepare` until released, so a test can act mid-run. */
    gate?: Promise<void>;
    activeKey?: () => string | undefined;
    /**
     * What PanGloss's word lists answer, per language ("" = the session language): a listed word is `ignored` or
     * `accepted` (both `source: "wordlist"`), written or lower case, before any `verdict`.
     */
    lists?: Record<string, { accepted?: string[]; ignored?: string[] }>;
    verdict?: (w: string) => CheckVerdict;
    /** Optional `inputsStamp` emitted on `state` and `checkStamped`. */
    stamp?: () => string | undefined;
    /** Return a fresh `SpellEngine` wrapper per `spellOf` call (to test listener cleanup). */
    freshSpell?: boolean;
    sourceOf?: (lang: string | undefined, hasGrammar: boolean, project: string) => SpellSource;
    /** Offers made for a dictionary-only language; returns whether there was anything to offer. */
    offer?: (lang: string) => boolean;
    /** The binary takes `serve --dictionary` (known before any pack is loaded). */
    flag?: boolean;
    /** The `ready` capabilities of the engine's state (default: not ready). */
    ready?: string[];
    /** The project guesses roots (the `vern.pangloss.guess` setting is on). */
    guessing?: boolean;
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
  const checkLanes: (string | undefined)[] = [];
  const asked: string[] = [];
  const banners: string[] = [];
  const refused: string[] = [];
  const signals: AbortSignal[] = [];
  const suggestSignals: AbortSignal[] = [];
  const largeFileNotices: string[] = [];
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
  const published: [string, SpellFinding[], OversizeDiagnostic[] | undefined][] = [];
  const cleared: string[] = [];
  const shares: [string, AcceptedShare | undefined][] = [];
  const logs: string[] = [];
  const state = { enabled: true, eligible: true };
  const listeners = new Set<(s: unknown) => void>();
  const makeEngineState = () => {
    const s = opts.stamp?.();
    if (opts.staged) {
      return {
        kind: "ready",
        project: "/p",
        loadMs: 1,
        capabilities: [...caps, "screen"],
        suggestStaging: { firstAnswerMs: 1000, timeoutMs: 3000 },
        ...(s !== undefined ? { inputsStamp: s } : {}),
      };
    }
    if (opts.ready || s !== undefined) {
      return {
        kind: "ready",
        project: "/p",
        loadMs: 1,
        capabilities: opts.ready ?? caps,
        ...(s !== undefined ? { inputsStamp: s } : {}),
      };
    }
    return { kind: "idle" };
  };
  const engine = {
    get state() {
      return makeEngineState();
    },
    onStateChange: (fn: (s: unknown) => void) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    fireStateChange: () => {
      const st = makeEngineState();
      for (const fn of listeners) fn(st);
    },
    check: async (
      words: string[],
      o?: CheckOptions,
    ): Promise<
      { ok: true; value: CheckVerdict[] } | { ok: false; error: { code: string; message: string } }
    > => {
      const r = await engine.checkStamped(words, o);
      return r.ok ? { ok: true, value: r.value.verdicts } : r;
    },
    checkStamped: async (words: string[], o?: CheckOptions): Promise<Result<CheckReply>> => {
      calls.check++;
      asked.push(...words);
      checkLanguages.push(o?.languages);
      checkLanes.push(o?.lane);
      if (!caps.includes("check"))
        return { ok: false as const, error: { code: "unsupported_op", message: "no" } };
      const s = opts.stamp?.();
      const listed = (w: string): CheckVerdict | undefined => {
        const l = opts.lists?.[o?.languages?.[0] ?? ""];
        const forms = [w, w.toLowerCase()].map((f) => f.normalize("NFC"));
        if (forms.some((f) => l?.ignored?.includes(f)))
          return { status: "ignored", source: "wordlist" };
        if (forms.some((f) => l?.accepted?.includes(f)))
          return { status: "accepted", source: "wordlist" };
        return undefined;
      };
      return {
        ok: true as const,
        value: {
          verdicts: words.map(
            (w) =>
              listed(w) ??
              opts.verdict?.(w) ??
              ({ status: w === "ok" ? "accepted" : "misspelled" } as CheckVerdict),
          ),
          ...(s !== undefined ? { inputsStamp: s } : {}),
        },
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
  } as unknown as PanGlossEngine & {
    fireStateChange(): void;
    checkStamped(words: string[], o?: CheckOptions): Promise<Result<CheckReply>>;
  };
  const spell = new SpellEngine(engine);
  const c = new SpellController<Doc>({
    settings: () => ({
      enabled: state.enabled,
      severity: DEFAULT_SEVERITY,
      debounceMs: 500,
      ...opts.settings,
    }),
    eligible: () => state.eligible,
    ...(opts.activeKey ? { activeKey: opts.activeKey } : {}),
    prepare: async (d, signal) => {
      calls.words++;
      signals.push(signal);
      await opts.gate;
      if (signal.aborted) return undefined;
      if (opts.prepare) return opts.prepare(d, signal);
      const list = opts.words ?? [word("bad", 0), word("ok", 4)];
      const end = Math.max(20, ...list.map((w) => w.end));
      const source = stringSource(" ".repeat(end));
      return {
        source,
        outline: makeOutline([{ key: "b0", start: 0, end, words: list }], end),
        headText: "",
        routingKey: "test",
        caretBlocks: [0],
        visibleBlocks: [0],
        hasEditors: true,
        isActive: true,
        readBlockWords: async () => ({
          ok: true,
          value: {
            words: list,
            unrouted: {
              unrouted: 0,
              unroutedLanguages: [],
              noLanguageWords: 0,
              dictionaryTags: [],
            },
          },
        }),
      };
    },
    ...(opts.sourceOf
      ? {
          sourceOf: (p: string, l: string | undefined, g: boolean) =>
            opts.sourceOf?.(l, g, p) ?? "grammar",
        }
      : {}),
    ...(opts.offer ? { offerDictionary: opts.offer } : {}),
    ...(opts.guessing !== undefined
      ? { guessing: () => opts.guessing === true, banner: (m: string) => banners.push(m) }
      : {}),
    dictionaryFlag: async () => opts.flag === true,
    suggestRefused: (m: string) => refused.push(m),
    spellOf: async () => (opts.freshSpell ? new SpellEngine(engine) : spell),
    publish: (d, f, o) => published.push([d.key, [...f], o ? [...o] : undefined]),
    clear: (d) => cleared.push(d.key),
    accepted: (d, share) => void shares.push([d.key, share]),
    onLargeFile: (d) => largeFileNotices.push(d.key),
    log: (l) => logs.push(l),
  });
  return {
    c,
    engine,
    listeners,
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
    checkLanes,
    asked,
    banners,
    refused,
    largeFileNotices,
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

  it("a changed word list is a new inputsStamp: the memo is dropped, the old marks stay until the new answers arrive, and an ignored word is then unmarked", async () => {
    const lists: NonNullable<Parameters<typeof setup>[0]>["lists"] = {};
    let stamp = "1".repeat(64);
    const t = setup({ lists, stamp: () => stamp });
    t.c.schedule(doc, 0);
    await vi.advanceTimersByTimeAsync(10);
    expect(t.calls.check).toBe(1);
    expect(t.c.findings(doc.key).map((f) => f.word)).toEqual(["bad"]);
    const shown = t.published.length;

    // PanGloss took `wordLists`: its stamp moves.
    lists[""] = { ignored: ["bad"] };
    stamp = "2".repeat(64);
    t.engine.fireStateChange();
    expect(t.c.findings(doc.key).map((f) => f.word)).toEqual(["bad"]);
    expect(t.published).toHaveLength(shown);
    await vi.advanceTimersByTimeAsync(10);
    expect(t.calls.check).toBe(2);
    expect(t.c.findings(doc.key)).toEqual([]);
  });

  it("a new inputsStamp rechecks a document whose only block was not memoized (an incomplete verdict)", async () => {
    let stamp = "1".repeat(64);
    let status: CheckVerdict["status"] = "incomplete";
    const t = setup({
      words: [word("123", 0)],
      stamp: () => stamp,
      verdict: () =>
        status === "incomplete" ? { status, limits: ["invalid_shape"] } : { status: "ignored" },
    });
    t.c.schedule(doc, 0);
    await vi.advanceTimersByTimeAsync(10);
    expect(t.c.findings(doc.key).map((f) => f.word)).toEqual(["123"]);

    // The text policy that had numbers checked is gone.
    status = "ignored";
    stamp = "2".repeat(64);
    t.engine.fireStateChange();
    await vi.advanceTimersByTimeAsync(10);
    expect(t.c.findings(doc.key)).toEqual([]);
  });

  it("a policy changed while the engine was away clears the mark once it is ready with a new stamp", async () => {
    let stamp: string | undefined = "1".repeat(64);
    let status: CheckVerdict["status"] = "incomplete";
    const t = setup({
      words: [word("123", 0)],
      stamp: () => stamp,
      verdict: () =>
        status === "incomplete" ? { status, limits: ["invalid_shape"] } : { status: "ignored" },
    });
    t.c.schedule(doc, 0);
    await vi.advanceTimersByTimeAsync(10);

    stamp = undefined;
    t.engine.fireStateChange();
    await vi.advanceTimersByTimeAsync(10);
    expect(t.calls.check).toBe(1);
    expect(t.c.findings(doc.key).map((f) => f.word)).toEqual(["123"]);

    status = "ignored";
    stamp = "2".repeat(64);
    t.engine.fireStateChange();
    await vi.advanceTimersByTimeAsync(10);
    expect(t.c.findings(doc.key)).toEqual([]);
  });

  // An `incomplete` block is drawn and not memoized; a `misspelled` one is memoized. Neither may restart a serve
  // for as long as the document is open.
  it.each(["incomplete", "misspelled"] as const)(
    "a serve that stops starting after a %s mark is not restarted by its own failures",
    async (status) => {
      let broken = false;
      let starts = 0;
      const stamp = "1".repeat(64);
      const create = (): PanGlossEngine => {
        const listeners = new Set<(s: EngineState) => void>();
        let state: EngineState = { kind: "idle" };
        const set = (s: EngineState) => {
          state = s;
          for (const l of listeners) l(s);
        };
        return {
          get state() {
            return state;
          },
          onStateChange: (l: (s: EngineState) => void) => {
            listeners.add(l);
            return () => listeners.delete(l);
          },
          loadProject: async () => {
            starts++;
            set({ kind: "loading", project: "/p" });
            await new Promise((r) => setTimeout(r, 20));
            if (broken) {
              const error = { code: "crash", message: "boom" };
              set({ kind: "error", project: "/p", error } as EngineState);
              return { ok: false, error };
            }
            set({
              kind: "ready",
              project: "/p",
              loadMs: 1,
              inputsStamp: stamp,
              capabilities: ["check"],
            } as EngineState);
            return { ok: true, value: undefined };
          },
          checkStamped: async (words: string[]) => ({
            ok: true,
            value: {
              verdicts: words.map(() => ({ status, limits: ["invalid_shape"] })),
              inputsStamp: stamp,
            },
          }),
          dispose: async () => set({ kind: "idle" }),
        } as unknown as PanGlossEngine;
      };
      const pool = new EnginePool({ create, maxLoaded: 2, idleMs: 100_000 });
      const engine = pool.engine("/p");
      let spell: SpellEngine | undefined;
      const c = new SpellController<Doc>({
        settings: () => ({ enabled: true, debounceMs: 5, severity: DEFAULT_SEVERITY }),
        eligible: () => true,
        spellOf: async () => {
          if (!(await engine.loadProject("/p")).ok) return undefined;
          spell ??= new SpellEngine(engine, { maxSuggestions: 3 });
          return spell;
        },
        prepare: async () => ({
          source: stringSource("123"),
          outline: makeOutline([{ key: "k", start: 0, end: 3, words: [] }], 3),
          headText: "",
          routingKey: "",
          caretBlocks: [],
          visibleBlocks: [],
          hasEditors: false,
          isActive: false,
          readBlockWords: async () => ({
            ok: true,
            value: {
              words: [word("123", 0)],
              unrouted: {
                unrouted: 0,
                unroutedLanguages: [],
                noLanguageWords: 0,
                dictionaryTags: [],
              },
            },
          }),
        }),
        publish: () => {},
        clear: () => {},
        log: () => {},
      });
      c.schedule(doc, 0);
      await vi.advanceTimersByTimeAsync(200);
      expect(c.findings(doc.key)).toHaveLength(1);

      broken = true;
      let before = starts;
      await pool.release("/p");
      await vi.advanceTimersByTimeAsync(1500);
      expect(starts - before).toBeLessThanOrEqual(2);

      // Each later run (an edit) asks for the serve again and no more than that.
      for (let i = 0; i < 3; i++) {
        before = starts;
        c.schedule(doc, 0);
        await vi.advanceTimersByTimeAsync(1500);
        expect(starts - before).toBeLessThanOrEqual(2);
      }
      c.dispose();
      await pool.dispose();
    },
  );

  it("nothing redraws a list by itself: redraw only draws the held findings again, with no check", async () => {
    const t = setup();
    t.c.schedule(doc, 0);
    await vi.advanceTimersByTimeAsync(10);
    const shown = t.published.length;
    await t.c.redraw([doc]);
    expect(t.published).toHaveLength(shown + 1);
    expect(t.calls.check).toBe(1);
  });

  it("a run cancelled by a new debounce does not hold back the other documents for good (#583)", async () => {
    let release = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const t = setup({ gate, activeKey: () => doc.key });
    t.c.schedule(doc, 0);
    await vi.advanceTimersByTimeAsync(10);
    t.c.resetRunners();
    release();
    const other: Doc = { key: "file:///b.txt", version: 1 };
    t.c.schedule(other, 0);
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.c.findings(other.key)).toHaveLength(1);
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
      t.c.schedule({ ...doc, version: 2 }, undefined, true);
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
      t.c.schedule({ key: "file:///b.txt", version: 1 }, undefined, true);
      expect(t.suggestSignals[0]?.aborted).toBe(false);
    });

    it("does not cancel a quick fix opened after the edit", async () => {
      const t = setup();
      t.c.schedule(doc, 0);
      await vi.advanceTimersByTimeAsync(10);
      t.c.schedule({ ...doc, version: 2 }, undefined, true);
      expect((await t.c.fixesFor(doc, 0, "bad"))?.fixes).toEqual([
        { title: 'Change to "fix"', replacement: "fix" },
      ]);
      expect(t.logs).toEqual([]);
    });
  });

  describe("a first answer, then the final one (#447)", () => {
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
      t.c.schedule({ ...doc, version: 2 }, undefined, true);
      expect(await t.c.answered(doc, 0, "bad")).toBeUndefined();
    });

    it("an edit cancels the request that is still looking, and answered() then returns", async () => {
      const t = setup({ staged: true });
      await first(t);
      expect(t.suggestSignals[0]?.aborted).toBe(false);
      t.c.schedule({ ...doc, version: 2 }, undefined, true);
      expect(t.suggestSignals[0]?.aborted).toBe(true);
      await t.c.answered(doc, 0, "bad");
      expect(t.logs).toEqual([]);
    });

    describe("a first answer that arrives after the ask was ended is never shown", () => {
      const ended: [string, (t: ReturnType<typeof setup>, menu: AbortController) => void][] = [
        ["an edit", (t) => t.c.schedule({ ...doc, version: 2 }, undefined, true)],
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

describe("SpellController categories, word lists and wrong-script", () => {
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

  it("draws nothing for an `ignored` verdict (a word list), per language, and counts it as neither known nor unknown", async () => {
    const t = setup({
      words: [word("bad", 0, "sw"), word("bad", 4, "xx"), word("cafe\u0301", 8)],
      lists: { sw: { ignored: ["bad"] }, "": { ignored: ["caf\u00e9"] } },
    });
    const out = await run(t);
    expect(out.map((f) => [f.word, f.lang])).toEqual([["bad", "xx"]]);
    expect(t.calls.check).toBe(3);
    expect(t.shares.at(-1)?.[1]).toMatchObject({ unknown: 1, counts: [] });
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

  it("draws nothing for a capitalised form of a listed word (PanGloss reads written, then lower case)", async () => {
    const t = setup({
      words: [word("Bad", 0), word("bad", 4)],
      lists: { "": { ignored: ["bad"] } },
    });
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

  it.each([true, false])(
    "offers no dictionary and says nothing for a span that is only a number (dictionary support: %s)",
    async (flag) => {
      const offered: string[] = [];
      const t = setup({
        words: [word("1998", 0, "en", true), word("12", 5, "fr", true)],
        ready: ["check"],
        flag,
        sourceOf: (_l, g) => noGrammar(g),
        offer: (l) => {
          offered.push(l);
          return true;
        },
      });
      await run(t);
      expect(offered).toEqual([]);
      expect(t.logs).toEqual([]);
      expect(t.asked).toEqual([]);
    },
  );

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

  it("asks PanGloss about every grammar word, in any script or with no letter at all", async () => {
    const t = setup({
      words: [
        word("\u0b85\u0b85", 0, "ta"),
        word("hello", 5, "ta"),
        word("user_id", 11, "ta"),
        word("2024", 19, "ta"),
        word("___", 24, "ta"),
        // Latin a inside Tamil letters: a wrong-script look-alike, which PanGloss reports.
        word("\u0b85a\u0b85", 28, "ta"),
      ],
      verdict: () => ({ status: "accepted", language: "ta" }),
    });
    t.c.schedule(doc);
    await vi.advanceTimersByTimeAsync(600);
    expect(t.asked.sort()).toEqual(
      ["\u0b85\u0b85", "hello", "user_id", "2024", "___", "\u0b85a\u0b85"].sort(),
    );
    expect(t.shares[0]?.[1]?.unknown).toBe(0);
  });

  it("draws nothing for a number PanGloss ignores by policy, and does not count it unknown", async () => {
    const t = setup({
      words: [word("123", 0, "ta")],
      verdict: () => ({ status: "ignored" }),
    });
    t.c.schedule(doc);
    await vi.advanceTimersByTimeAsync(600);
    expect(t.asked).toEqual(["123"]);
    expect(t.published.at(-1)?.[1]).toEqual([]);
    expect(t.shares[0]?.[1]?.unknown).toBe(0);
  });

  it("marks a number PanGloss rejects, as with no_letter = false in the text policy", async () => {
    const t = setup({
      words: [word("123", 0, "ta")],
      verdict: () => ({ status: "incomplete", limits: ["invalid_shape"] }),
    });
    t.c.schedule(doc);
    await vi.advanceTimersByTimeAsync(600);
    expect(t.published.at(-1)?.[1].map((f) => f.word)).toEqual(["123"]);
  });

  it("draws nothing for a word PanGloss calls other-script, and does not count it unknown", async () => {
    const t = setup({
      words: [
        word("sellvaal", 0, "ta"),
        // Cyrillic with no Latin look-alike for every letter, in a Latin project.
        word("\u043f\u0440\u0438\u0432\u0435\u0442", 9, "sw"),
        word("kitabu", 16, "sw"),
      ],
      verdict: (w) => (w === "kitabu" ? { status: "misspelled" } : { status: "other-script" }),
    });
    t.c.schedule(doc);
    await vi.advanceTimersByTimeAsync(600);
    expect(t.asked.sort()).toEqual(
      ["kitabu", "sellvaal", "\u043f\u0440\u0438\u0432\u0435\u0442"].sort(),
    );
    expect(t.published.at(-1)?.[1].map((f) => f.word)).toEqual(["kitabu"]);
    expect(t.shares[0]?.[1]?.unknown).toBe(1);
  });

  it("surfaces a whole-word look-alike (Cyrillic \u0440\u0435\u0440\u043e in a Latin grammar) as wrong-script with its fix", async () => {
    const fix = {
      word: "pepo",
      changes: [
        { at: 0, from: "\u0440", to: "p", fromScript: "Cyrl", toScript: "Latn" },
        { at: 1, from: "\u0435", to: "e", fromScript: "Cyrl", toScript: "Latn" },
        { at: 2, from: "\u0440", to: "p", fromScript: "Cyrl", toScript: "Latn" },
        { at: 3, from: "\u043e", to: "o", fromScript: "Cyrl", toScript: "Latn" },
      ],
    };
    const t = setup({
      words: [word("\u0440\u0435\u0440\u043e", 0, "sw")],
      verdict: () => ({ status: "wrong-script", fix }),
    });
    t.c.schedule(doc);
    await vi.advanceTimersByTimeAsync(600);
    expect(t.asked).toEqual(["\u0440\u0435\u0440\u043e"]);
    expect(t.c.scriptFixes(doc)).toEqual([
      { start: 0, end: 4, word: "\u0440\u0435\u0440\u043e", replacement: "pepo" },
    ]);
  });

  it("asks PanGloss about a word in another script, dictionary words too: its `check` says other-script (#524)", async () => {
    const t = setup({
      words: [
        word("\u043f\u0440\u0438\u0432\u0435\u0442", 0, "en", true),
        word("wrong", 12, "en", true),
      ],
      ready: ["check", "dictionaries"],
      sourceOf: (_l, g) => (g ? "grammar" : "dictionary"),
    });
    t.c.schedule(doc);
    await vi.advanceTimersByTimeAsync(600);
    expect(t.asked.sort()).toEqual(["wrong", "\u043f\u0440\u0438\u0432\u0435\u0442"]);
  });

  it("with no known script asks about every word", async () => {
    const t = setup({ words: [word("hello", 0), word("2024", 6), word("___", 11)] });
    t.c.schedule(doc);
    await vi.advanceTimersByTimeAsync(600);
    expect(t.asked.sort()).toEqual(["2024", "___", "hello"]);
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

  it("is not complete while a later block of the document is still unread", async () => {
    let release = (): void => {};
    const held = new Promise<void>((r) => {
      release = r;
    });
    // More blocks than one batch holds, so the first are drawn before the last is read.
    const blocks = Array.from({ length: 100 }, (_, i) => ({
      key: `k${i}`,
      start: i * 4,
      end: i * 4 + 4,
      words: [word("kitabu", 0)],
    }));
    const t = setup({
      prepare: async () => ({
        source: stringSource("abc ".repeat(100)),
        outline: makeOutline(blocks, 400),
        headText: "",
        routingKey: "",
        caretBlocks: [],
        visibleBlocks: [],
        hasEditors: false,
        isActive: false,
        readBlockWords: async (i) => {
          if (i === 99) await held;
          return {
            ok: true,
            value: {
              words: [word("kitabu", i * 4)],
              unrouted: {
                unrouted: 0,
                unroutedLanguages: [],
                noLanguageWords: 0,
                dictionaryTags: [],
              },
            },
          };
        },
      }),
    });
    t.c.schedule(doc);
    await vi.advanceTimersByTimeAsync(600);
    expect(t.shares.length).toBeGreaterThan(0);
    expect(t.shares.filter(([, share]) => share?.complete)).toEqual([]);
    release();
    await vi.advanceTimersByTimeAsync(600);
    expect(t.shares.at(-1)?.[1]?.complete).toBe(true);
  });

  it("publishes an empty count when nothing was accepted, so the host can say it assumed a language", async () => {
    const t = setup({ words: [word("bad", 0)] });
    t.c.schedule(doc);
    await vi.advanceTimersByTimeAsync(600);
    expect(t.shares).toEqual([[doc.key, { counts: [], unknown: 1, complete: true }]]);
  });

  it("counts a word list's accepted word as known and its ignored word in neither share (#230, #448)", async () => {
    const t = setup({
      words: [
        word("kitabu", 0),
        word("bad", 7),
        word("bad", 11),
        word("zzz", 15),
        word("mtu", 20, "swh"),
      ],
      verdict: (w) => ({ status: w === "kitabu" ? "accepted" : "misspelled", language: "swh" }),
      lists: { "": { ignored: ["zzz"] }, swh: { accepted: ["mtu"] } },
    });
    t.c.schedule(doc);
    await vi.advanceTimersByTimeAsync(600);
    expect(t.shares[0]?.[1]?.unknown).toBe(2);
    expect(t.shares[0]?.[1]?.counts).toEqual([{ language: "swh", chars: 9, words: 2 }]);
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

  it("publishes no share for a document with no words", async () => {
    const t = setup({ words: [] });
    t.c.schedule(doc);
    await vi.advanceTimersByTimeAsync(600);
    expect(t.shares).toEqual([[doc.key, undefined]]);
  });
});

describe("SpellController block render memo, inputsStamp, dedupe, and degradation (Step 4b)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const makeMultiSetup = (opts: {
    specs: () => BlockSpec[];
    stamp?: () => string | undefined;
    verdict?: (w: string) => CheckVerdict;
    lists?: Record<string, { accepted?: string[]; ignored?: string[] }>;
    sourceLength?: number;
    sourceLineCount?: number;
    caretBlocks?: number[];
    visibleBlocks?: number[];
    checkDelay?: () => Promise<void>;
    replyStampOverride?: () => string | undefined;
  }) => {
    const readCalls: { idx: number; key: string; checkAnyway: boolean }[] = [];
    let currentSpecs = opts.specs();
    const t = setup({
      stamp: opts.stamp,
      verdict: opts.verdict,
      lists: opts.lists,
      prepare: async () => {
        currentSpecs = opts.specs();
        const len = Math.max(0, ...currentSpecs.map((b) => b.end), opts.sourceLength ?? 0);
        const base = stringSource(" ".repeat(Math.min(len, 100)));
        const source = {
          ...base,
          length: opts.sourceLength ?? len,
          lineCount: opts.sourceLineCount ?? base.lineCount,
        };
        return {
          source,
          outline: makeOutline(currentSpecs, source.length),
          headText: "",
          routingKey: "test",
          caretBlocks: opts.caretBlocks ?? [0],
          visibleBlocks: opts.visibleBlocks ?? [0],
          hasEditors: true,
          isActive: true,
          readBlockWords: async (idx, checkAnyway) => {
            const spec = currentSpecs[idx] as BlockSpec;
            readCalls.push({ idx, key: spec.key, checkAnyway });
            if (spec.oversize && !checkAnyway) {
              return {
                ok: true,
                value: {
                  skipped: spec.oversize,
                  diagnostic: {
                    code: "blocks.line-too-long",
                    message: "This line is over 100,000 characters, so it was not checked.",
                    start: spec.start,
                    end: spec.end,
                  },
                },
              };
            }
            return {
              ok: true,
              value: {
                words: spec.words,
                unrouted: {
                  unrouted: 0,
                  unroutedLanguages: [],
                  noLanguageWords: 0,
                  dictionaryTags: [],
                },
              },
            };
          },
        };
      },
    });
    if (opts.checkDelay || opts.replyStampOverride) {
      const orig = t.engine.checkStamped.bind(t.engine);
      t.engine.checkStamped = async (words: string[], o?: unknown) => {
        if (opts.checkDelay) await opts.checkDelay();
        const r = await orig(words, o as never);
        if (r.ok && opts.replyStampOverride) {
          const override = opts.replyStampOverride();
          if (override !== undefined) {
            return {
              ok: true,
              value: {
                verdicts: r.value.verdicts,
                inputsStamp: override,
              },
            };
          }
        }
        return r;
      };
    }
    return { ...t, readCalls };
  };

  it("reuses unchanged blocks from memo across edits and shifts block-relative offsets & marks", async () => {
    const stamp = "a".repeat(64);
    const fix = {
      word: "kitabu",
      changes: [{ at: 3, from: "\u0430", to: "a", fromScript: "Cyrl", toScript: "Latn" }],
    };
    let specs: BlockSpec[] = [
      { key: "k0", start: 0, end: 10, words: [word("bad0", 1)] },
      { key: "k1", start: 10, end: 25, words: [word("kit\u0430bu", 12)] },
    ];
    const t = makeMultiSetup({
      specs: () => specs,
      stamp: () => stamp,
      verdict: (w) =>
        w === "kit\u0430bu" ? { status: "wrong-script", fix } : { status: "misspelled" },
    });

    t.c.schedule(doc, 0);
    await vi.advanceTimersByTimeAsync(10);
    expect(t.readCalls.map((r) => r.key)).toEqual(["k0", "k1"]);
    expect(t.asked).toEqual(["bad0", "kit\u0430bu"]);
    expect(t.c.findings(doc.key).map((f) => [f.word, f.start, f.end, f.marks?.[0]?.start])).toEqual(
      [
        ["bad0", 1, 5, undefined],
        ["kit\u0430bu", 12, 18, 15],
      ],
    );

    // Edit block 0 (new key, +5 chars); block 1 keeps key "k1" and shifts +5 without being re-read or re-asked.
    t.readCalls.length = 0;
    t.asked.length = 0;
    specs = [
      { key: "k0-edited", start: 0, end: 15, words: [word("badNew", 1)] },
      { key: "k1", start: 15, end: 30, words: [word("kit\u0430bu", 17)] },
    ];
    t.c.schedule({ ...doc, version: 2 }, 0, true);
    await vi.advanceTimersByTimeAsync(10);

    expect(t.readCalls.map((r) => r.key)).toEqual(["k0-edited"]);
    expect(t.asked).toEqual(["badNew"]);
    expect(t.c.findings(doc.key).map((f) => [f.word, f.start, f.end, f.marks?.[0]?.start])).toEqual(
      [
        ["badNew", 1, 7, undefined],
        ["kit\u0430bu", 17, 23, 20],
      ],
    );
  });

  it("drops stale memo on inputsStamp change and rejects in-flight check replies with old stamp", async () => {
    let stamp = "1".repeat(64);
    const specs: BlockSpec[] = [{ key: "k0", start: 0, end: 10, words: [word("bad", 0)] }];
    let pauseCheck: Promise<void> | undefined;
    let releaseCheck: (() => void) | undefined;
    let replyOverride: string | undefined;
    const t = makeMultiSetup({
      specs: () => specs,
      stamp: () => stamp,
      checkDelay: async () => {
        const p = pauseCheck;
        if (p) {
          pauseCheck = undefined;
          await p;
        }
      },
      replyStampOverride: () => {
        const v = replyOverride;
        replyOverride = undefined;
        return v;
      },
    });

    t.c.schedule(doc, 0);
    await vi.advanceTimersByTimeAsync(10);
    expect(t.calls.check).toBe(1);

    // Stamp changes via engine state event -> stale memo dropped and rechecked; old marks stay until new answers arrive.
    stamp = "2".repeat(64);
    t.engine.fireStateChange();
    await vi.advanceTimersByTimeAsync(10);
    expect(t.calls.check).toBe(2);
    expect(t.c.findings(doc.key)).toHaveLength(1);

    // In-flight batch whose reply carries old stamp ("2"...) while current stamp moved to "4"... is rejected
    // and auto-reschedules even when memo.blocks is already empty (no manual refresh needed).
    pauseCheck = new Promise<void>((r) => {
      releaseCheck = r;
    });
    stamp = "3".repeat(64);
    t.engine.fireStateChange();
    await vi.advanceTimersByTimeAsync(10);
    // While blocked in checkStamped, state moves to "4" and the in-flight check eventually resolves with "2".
    stamp = "4".repeat(64);
    t.engine.fireStateChange();
    replyOverride = "2".repeat(64);
    releaseCheck?.();
    await vi.advanceTimersByTimeAsync(10);
    // Batch with stale stamp "2" was rejected and auto-rescheduled with stamp "4" without calling refresh().
    expect(t.calls.check).toBe(4);
    expect(t.c.findings(doc.key)).toHaveLength(1);
  });

  it("does not memoize blocks across runs when inputsStamp is undefined (legacy v0.43.2) or verdicts are incomplete/skipped", async () => {
    const specs: BlockSpec[] = [{ key: "k0", start: 0, end: 10, words: [word("bad", 0)] }];
    // 1. Legacy v0.43.2 (stamp undefined): re-asked on every run.
    const legacy = makeMultiSetup({ specs: () => specs, stamp: () => undefined });
    legacy.c.schedule(doc, 0);
    await vi.advanceTimersByTimeAsync(10);
    legacy.c.schedule({ ...doc, version: 2 }, 0);
    await vi.advanceTimersByTimeAsync(10);
    expect(legacy.calls.check).toBe(2);

    // 2. Unfinished (incomplete) verdict: rendered for current run, NOT memoized, re-asked next run.
    const stamp = "a".repeat(64);
    const unfinished = makeMultiSetup({
      specs: () => specs,
      stamp: () => stamp,
      verdict: () => ({ status: "incomplete", limits: ["timed_out"] }),
    });
    unfinished.c.schedule(doc, 0);
    await vi.advanceTimersByTimeAsync(10);
    expect(unfinished.shares.at(-1)?.[1]?.complete).toBe(false);
    unfinished.c.schedule({ ...doc, version: 2 }, 0);
    await vi.advanceTimersByTimeAsync(10);
    expect(unfinished.calls.check).toBe(2);

    // 3. close and clearMemos drop memo.
    const stamped = makeMultiSetup({ specs: () => specs, stamp: () => stamp });
    stamped.c.schedule(doc, 0);
    await vi.advanceTimersByTimeAsync(10);
    expect(stamped.calls.check).toBe(1);
    stamped.c.clearMemos();
    stamped.c.refresh([doc]);
    await vi.advanceTimersByTimeAsync(10);
    expect(stamped.calls.check).toBe(2);
    stamped.c.close(doc);
    stamped.c.schedule(doc, 0);
    await vi.advanceTimersByTimeAsync(10);
    expect(stamped.calls.check).toBe(3);
  });

  it("deduplicates a word repeated across 5 blocks to a single check call per run", async () => {
    const specs: BlockSpec[] = Array.from({ length: 5 }, (_, i) => ({
      key: `k${i}`,
      start: i * 10,
      end: i * 10 + 9,
      words: [word("samebad", i * 10)],
    }));
    const t = makeMultiSetup({ specs: () => specs, stamp: () => undefined });
    t.c.schedule(doc, 0);
    await vi.advanceTimersByTimeAsync(10);
    expect(t.asked).toEqual(["samebad"]);
    expect(t.c.findings(doc.key)).toHaveLength(5);
  });

  it("a word list change, arriving as a new inputsStamp, updates findings and AcceptedShare.unknown both ways; old marks stay until the recheck answers", async () => {
    const lists: Record<string, { accepted?: string[]; ignored?: string[] }> = {};
    let stamp = "a".repeat(64);
    const specs: BlockSpec[] = [
      { key: "k0", start: 0, end: 20, words: [word("ok", 0), word("bad", 3)] },
    ];
    const t = makeMultiSetup({ specs: () => specs, stamp: () => stamp, lists });
    t.c.schedule(doc, 0);
    await vi.advanceTimersByTimeAsync(10);
    expect(t.calls.check).toBe(1);
    expect(t.c.findings(doc.key).map((f) => f.word)).toEqual(["bad"]);
    expect(t.shares.at(-1)?.[1]?.unknown).toBe(1);

    // Ignore the word -> a new stamp; the finding stays until the recheck's answers arrive, then goes.
    lists[""] = { ignored: ["bad"] };
    stamp = "b".repeat(64);
    t.engine.fireStateChange();
    expect(t.c.findings(doc.key).map((f) => f.word)).toEqual(["bad"]);
    await vi.advanceTimersByTimeAsync(10);
    expect(t.calls.check).toBe(2);
    expect(t.c.findings(doc.key)).toEqual([]);
    expect(t.shares.at(-1)?.[1]?.unknown).toBe(0);

    // Take it off the list -> another stamp; the finding returns.
    lists[""] = {};
    stamp = "c".repeat(64);
    t.engine.fireStateChange();
    await vi.advanceTimersByTimeAsync(10);
    expect(t.calls.check).toBe(3);
    expect(t.c.findings(doc.key).map((f) => f.word)).toEqual(["bad"]);
    expect(t.shares.at(-1)?.[1]?.unknown).toBe(1);
  });

  it("emits complete: true and clears diagnostics for an empty document", async () => {
    const t = makeMultiSetup({ specs: () => [] });
    t.c.schedule(doc, 0);
    await vi.advanceTimersByTimeAsync(10);
    expect(t.cleared).toEqual([doc.key]);
    expect(t.shares).toEqual([[doc.key, { counts: [], unknown: 0, complete: true }]]);
  });

  it("degrades > 20 MB and > 300k lines to visible-only (complete: false) until setCheckWholeAnyway", async () => {
    const specs: BlockSpec[] = [
      { key: "k0", start: 0, end: 10, words: [word("bad0", 0)] },
      { key: "k1", start: 10, end: 20, words: [word("bad1", 10)] },
    ];
    const t = makeMultiSetup({
      specs: () => specs,
      sourceLength: LARGE_FILE_CHARS + 1,
      caretBlocks: [0],
      visibleBlocks: [0],
    });
    t.c.schedule(doc, 0);
    await vi.advanceTimersByTimeAsync(10);
    expect(t.c.isVisibleOnly(doc.key)).toBe(true);
    expect(t.largeFileNotices).toEqual([doc.key]);
    expect(t.c.findings(doc.key).map((f) => f.word)).toEqual(["bad0"]);
    expect(t.shares.at(-1)?.[1]?.complete).toBe(false);

    // Opting into "Check the whole file anyway" checks all blocks and emits complete: true.
    t.c.setCheckWholeAnyway(doc);
    await vi.advanceTimersByTimeAsync(10);
    expect(t.c.isVisibleOnly(doc.key)).toBe(false);
    expect(t.c.findings(doc.key).map((f) => f.word)).toEqual(["bad0", "bad1"]);
    expect(t.shares.at(-1)?.[1]?.complete).toBe(true);

    // Also triggers at > 300,000 lines.
    const tLines = makeMultiSetup({
      specs: () => specs,
      sourceLineCount: LARGE_FILE_LINES + 1,
      caretBlocks: [0],
      visibleBlocks: [0],
    });
    tLines.c.schedule(doc, 0);
    await vi.advanceTimersByTimeAsync(10);
    expect(tLines.c.isVisibleOnly(doc.key)).toBe(true);
    expect(tLines.largeFileNotices).toEqual([doc.key]);
  });

  it("surfaces Block.oversize diagnostic with checkAnyway: false and checks on setCheckOversizeAnyway", async () => {
    const specs: BlockSpec[] = [
      { key: "k0", start: 0, end: 100_050, words: [word("bad", 0)], oversize: "line" },
    ];
    const t = makeMultiSetup({ specs: () => specs });
    t.c.schedule(doc, 0);
    await vi.advanceTimersByTimeAsync(10);
    expect(t.readCalls).toEqual([{ idx: 0, key: "k0", checkAnyway: false }]);
    expect(t.calls.check).toBe(0);
    expect(t.published.at(-1)?.[2]).toEqual([
      {
        code: "blocks.line-too-long",
        message: "This line is over 100,000 characters, so it was not checked.",
        start: 0,
        end: 100_050,
      },
    ]);

    t.c.setCheckOversizeAnyway(doc, { start: 0, end: 100_050 });
    await vi.advanceTimersByTimeAsync(10);
    expect(t.readCalls.at(-1)).toEqual({ idx: 0, key: "k0", checkAnyway: true });
    expect(t.calls.check).toBe(1);
    expect(t.c.findings(doc.key).map((f) => f.word)).toEqual(["bad"]);
    expect(t.published.at(-1)?.[2]).toEqual([]);
  });

  it("checks the chosen one of two too-long parts with the same text, and not the other (vern#629)", async () => {
    const twin = { key: "same", words: [word("bad", 0)], oversize: "line" as const };
    const specs: BlockSpec[] = [
      { ...twin, start: 0, end: 100_050 },
      { ...twin, start: 100_050, end: 200_100 },
    ];
    const t = makeMultiSetup({ specs: () => specs });
    t.c.setCheckOversizeAnyway(doc, { start: 100_050, end: 200_100 });
    await vi.advanceTimersByTimeAsync(10);
    expect(t.published.at(-1)?.[2]?.map((d) => d.start)).toEqual([0]);
  });

  describe("Stop checking this part (vern#671)", () => {
    const long = (key: string, start: number, end: number, w: string): BlockSpec => ({
      key,
      start,
      end,
      words: [word(w, start)],
      oversize: "line",
    });
    const notices = (t: ReturnType<typeof makeMultiSetup>) =>
      t.published.at(-1)?.[2]?.map((d) => d.start);
    const marked = (t: ReturnType<typeof makeMultiSetup>) =>
      t.c.findings(doc.key).map((f) => f.word);
    const run = async () => {
      await vi.advanceTimersByTimeAsync(10);
    };
    const offered = (t: ReturnType<typeof makeMultiSetup>, at: number) =>
      t.c.choicesAt(doc.key, at, at).length > 0;
    const stopAt = (t: ReturnType<typeof makeMultiSetup>, at: number, d = doc) =>
      t.c.stopCheckingAnyway(d, t.c.choicesAt(d.key, at, at));

    it("takes back the underlines and the counts, and brings the notice back, for that part only", async () => {
      const specs = [long("a", 0, 100_050, "bad1"), long("b", 100_100, 200_100, "bad2")];
      const t = makeMultiSetup({ specs: () => specs, stamp: () => "a".repeat(64) });
      t.c.schedule(doc, 0);
      await run();
      expect(offered(t, 5)).toBe(false);
      t.c.setCheckOversizeAnyway(doc, { start: 0, end: 100_050 });
      t.c.setCheckOversizeAnyway(doc, { start: 100_100, end: 200_100 });
      await run();
      expect(marked(t)).toEqual(["bad1", "bad2"]);
      expect(offered(t, 5)).toBe(true);
      expect(offered(t, 100_050)).toBe(true);
      expect(offered(t, 100_070)).toBe(false);

      stopAt(t, 5, doc);
      await run();
      expect(marked(t)).toEqual(["bad2"]);
      expect(notices(t)).toEqual([0]);
      expect(t.shares.at(-1)?.[1]).toMatchObject({ unknown: 1, complete: false });
      expect(offered(t, 5)).toBe(false);

      // Chosen again: checked again.
      t.c.setCheckOversizeAnyway(doc, { start: 0, end: 100_050 });
      await run();
      expect(marked(t)).toEqual(["bad1", "bad2"]);
    });

    it("cancels a running check of the part", async () => {
      let release = () => {};
      const held = new Promise<void>((r) => {
        release = r;
      });
      const specs = [long("a", 0, 100_050, "bad1")];
      const t = makeMultiSetup({ specs: () => specs, checkDelay: () => held });
      t.c.schedule(doc, 0);
      await run();
      t.c.setCheckOversizeAnyway(doc, { start: 0, end: 100_050 });
      await run();
      expect(t.c.isInRun(doc.key)).toBe(true);
      stopAt(t, 5, doc);
      await run();
      release();
      await run();
      expect(marked(t)).toEqual([]);
      expect(notices(t)).toEqual([0]);
    });

    it("stops both halves of a part split after the choice, from either half", async () => {
      let specs = [long("a", 0, 250_000, "bad1")];
      const t = makeMultiSetup({ specs: () => specs });
      t.c.schedule(doc, 0);
      await run();
      t.c.setCheckOversizeAnyway(doc, { start: 0, end: 250_000 });
      await run();
      specs = [long("l", 0, 120_000, "bad1"), long("r", 120_001, 250_000, "bad2")];
      t.c.schedule({ ...doc, version: 2 }, 0);
      await run();
      expect(marked(t)).toEqual(["bad1", "bad2"]);
      stopAt(t, 200_000, { ...doc, version: 2 });
      await run();
      expect(marked(t)).toEqual([]);
      expect(notices(t)).toEqual([0, 120_001]);
    });

    it("stops the whole of two chosen parts joined into one, and offers nothing where neither half is too long", async () => {
      let specs = [long("a", 0, 100_050, "bad1"), long("b", 100_051, 200_100, "bad2")];
      const t = makeMultiSetup({ specs: () => specs });
      t.c.schedule(doc, 0);
      await run();
      t.c.setCheckOversizeAnyway(doc, { start: 0, end: 100_050 });
      t.c.setCheckOversizeAnyway(doc, { start: 100_051, end: 200_100 });
      await run();
      specs = [long("ab", 0, 200_100, "bad1")];
      t.c.schedule({ ...doc, version: 2 }, 0);
      await run();
      stopAt(t, 5, { ...doc, version: 2 });
      await run();
      expect(marked(t)).toEqual([]);
      expect(notices(t)).toEqual([0]);
      // The second choice went with it: parting them again checks neither.
      specs = [long("a", 0, 100_050, "bad1"), long("b", 100_051, 200_100, "bad2")];
      t.c.schedule({ ...doc, version: 3 }, 0);
      await run();
      expect(marked(t)).toEqual([]);

      t.c.setCheckOversizeAnyway(doc, { start: 0, end: 100_050 });
      const short = { key: "s", start: 0, end: 50, words: [word("bad3", 0)] };
      specs = [short];
      t.c.schedule({ ...doc, version: 4 }, 0);
      await run();
      expect(offered(t, 5)).toBe(false);
    });

    const two = [long("a", 0, 140_000, "bad1"), long("b", 140_002, 280_000, "bad2")];
    const typed = [{ rangeOffset: 10, rangeLength: 0, text: "12345" }];

    it("takes back only its own part when the last run is behind the text", async () => {
      let specs = two;
      const t = makeMultiSetup({ specs: () => specs });
      t.c.schedule(doc, 0);
      await run();
      for (const s of specs) t.c.setCheckOversizeAnyway(doc, { start: s.start, end: s.end });
      await run();
      t.c.edited(doc.key, typed);
      specs = [long("a2", 0, 140_005, "bad1"), long("b", 140_007, 280_005, "bad2")];
      stopAt(t, 20, doc);
      await run();
      expect(marked(t)).toEqual(["bad2"]);
      expect(notices(t)).toEqual([0]);
    });

    it("is offered after a large paste above, before the recheck", async () => {
      const t = makeMultiSetup({ specs: () => [long("a", 1_000, 141_000, "bad1")] });
      t.c.schedule(doc, 0);
      await run();
      t.c.setCheckOversizeAnyway(doc, { start: 1_000, end: 141_000 });
      await run();
      t.c.edited(doc.key, [{ rangeOffset: 0, rangeLength: 0, text: "x".repeat(200_000) }]);
      expect(offered(t, 201_500)).toBe(true);
    });

    it.each([false, true])(
      "acts on the part its menu was made for after text arrives above (rechecked in between: %s)",
      async (rechecked) => {
        let specs = two;
        const t = makeMultiSetup({ specs: () => specs });
        t.c.schedule(doc, 0);
        await run();
        const part = t.c.longPartAt(doc.key, 140_002, 280_000);
        const pasted = [{ rangeOffset: 0, rangeLength: 0, text: "x".repeat(200_000) }];
        const moved = [long("a", 200_000, 340_000, "bad1"), long("b", 340_002, 480_000, "bad2")];
        // A recheck after the menu was made, before the paste: the menu's part must still be the one that moves.
        if (rechecked) {
          t.c.schedule({ ...doc, version: 2 }, 0);
          await run();
        }
        t.c.edited(doc.key, pasted);
        specs = moved;
        t.c.setCheckOversizeAnyway(doc, part);
        await run();
        t.c.schedule({ ...doc, version: 3 }, 0);
        await run();
        expect(marked(t)).toEqual(["bad2"]);

        const choices = t.c.choicesAt(doc.key, 340_010, 340_010);
        t.c.edited(doc.key, pasted);
        t.c.stopCheckingAnyway(doc, choices);
        await run();
        expect(marked(t)).toEqual([]);
      },
    );

    // One case for each way a part reuses what one with its text found: in the same batch, and from an earlier one.
    it.each([
      ["the same batch", [0, 1]],
      ["an earlier batch", [0]],
    ])("leaves the unchosen twin unchecked, %s", async (_, visibleBlocks) => {
      const specs = [long("same", 0, 100_050, "bad"), long("same", 100_100, 200_100, "bad")];
      const t = makeMultiSetup({ specs: () => specs, visibleBlocks });
      t.c.setCheckOversizeAnyway(doc, { start: 0, end: 100_050 });
      await run();
      expect(notices(t)).toEqual([100_100]);
    });

    it.each([0, 1])(
      "keeps the choice of the other of two parts with the same text (%i)",
      async (stop) => {
        const specs = [long("same", 0, 100_050, "bad"), long("same", 100_100, 200_100, "bad")];
        specs[1] = { ...specs[1], words: [word("bad", 100_100)] } as BlockSpec;
        const t = makeMultiSetup({ specs: () => specs, stamp: () => "a".repeat(64) });
        t.c.schedule(doc, 0);
        await run();
        for (const s of specs) t.c.setCheckOversizeAnyway(doc, { start: s.start, end: s.end });
        await run();
        const at = (specs[stop] as BlockSpec).start + 5;
        stopAt(t, at, doc);
        for (const version of [1, 2]) {
          t.c.schedule({ ...doc, version }, 0);
          await run();
          expect(notices(t)).toEqual([(specs[stop] as BlockSpec).start]);
          expect(t.c.findings(doc.key).map((f) => f.start)).toEqual([
            (specs[1 - stop] as BlockSpec).start,
          ]);
        }
      },
    );
  });

  it("orders caret + visible blocks first in interactive lane and remaining blocks in background lane", async () => {
    const specs: BlockSpec[] = [
      { key: "k0", start: 0, end: 10, words: [word("w0", 0)] },
      { key: "k1", start: 10, end: 20, words: [word("w1", 10)] },
      { key: "k2", start: 20, end: 30, words: [word("w2", 20)] },
    ];
    const t = makeMultiSetup({
      specs: () => specs,
      caretBlocks: [2],
      visibleBlocks: [1],
    });
    t.c.schedule(doc, 0);
    await vi.advanceTimersByTimeAsync(10);
    expect(t.asked).toEqual(["w2", "w1", "w0"]);
    expect(t.checkLanes).toEqual(["interactive", "background"]);
  });

  it("unsubscribes replaced SpellEngine listeners across runs and clears them on clearMemos/dispose", async () => {
    const t = setup({ freshSpell: true, stamp: () => "1".repeat(64) });
    for (let v = 1; v <= 5; v++) {
      t.c.schedule({ ...doc, version: v }, 0);
      await vi.advanceTimersByTimeAsync(10);
      expect(t.listeners.size).toBe(1);
    }
    t.c.clearMemos();
    expect(t.listeners.size).toBe(0);

    t.c.schedule({ ...doc, version: 6 }, 0);
    await vi.advanceTimersByTimeAsync(10);
    expect(t.listeners.size).toBe(1);
    t.c.dispose();
    expect(t.listeners.size).toBe(0);
  });

  it("publishes trailing runBlocks duplicates and oversize skipped blocks after an earlier flushBatch", async () => {
    // k0 (interactive) flushes first batch (ranPublish = true); trailing k1 (identical Block.key -> runBlocks)
    // and trailing k2 (oversize -> skipped) never re-enter flushBatch and must still publish at run end.
    const dupSpecs: BlockSpec[] = [
      { key: "same", start: 0, end: 10, words: [word("bad", 0)] },
      { key: "same", start: 20, end: 30, words: [word("bad", 20)] },
    ];
    const dup = makeMultiSetup({
      specs: () => dupSpecs,
      stamp: () => "a".repeat(64),
      caretBlocks: [0],
      visibleBlocks: [0],
    });
    dup.c.schedule(doc, 0);
    await vi.advanceTimersByTimeAsync(10);
    expect(dup.calls.check).toBe(1);
    expect(dup.published.at(-1)?.[1].map((f) => [f.start, f.end])).toEqual([
      [0, 3],
      [20, 23],
    ]);
    expect(dup.shares.at(-1)?.[1]?.complete).toBe(true);

    const overSpecs: BlockSpec[] = [
      { key: "k0", start: 0, end: 10, words: [word("bad", 0)] },
      { key: "k1", start: 20, end: 100_050, words: [word("bad2", 20)], oversize: "line" },
    ];
    const over = makeMultiSetup({
      specs: () => overSpecs,
      stamp: () => "b".repeat(64),
      caretBlocks: [0],
      visibleBlocks: [0],
    });
    over.c.schedule(doc, 0);
    await vi.advanceTimersByTimeAsync(10);
    expect(over.published.at(-1)?.[2]?.map((d) => d.start)).toEqual([20]);
  });

  it("aborts and auto-reschedules on cross-batch stamp drift even when subsequent batch has zero queries", async () => {
    let stamp = "1".repeat(64);
    const specs: BlockSpec[] = [
      { key: "k0", start: 0, end: 10, words: [word("bad1", 0)] },
      // Same word "bad1" on background block k1 -> queries.size === 0 in Batch 2!
      { key: "k1", start: 20, end: 30, words: [word("bad1", 20)] },
    ];
    const t = makeMultiSetup({
      specs: () => specs,
      stamp: () => stamp,
      caretBlocks: [0],
      visibleBlocks: [0],
      verdict: (w) =>
        stamp === "1".repeat(64)
          ? { status: "misspelled" }
          : w === "bad1"
            ? { status: "accepted" }
            : { status: "misspelled" },
    });
    // Flip stamp cleanly between interactive Batch 1 and background Batch 2 before Batch 2 flushes.
    const origCheck = t.engine.checkStamped.bind(t.engine);
    let flipped = false;
    t.engine.checkStamped = async (words: string[], o?: unknown) => {
      const r = await origCheck(words, o as never);
      if (!flipped) {
        flipped = true;
        stamp = "2".repeat(64);
      }
      return r;
    };

    t.c.schedule(doc, 0);
    await vi.advanceTimersByTimeAsync(20);
    // Run 1 saw Batch 1 at stamp "1", detected drift before publishing Batch 2 (which had 0 queries),
    // rejected mixing stamps "1" and "2", and auto-rescheduled a clean run at stamp "2".
    expect(t.c.findings(doc.key)).toEqual([]);
    expect(t.shares.at(-1)?.[1]?.complete).toBe(true);
    expect(t.calls.check).toBe(2);
  });

  it("memoizes sourceOf per unique (project, lang, hasGrammar) within a check run and refreshes on the next run", async () => {
    const seen = new Map<string, number>();
    const words: RoutedWord[] = [
      ...Array.from({ length: 20 }, (_, i) => word(`ta${i}`, i * 5, "ta")),
      ...Array.from({ length: 20 }, (_, i) => word(`en${i}`, 200 + i * 5, "en", true)),
      ...Array.from({ length: 10 }, (_, i) => ({
        ...word(`mix${i}`, 400 + i * 6, "ta", undefined, ["ta", "en"]),
        project: "/p2",
      })),
    ];
    const t = setup({
      words,
      ready: ["check", "dictionaries"],
      sourceOf: (lang, hasGrammar, project) => {
        const k = `${project}|${lang ?? ""}|${hasGrammar}`;
        seen.set(k, (seen.get(k) ?? 0) + 1);
        return hasGrammar ? "grammar" : "dictionary";
      },
    });
    t.c.schedule(doc, 0);
    await vi.advanceTimersByTimeAsync(10);
    expect([...seen.entries()].sort()).toEqual([
      ["/p2|en|false", 1],
      ["/p2|ta|true", 1],
      ["/p|en|false", 1],
      ["/p|ta|true", 1],
    ]);

    seen.clear();
    t.c.schedule({ ...doc, version: 2 }, 0);
    await vi.advanceTimersByTimeAsync(10);
    expect([...seen.entries()].sort()).toEqual([
      ["/p2|en|false", 1],
      ["/p2|ta|true", 1],
      ["/p|en|false", 1],
      ["/p|ta|true", 1],
    ]);
  });
});
