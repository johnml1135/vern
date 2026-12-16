import type {
  AcceptedCount,
  CheckVerdict,
  PanGlossEngine,
  RoutedWord,
  SuggestOutcome,
} from "@vern/engine";
import { SpellEngine, type SpellSource } from "@vern/engine";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type DocumentView, OpenDocuments } from "./open-documents.ts";
import { DEFAULT_SEVERITY, type SpellFinding } from "./spell-checker.ts";
import {
  type AcceptedShare,
  SpellController,
  type SpellDoc,
  type SpellSettings,
} from "./spell-controller.ts";
import { lineDoc } from "./spell-line-doc.fixture.ts";
import { type SpellView, shareOf, spellSweep } from "./spell-sweep.ts";
import type { TextEdit } from "./sweep-blocks.ts";

/** An editor document of plain text with lines, for the sweep. */
class TextView implements SpellView, DocumentView {
  version = 1;
  languageId = "plaintext";
  readonly uri: { toString(): string };
  text: string;
  constructor(key: string, text: string) {
    this.uri = { toString: () => key };
    this.text = text;
  }
  get lineCount() {
    return lineDoc(this.text).lineCount;
  }
  getText() {
    return this.text;
  }
  lineAt(line: number) {
    return lineDoc(this.text).lineAt(line);
  }
  positionAt(offset: number) {
    return lineDoc(this.text).positionAt(offset);
  }
  offsetAt(p: { line: number; character: number }) {
    return lineDoc(this.text).offsetAt(p);
  }
}

/** The words laid out in a text, so the lines the sweep reads hold them where the words say. */
const textOf = (words: readonly RoutedWord[]): string => {
  const chars: string[] = [];
  for (const w of words) for (let i = 0; i < w.text.length; i++) chars[w.start + i] = w.text[i] ?? " ";
  return Array.from(chars, (c) => c ?? " ").join("");
};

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
    /** `suggest` waits until its signal aborts, then answers `cancelled` (the signals it got are `suggestSignals`). */
    hang?: boolean;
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
  const published: [string, SpellFinding[]][] = [];
  const cleared: string[] = [];
  const shares: [string, AcceptedShare | undefined][] = [];
  const logs: string[] = [];
  const state = { enabled: true, eligible: true };
  const found = new Map<string, readonly SpellFinding[]>();
  const engine = {
    state: opts.ready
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
    suggest: async (_w: string, o?: { languages?: string[]; signal?: AbortSignal }) => {
      calls.suggest++;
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
  const settings = (): SpellSettings => ({
    enabled: state.enabled,
    severity: DEFAULT_SEVERITY,
    debounceMs: 0,
    ...opts.settings,
  });
  const wordsOf = () => opts.words ?? [word("bad", 0), word("ok", 4)];
  const c = new SpellController<Doc>({
    settings,
    findings: (d) => found.get(d.key) ?? [],
    words: async (_d, signal) => {
      calls.words++;
      signals.push(signal);
      await opts.gate;
      return wordsOf();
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
    log: (l) => logs.push(l),
  });
  const docs = new OpenDocuments<TextView>({ log: (l) => logs.push(l) });
  const views = new Map<string, TextView>();
  const sweep = spellSweep(docs, {
    controller: c as never,
    settings,
    words: async () => wordsOf(),
    eligible: () => state.enabled && state.eligible,
    show: (f, d) => {
      found.set(d.key, f.findings);
      published.push([d.key, [...f.findings]]);
      shares.push([d.key, shareOf(f)]);
    },
    clear: (d) => {
      found.delete(d.key);
      cleared.push(d.key);
    },
    log: (l) => logs.push(l),
  });
  /** What a feature asks of the adapter: the first call opens the document (checked at once), later ones edit it. */
  const schedule = (d: Doc, _delay?: number, edits?: readonly TextEdit[]) => {
    const view = views.get(d.key);
    if (!view) {
      const v = new TextView(d.key, textOf(wordsOf()));
      v.version = d.version;
      views.set(d.key, v);
      docs.open(v);
      return;
    }
    if (!edits?.length) return;
    view.version = d.version;
    for (const e of edits)
      view.text = `${view.text.slice(0, e.start)}${"x".repeat(e.newLength)}${view.text.slice(e.start + e.oldLength)}`;
    docs.change(
      view,
      (edits ?? []).map((e) => ({
        start: { line: 0, character: e.start },
        end: { line: 0, character: e.start + e.oldLength },
        text: "x".repeat(e.newLength),
        offset: e.start,
        length: e.oldLength,
      })),
    );
  };
  const close = (d: Doc) => {
    const view = views.get(d.key);
    if (view) docs.close(view);
    views.delete(d.key);
  };
  return {
    c,
    schedule,
    close,
    sweep,
    docs,
    findingsOf: (d: Doc) => found.get(d.key) ?? [],
    views,
    calls,
    signals,
    suggestSignals,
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

const edit = [{ start: 1, oldLength: 0, newLength: 1 }];

describe("SpellController lifecycle", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("checks a new document at once and, after edits, once when the quiet period has passed", async () => {
    const t = setup({ settings: { debounceMs: 500 } });
    t.schedule(doc);
    await vi.advanceTimersByTimeAsync(10);
    expect(t.calls.words).toBe(1);
    expect(t.published).toHaveLength(1);
    for (let i = 0; i < 5; i++) {
      t.schedule({ ...doc, version: i + 2 }, undefined, [{ start: 1, oldLength: 0, newLength: 1 }]);
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(t.calls.words).toBe(1);
    await vi.advanceTimersByTimeAsync(500);
    expect(t.calls.words).toBe(2);
    expect(t.published).toHaveLength(2);
    expect(t.published[1]?.[1].map((f) => f.word)).toEqual(["bad"]);
    expect(t.calls.suggest).toBe(0);
  });

  it("aborts the run in flight when the document changes", async () => {
    const t = setup();
    t.schedule(doc);
    await vi.advanceTimersByTimeAsync(500);
    t.schedule({ ...doc, key: doc.key, version: 2 }, undefined, edit);
    expect(t.signals[0]?.aborted).toBe(true);
  });

  it("clears when disabled, and checks again when enabled", async () => {
    const t = setup();
    t.schedule(doc);
    await vi.advanceTimersByTimeAsync(10);
    expect(t.published).toHaveLength(1);
    t.state.enabled = false;
    t.sweep.rerun();
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.calls.words).toBe(1);
    expect(t.cleared).toEqual([doc.key]);
    t.state.enabled = true;
    t.sweep.rerun();
    await vi.advanceTimersByTimeAsync(600);
    expect(t.published).toHaveLength(2);
  });

  it("never publishes for a document closed during the run", async () => {
    let release: () => void = () => {};
    const t = setup({ gate: new Promise<void>((r) => (release = r)) });
    t.schedule(doc);
    await vi.advanceTimersByTimeAsync(500);
    t.close(doc);
    release();
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.published).toEqual([]);
    expect(t.findingsOf(doc)).toEqual([]);
  });

  it("a document forgotten by key (deleted) drops a late result and its findings", async () => {
    let release: () => void = () => {};
    const t = setup({ gate: new Promise<void>((r) => (release = r)) });
    t.schedule(doc);
    await vi.advanceTimersByTimeAsync(500);
    t.close(doc);
    release();
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.published).toEqual([]);
    expect(t.findingsOf(doc)).toEqual([]);
  });

  it("a project change checks each document again once, however often it is asked", async () => {
    const t = setup();
    t.schedule(doc);
    await vi.advanceTimersByTimeAsync(10);
    expect(t.calls.words).toBe(1);
    t.sweep.rerun();
    t.sweep.rerun();
    await vi.advanceTimersByTimeAsync(10);
    expect(t.calls.words).toBe(2);
  });

  it("is quiet on a PanGloss without check: one output line, no findings", async () => {
    const t = setup({ caps: ["parse"] });
    for (let i = 0; i < 3; i++) {
      t.schedule(doc, 0);
      await vi.advanceTimersByTimeAsync(10);
    }
    expect(t.published.every(([, f]) => f.length === 0)).toBe(true);
    expect(t.logs.filter((l) => l.includes("lacks the check op"))).toHaveLength(1);
  });

  it("asks suggest only for a quick fix, and only for the word at that place", async () => {
    const t = setup();
    t.schedule(doc, 0);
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
      t.schedule(doc, 0);
      await vi.advanceTimersByTimeAsync(10);
      const p = t.c.fixesFor(doc, 0, "bad");
      await vi.advanceTimersByTimeAsync(10);
      return { p };
    };

    it("is cancelled by an edit in its document, says nothing in the output, and leaves no fixes", async () => {
      const t = setup({ hang: true });
      const { p } = await open(t);
      expect(t.suggestSignals[0]?.aborted).toBe(false);
      t.schedule({ ...doc, version: 2 }, undefined, edit);
      expect(t.suggestSignals[0]?.aborted).toBe(true);
      expect((await await p)?.fixes).toEqual([]);
      expect(t.logs).toEqual([]);
      expect(t.refused).toEqual([]);
    });

    it("is left running by a scroll or an open (a schedule with no edit)", async () => {
      const t = setup({ hang: true });
      await open(t);
      t.schedule({ ...doc, version: 2 });
      expect(t.suggestSignals[0]?.aborted).toBe(false);
    });

    it("is cancelled by a refresh", async () => {
      const t = setup({ hang: true });
      await open(t);
      t.sweep.rerun();
      expect(t.suggestSignals[0]?.aborted).toBe(true);
    });

    it("is cancelled when the document closes, and nothing stays registered", async () => {
      const t = setup({ hang: true });
      await open(t);
      t.close(doc);
      expect(t.suggestSignals[0]?.aborted).toBe(true);
      await vi.advanceTimersByTimeAsync(10);
      t.close(doc);
    });

    it("leaves another document's ask alone", async () => {
      const t = setup({ hang: true });
      await open(t);
      t.schedule({ key: "file:///b.txt", version: 1 }, undefined, edit);
      expect(t.suggestSignals[0]?.aborted).toBe(false);
    });

    it("does not cancel a quick fix opened after the edit", async () => {
      const t = setup();
      t.schedule(doc, 0);
      await vi.advanceTimersByTimeAsync(10);
      t.schedule({ ...doc, version: 2 }, undefined, edit);
      expect((await t.c.fixesFor(doc, 0, "bad"))?.fixes).toEqual([
        { title: 'Change to "fix"', replacement: "fix" },
      ]);
      expect(t.logs).toEqual([]);
    });
  });

  it("offers no quick fix when PanGloss lacks suggest", async () => {
    const t = setup({ caps: ["check"] });
    t.schedule(doc, 0);
    await vi.advanceTimersByTimeAsync(10);
    expect((await t.c.fixesFor(doc, 0, "bad"))?.fixes).toEqual([]);
  });

  it("surfaces a bad_request from suggest once, as well as logging it (#301)", async () => {
    const t = setup({
      suggestError: { code: "bad_request", message: '"costTable.schemaVersion" is required' },
    });
    t.schedule(doc, 0);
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
    t.schedule(doc, 0);
    await vi.advanceTimersByTimeAsync(10);
    expect((await t.c.fixesFor(doc, 0, "bad"))?.fixes).toEqual([]);
    expect((await t.c.fixesFor(doc, 0, "bad"))?.fixes).toEqual([]);
    expect(t.refused).toHaveLength(1);
    // The check of the next batch is not affected.
    t.schedule({ ...doc, version: 2 }, 0);
    await vi.advanceTimersByTimeAsync(10);
    expect(t.published.at(-1)?.[1].map((f) => f.word)).toEqual(["bad"]);
  });

  it("checks nothing in a document that is not eligible, and clears it when it stops being", async () => {
    const t = setup();
    t.state.eligible = false;
    t.schedule(doc);
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.calls.words).toBe(0);
    expect(t.published).toEqual([]);
    t.state.eligible = true;
    t.sweep.rerun();
    await vi.advanceTimersByTimeAsync(10);
    expect(t.published).toHaveLength(1);
    t.state.eligible = false;
    t.sweep.rerun();
    expect(t.cleared).toEqual([doc.key]);
  });
});

describe("SpellController categories, ignore list and wrong-script", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  const run = async (t: ReturnType<typeof setup>) => {
    t.schedule(doc, 0);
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
    t.schedule(doc);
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
    t.sweep.rerun();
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
    t.schedule(doc);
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
    t.schedule(doc, 0);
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
    t.schedule(doc, 0);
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
    t.schedule(doc, 0);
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
    t.schedule(doc, 0);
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
    t.schedule(doc, 0);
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
    t.schedule(doc, 0);
    await vi.advanceTimersByTimeAsync(10);
    t.schedule(doc, 0);
    await vi.advanceTimersByTimeAsync(10);
    expect(t.banners).toHaveLength(1);
    expect(t.banners[0]).toMatch(/guess/i);
  });

  it("says nothing when guessing is off", async () => {
    const t = setup({ guessing: false });
    t.schedule(doc, 0);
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
    t.schedule(doc);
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
    t.schedule(doc);
    await vi.advanceTimersByTimeAsync(600);
    expect(t.asked).toEqual(["kitabu"]);
    expect(t.shares[0]?.[1]?.unknown).toBe(1);
  });

  it("with no known script drops only the words that have no letter", async () => {
    const t = setup({ words: [word("hello", 0), word("2024", 6), word("___", 11)] });
    t.schedule(doc);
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
      t.schedule(doc);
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
    t.schedule(doc);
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
    t.schedule(doc);
    await vi.advanceTimersByTimeAsync(600);
    expect(t.shares).toEqual([[doc.key, { counts: [], unknown: 1, complete: true }]]);
  });

  it("counts the words not known beside the accepted ones, an ignored word in neither (#230)", async () => {
    const t = setup({
      words: [word("kitabu", 0), word("bad", 7), word("bad", 11), word("zzz", 15)],
      verdict: (w) => ({ status: w === "kitabu" ? "accepted" : "misspelled", language: "swh" }),
      ignore: { "": ["zzz"] },
    });
    t.schedule(doc);
    await vi.advanceTimersByTimeAsync(600);
    expect(t.shares[0]?.[1]?.unknown).toBe(2);
    expect(t.shares[0]?.[1]?.counts).toEqual([{ language: "swh", chars: 6, words: 1 }]);
  });

  it("takes the checked language when the verdict names none", async () => {
    const t = setup({ words: [word("ok", 0, "swh")] });
    t.schedule(doc);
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
    t.schedule(d);
    await vi.advanceTimersByTimeAsync(600);
    d.version = 2;
    release();
    await vi.advanceTimersByTimeAsync(10);
    expect(t.shares).toEqual([]);
  });

  it("publishes no share, not an empty one, from a PanGloss that lacks check", async () => {
    const t = setup({ caps: ["suggest"] });
    t.schedule(doc);
    await vi.advanceTimersByTimeAsync(600);
    expect(t.shares).toEqual([[doc.key, undefined]]);
  });

  it("publishes no share for a document with no words", async () => {
    const t = setup({ words: [] });
    t.schedule(doc);
    await vi.advanceTimersByTimeAsync(600);
    expect(t.shares).toEqual([[doc.key, undefined]]);
  });
});
