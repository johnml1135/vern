import type { LexiconDocument, Result, WorkspaceOutcome } from "@vern/engine";
import type { Entry, WsInfo } from "@vern/fieldworks/types";
import { describe, expect, it, vi } from "vitest";
import {
  entryChoices,
  SearchController,
  type SearchRun,
  searchEntryChoices,
} from "./search-controller.ts";

const outcome = (n: number): WorkspaceOutcome => ({
  hits: [],
  counts: { confirmed: n, maybe: 0, no: 0, undecided: 0 },
  deadlineSettled: 0,
  files: 1,
  skipped: [],
  readErrors: [],
  problemFiles: [],
  wordforms: 0,
  truncated: 0,
  resolved: [],
  omitted: { files: 0, oversize: 0, overTotal: 0 },
  coverage: { words: { searched: 0, total: 0 }, files: { searched: 1, total: 1 } },
  tokens: { confirmed: 0, maybe: 0, no: 0, undecided: 0 },
  confirm: { survivors: 0, parsed: 0, stopped: false },
});

/** A run the test settles by hand; it records its signal and rejects like the real one on abort. */
function manual() {
  const calls: {
    query: string;
    signal: AbortSignal;
    settle: (r: Result<WorkspaceOutcome>) => void;
  }[] = [];
  const run: SearchRun = (query, signal) =>
    new Promise((resolve) => {
      calls.push({ query, signal, settle: resolve });
    });
  return { run, calls };
}

describe("SearchController", () => {
  it("reset drops the results of the old grammar and stops a running search, keeping the query and project (#327)", async () => {
    const { run, calls } = manual();
    const c = new SearchController(run, () => {}, "Indo");
    const p = c.start("AV");
    calls[0]?.settle({ ok: true, value: outcome(1) });
    await p;
    expect(c.state.outcome).toBeDefined();
    c.reset();
    expect(c.state).toEqual({ query: "AV", draft: 1, status: "idle", project: "Indo" });
    const q = c.start("AV");
    c.reset();
    expect(calls[1]?.signal.aborted).toBe(true);
    calls[1]?.settle({ ok: true, value: outcome(2) });
    await q;
    expect(c.state).toEqual({ query: "AV", draft: 1, status: "idle", project: "Indo" });
  });

  it("another project drops the entries the query named, and keeps the typed text and the view's draft (#644)", async () => {
    const { run, calls } = manual();
    const c = new SearchController(run, () => {}, "Indo");
    const p = c.start("AV | entry:e1 | msa:m1 | entry:e2:m2");
    calls[0]?.settle({ ok: true, value: outcome(1) });
    await p;
    c.otherProject();
    expect(c.state).toEqual({ query: "AV", draft: 1, status: "idle", project: "Indo" });
    void c.start("BV");
    expect(c.state.draft).toBe(2);
  });

  it("goes idle, running, done and tells the view each time", async () => {
    const { run, calls } = manual();
    const onChange = vi.fn();
    const c = new SearchController(run, onChange, "Indo");
    expect(c.state).toEqual({ query: "", status: "idle", project: "Indo" });
    const p = c.start("AV");
    expect(c.state).toEqual({ query: "AV", draft: 1, status: "running", project: "Indo" });
    calls[0]?.settle({ ok: true, value: outcome(1) });
    await p;
    expect(c.state).toMatchObject({ status: "done", outcome: outcome(1), project: "Indo" });
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it("shows an engine error with its code, and a thrown one as search_failed", async () => {
    const c = new SearchController(
      async (q) => {
        if (q === "throw") throw new Error("kaboom");
        return { ok: false, error: { code: "query_refused", message: "check the ids" } };
      },
      () => {},
    );
    await c.start("x");
    expect(c.state).toMatchObject({
      status: "error",
      error: { code: "query_refused", message: "check the ids" },
    });
    await c.start("throw");
    expect(c.state).toMatchObject({
      status: "error",
      error: { code: "search_failed", message: "kaboom" },
    });
  });

  it("cancel aborts the signal and shows cancelled at once; the late result is dropped", async () => {
    const { run, calls } = manual();
    const c = new SearchController(run, () => {});
    const p = c.start("AV");
    c.cancel();
    expect(calls[0]?.signal.aborted).toBe(true);
    expect(c.state).toEqual({ query: "AV", draft: 1, status: "cancelled" });
    calls[0]?.settle({ ok: true, value: outcome(9) });
    await p;
    expect(c.state.status).toBe("cancelled");
  });

  it("a cancel while the survivors are parsed keeps the run's own result, marked stopped (#221)", async () => {
    let report: Parameters<SearchRun>[2] = () => {};
    const { run, calls } = manual();
    const c = new SearchController(
      (q, s, r) => {
        report = r;
        return run(q, s, r);
      },
      () => {},
    );
    const p = c.start("AV");
    report({
      progress: {
        files: 9,
        wordforms: 90,
        screened: 90,
        confirmed: 2,
        maybe: 40,
        confirming: { done: 3, total: 42 },
      },
    });
    c.cancel();
    expect(calls[0]?.signal.aborted).toBe(true);
    // Not cancelled yet: the engine is stopping its parse and will answer with what it has.
    expect(c.state.status).toBe("running");
    const stopped = { ...outcome(2), confirm: { survivors: 42, parsed: 3, stopped: true } };
    calls[0]?.settle({ ok: true, value: stopped });
    await p;
    expect(c.state).toMatchObject({ status: "done", outcome: stopped });
  });

  it("hits reach the page while survivors are parsed: progress every parse, a partial every 750 ms, a notify every 400 ms (M1)", async () => {
    vi.useFakeTimers();
    try {
      let report: Parameters<SearchRun>[2] = () => {};
      let finish: (r: Result<WorkspaceOutcome>) => void = () => {};
      const seen: { outcome: boolean; confirmed: number | undefined }[] = [];
      const c = new SearchController(
        (_q, _s, r) =>
          new Promise((resolve) => {
            report = r;
            finish = resolve;
          }),
        () =>
          seen.push({
            outcome: c.state.outcome !== undefined,
            confirmed: c.state.outcome?.counts.confirmed,
          }),
      );
      const p = c.start("AV");
      seen.length = 0;
      // 30 ms a parse; a progress report after each, a partial every 750 ms (what workspace-stream does).
      let lastPartial = 0;
      for (let parsed = 1; parsed <= 100; parsed++) {
        vi.setSystemTime(parsed * 30);
        const progress = {
          files: 9,
          wordforms: 90,
          screened: 90,
          confirmed: parsed,
          maybe: 0,
          confirming: { done: parsed, total: 100 },
        };
        if (parsed * 30 - lastPartial >= 750) {
          lastPartial = parsed * 30;
          report({ progress, partial: outcome(parsed) });
        } else report({ progress });
      }
      // Nearly every notification after the first partial carries hits; none that came after it lost them.
      const firstPartial = seen.findIndex((s) => s.outcome);
      expect(seen.length).toBeGreaterThan(3);
      expect(firstPartial).toBeGreaterThanOrEqual(0);
      expect(seen.slice(firstPartial).every((s) => s.outcome)).toBe(true);
      expect(seen.at(-1)?.confirmed).toBeGreaterThan(0);
      finish({ ok: true, value: outcome(100) });
      await p;
    } finally {
      vi.useRealTimers();
    }
  });

  it("maps a cancelled error from the run to cancelled", async () => {
    const c = new SearchController(
      async () => ({ ok: false, error: { code: "cancelled", message: "search cancelled" } }),
      () => {},
    );
    await c.start("x");
    expect(c.state.status).toBe("cancelled");
  });

  it("a new search aborts the running one and ignores its result", async () => {
    const { run, calls } = manual();
    const c = new SearchController(run, () => {});
    const first = c.start("one");
    const second = c.start("two");
    expect(calls[0]?.signal.aborted).toBe(true);
    calls[1]?.settle({ ok: true, value: outcome(2) });
    calls[0]?.settle({ ok: true, value: outcome(1) });
    await Promise.all([first, second]);
    expect(c.state).toMatchObject({ query: "two", status: "done", outcome: outcome(2) });
  });

  it("shows the hits so far and the progress while the run reports them, and keeps the scope", async () => {
    let finish: (r: Result<WorkspaceOutcome>) => void = () => {};
    let report: Parameters<SearchRun>[2] = () => {};
    const c = new SearchController(
      (_q, _s, r) =>
        new Promise((resolve) => {
          report = r;
          finish = resolve;
        }),
      () => {},
    );
    c.setScope("corpus/tam");
    const seen: number[] = [];
    const p = c.start("AV", (pr) => seen.push(pr.files));
    const progress = { files: 5, wordforms: 9, screened: 4, confirmed: 1, maybe: 0 };
    report({ progress, partial: outcome(1) });
    expect(c.state).toMatchObject({
      status: "running",
      scope: "corpus/tam",
      partial: true,
      progress,
      outcome: outcome(1),
    });
    expect(seen).toEqual([5]);
    finish({ ok: true, value: outcome(3) });
    await p;
    expect(c.state).toMatchObject({ status: "done", scope: "corpus/tam", outcome: outcome(3) });
    expect(c.state.partial).toBeUndefined();
    expect(c.state.progress).toBeUndefined();
  });

  it("cancel with nothing running does nothing", () => {
    const onChange = vi.fn();
    new SearchController(async () => ({ ok: true, value: outcome(0) }), onChange).cancel();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("replaceOutcome updates a finished search in place and ignores non-done states (#651)", async () => {
    const { run, calls } = manual();
    const onChange = vi.fn();
    const c = new SearchController(run, onChange, "tam");
    c.replaceOutcome(outcome(5));
    expect(c.state.outcome).toBeUndefined();
    expect(onChange).not.toHaveBeenCalled();
    const p = c.start("AV");
    calls[0]?.settle({ ok: true, value: outcome(2) });
    await p;
    onChange.mockClear();
    const reduced = outcome(1);
    c.replaceOutcome(reduced);
    expect(c.state).toMatchObject({ status: "done", outcome: reduced, project: "tam" });
    expect(onChange).toHaveBeenCalledTimes(1);
  });
});

describe("entryChoices", () => {
  const ws = [
    { id: "id", kind: "vern", isDefault: true },
    { id: "en", kind: "analysis", isDefault: true },
  ] as unknown as WsInfo[];
  const entry = (id: string, form: string, gloss: string, cat: string): Entry =>
    ({
      id,
      headword: { id: form },
      lexemeForm: { id: form },
      morphType: {},
      allomorphs: [],
      entryRefs: [],
      senses: [{ id: `${id}-s`, gloss: { en: gloss }, ...(cat ? { posAbbr: { en: cat } } : {}) }],
    }) as Entry;
  const entries = [
    entry("g1", "ga", "go", "v"),
    entry("g2", "gambar", "picture", "n"),
    entry("g3", "bagi", "for", ""),
    entry("g4", "kaki", "go-ahead", "n"),
  ];
  const index = {
    entryIds: () => entries.map((e) => e.id),
    entry: (id: string) => entries.find((e) => e.id === id),
    ws: () => ws,
  };

  it("delegates text searches to PanGloss lexiconSearch without scanning ProjectIndex", async () => {
    const entryIds = vi.fn(() => {
      throw new Error("should not scan index for text search");
    });
    const lexiconSearch = vi.fn(async () => ({
      ok: true as const,
      value: {
        rows: [
          {
            entryGuid: "g1",
            kind: "root" as const,
            form: "ga",
            citationForm: "ga-",
            gloss: "go",
            category: "v",
            matchedField: "form" as const,
            matchedSpans: [{ start: 0, end: 2 }],
            score: 0,
          },
          {
            entryGuid: "g2",
            kind: "root" as const,
            form: "gambar",
            gloss: "picture",
            category: "n",
            matchedField: "form" as const,
            matchedSpans: [{ start: 0, end: 2 }],
            score: 0.1,
          },
        ],
        totalMatched: 2,
        didYouMean: null,
        counts: { kind: {}, category: {}, slot: {} },
      },
    }));
    const noScan = { entryIds, entry: () => undefined, ws: () => ws };
    expect(await searchEntryChoices({ lexiconSearch }, noScan, { text: "ga" })).toEqual([
      { id: "g1", form: "ga-", category: "v", gloss: "go" },
      { id: "g2", form: "gambar", category: "n", gloss: "picture" },
    ]);
    expect(lexiconSearch).toHaveBeenCalledWith("ga", { limit: 12 });
    expect(entryIds).not.toHaveBeenCalled();
    expect(await searchEntryChoices({ lexiconSearch }, noScan, { text: "  " })).toEqual([]);
    expect(await searchEntryChoices(undefined, noScan, { text: "ga" })).toBeNull();
  });

  it("samples entries via PanGloss lexiconSearch when available, sorting plain-word glosses first", async () => {
    const lexiconSearch = vi.fn(async () => ({
      ok: true as const,
      value: {
        rows: [
          {
            entryGuid: "p1",
            kind: "root" as const,
            form: "kal",
            gloss: "PL",
            category: "n",
            matchedField: "form" as const,
            matchedSpans: [],
            score: 0,
          },
          {
            entryGuid: "g3",
            kind: "root" as const,
            form: "bagi",
            gloss: "for",
            matchedField: "form" as const,
            matchedSpans: [],
            score: 0,
          },
          {
            entryGuid: "g1",
            kind: "root" as const,
            form: "ga",
            gloss: "go",
            category: "v",
            matchedField: "form" as const,
            matchedSpans: [],
            score: 0,
          },
        ],
        totalMatched: 3,
        didYouMean: null,
        counts: { kind: {}, category: {}, slot: {} },
      },
    }));
    expect(
      (await searchEntryChoices({ lexiconSearch }, index, { sample: true }))?.map((c) => c.id),
    ).toEqual(["g1", "p1"]);
    expect(lexiconSearch).toHaveBeenCalledWith("", { kind: "root", limit: 50 });
  });

  it("prefixes msaGuid with msa: when entryGuid is absent, and falls back to index for sample on error or empty", async () => {
    const msaOnly = vi.fn(async () => ({
      ok: true as const,
      value: {
        rows: [
          {
            msaGuid: "m2",
            kind: "suffix" as const,
            form: "-kan",
            gloss: "CAUS",
            category: "v",
            matchedField: "form" as const,
            matchedSpans: [],
            score: 0,
          },
        ],
        totalMatched: 1,
        didYouMean: null,
        counts: { kind: {}, category: {}, slot: {} },
      },
    }));
    expect(await searchEntryChoices({ lexiconSearch: msaOnly }, index, { text: "kan" })).toEqual([
      { id: "msa:m2", form: "-kan", category: "v", gloss: "CAUS" },
    ]);

    const failing = vi.fn(async () => ({
      ok: false as const,
      error: { code: "unsupported_op", message: "no lexiconSearch" },
    }));
    expect(
      (await searchEntryChoices({ lexiconSearch: failing }, index, { sample: true }))?.map(
        (c) => c.id,
      ),
    ).toEqual(["g1", "g2", "g4"]);

    const empty = vi.fn(async () => ({
      ok: true as const,
      value: {
        rows: [],
        totalMatched: 0,
        didYouMean: null,
        counts: { kind: {}, category: {}, slot: {} },
      },
    }));
    expect(
      (await searchEntryChoices({ lexiconSearch: empty }, index, { sample: true }))?.map(
        (c) => c.id,
      ),
    ).toEqual(["g1", "g2", "g4"]);
  });

  it("samples entries that have a category and a meaning, for the 'nothing found' hint (#297)", () => {
    expect(entryChoices(index, { sample: true })?.map((c) => c.id)).toEqual(["g1", "g2", "g4"]);
  });

  it("puts plain-word meanings before grammar labels such as PL in the sample", () => {
    const labelled = [entry("p1", "kal", "PL", "n"), ...entries];
    const idx = {
      ...index,
      entryIds: () => labelled.map((e) => e.id),
      entry: (id: string) => labelled.find((e) => e.id === id),
    };
    expect(entryChoices(idx, { sample: true })?.map((c) => c.id)).toEqual(["g1", "g2", "g4", "p1"]);
  });

  it("finds one entry by id, and none for an unknown id", () => {
    expect(entryChoices(index, { id: "g2" })).toEqual([
      { id: "g2", form: "gambar", category: "n", gloss: "picture" },
    ]);
    expect(entryChoices(index, { id: "zz" })).toEqual([]);
  });

  it("hydrates entry:<id>:<msa> and msa:<id> to the matching sense", () => {
    const multi: Entry = {
      id: "e-multi",
      headword: { id: "ta-" },
      lexemeForm: { id: "ta-" },
      morphType: {},
      allomorphs: [],
      entryRefs: [],
      senses: [
        { id: "s1", msaId: "m1", gloss: { en: "TA1" }, posAbbr: { en: "v" } },
        { id: "s2", msaId: "m2", gloss: { en: "TA2" }, posAbbr: { en: "v" } },
      ],
    };
    const multiIdx = {
      entryIds: () => [multi.id],
      entry: (id: string) => (id === multi.id ? multi : undefined),
      ws: () => ws,
    };
    expect(entryChoices(multiIdx, { id: "entry:e-multi:m2" })).toEqual([
      { id: "entry:e-multi:m2", form: "ta-", category: "v", gloss: "TA2" },
    ]);
    expect(entryChoices(multiIdx, { id: "msa:m2" })).toEqual([
      { id: "msa:m2", form: "ta-", category: "v", gloss: "TA2" },
    ]);
  });

  it("hydrates Added stems from suppliedLexicon even when index holds over 500 roots", () => {
    const bigEntries = Array.from({ length: 600 }, (_, i) =>
      entry(`r${i}`, `stem${i}`, `gloss${i}`, "v"),
    );
    const bigIdx = {
      entryIds: () => bigEntries.map((e) => e.id),
      entry: (id: string) => bigEntries.find((e) => e.id === id),
      ws: () => ws,
    };
    const supplied = {
      schemaVersion: 2,
      grammarName: "tam",
      sourceGrammarFingerprint: "sha256_fake",
      glossLanguage: "en",
      signatures: [
        {
          id: "sig_v",
          pos: { id: "pos_v", label: "Verb" },
          features: [],
          mpr: [],
          canonicalEncoding: "Verb",
          entryCount: 1,
        },
      ],
      entries: [
        {
          id: "pgl_added_501",
          stem: "புது",
          gloss: "new",
          signatures: ["sig_v"],
          dateCreated: "2026-12-15 00:00:00.000",
          dateModified: "2026-12-15 00:00:00.000",
          authority: "supplied" as const,
          state: "active" as const,
        },
      ],
    };
    expect(entryChoices(bigIdx, { id: "entry:pgl_added_501" }, supplied)).toEqual([
      { id: "entry:pgl_added_501", form: "புது", category: "Verb", gloss: "new" },
    ]);
    expect(entryChoices(bigIdx, { id: "entry:sup_added_501" }, supplied)).toEqual([
      { id: "entry:sup_added_501", form: "புது", category: "Verb", gloss: "new" },
    ]);
  });

  it("is null, not empty, without an index, so the view can say no lexicon is loaded", async () => {
    expect(await searchEntryChoices(undefined, undefined, { text: "ga" })).toBeNull();
    expect(entryChoices(undefined, { id: "g1" })).toBeNull();
  });

  it("hydrates entry:, entry:<id>:<msa>, and msa: via engine.lexiconEntry without scanning ProjectIndex", async () => {
    const entryIds = vi.fn(() => {
      throw new Error("should not scan index for id hydration");
    });
    const entryLookup = vi.fn(() => {
      throw new Error("should not read ProjectIndex.entry for id hydration");
    });
    const noScan = { entryIds, entry: entryLookup, ws: () => [] };
    const lexiconEntry = vi.fn(async (opts?: { entryIds?: string[]; msaIds?: string[] }) => {
      if (opts?.entryIds?.includes("E-MULTI")) {
        return {
          ok: true as const,
          value: {
            entries: [
              {
                id: "e-multi",
                headword: { id: "ta-" },
                lexemeForm: { id: "ta-" },
                morphType: {},
                allomorphs: [],
                msas: [
                  { id: "m1", kind: "inflectional" as const },
                  { id: "m2", kind: "inflectional" as const },
                ],
                senses: [
                  { id: "s1", msaId: "m1", gloss: { en: "TA1" }, posAbbr: { en: "v" } },
                  { id: "s2", msaId: "m2", gloss: { en: "TA2" }, posAbbr: { en: "v" } },
                ],
              },
            ],
          },
        };
      }
      if (opts?.msaIds?.includes("m2")) {
        return {
          ok: true as const,
          value: {
            entries: [
              {
                id: "e-multi",
                headword: { id: "ta-" },
                lexemeForm: { id: "ta-" },
                morphType: {},
                allomorphs: [],
                msas: [{ id: "m2", kind: "inflectional" as const }],
                senses: [{ id: "s2", msaId: "m2", gloss: { en: "TA2" }, posAbbr: { en: "v" } }],
              },
            ],
          },
        };
      }
      return { ok: true as const, value: { entries: [] } };
    });
    const readyEngine = {
      state: {
        kind: "ready" as const,
        project: "/p",
        loadMs: 0,
        capabilities: ["lexiconEntry"],
        writingSystems: {
          vernacular: [{ tag: "id", default: true }],
          analysis: [{ tag: "en", default: true }],
        },
      },
      lexiconEntry,
    };

    expect(await searchEntryChoices(readyEngine, noScan, { id: "entry:E-MULTI:m2" })).toEqual([
      { id: "entry:E-MULTI:m2", form: "ta-", category: "v", gloss: "TA2" },
    ]);
    expect(lexiconEntry).toHaveBeenLastCalledWith({ entryIds: ["E-MULTI"] });

    expect(await searchEntryChoices(readyEngine, noScan, { id: "msa:m2" })).toEqual([
      { id: "msa:m2", form: "ta-", category: "v", gloss: "TA2" },
    ]);
    expect(lexiconEntry).toHaveBeenLastCalledWith({ msaIds: ["m2"] });

    const supplied = {
      schemaVersion: 2,
      grammarName: "tam",
      sourceGrammarFingerprint: "sha256_fake",
      glossLanguage: "en",
      signatures: [
        {
          id: "sig_v",
          pos: { id: "pos_v", label: "Verb" },
          features: [],
          mpr: [],
          canonicalEncoding: "Verb",
          entryCount: 1,
        },
      ],
      entries: [
        {
          id: "pgl_added_501",
          stem: "புது",
          gloss: "new",
          signatures: ["sig_v"],
          dateCreated: "2026-12-15 00:00:00.000",
          dateModified: "2026-12-15 00:00:00.000",
          authority: "supplied" as const,
          state: "active" as const,
        },
      ],
    };
    expect(
      await searchEntryChoices(readyEngine, noScan, { id: "entry:sup_added_501" }, supplied),
    ).toEqual([{ id: "entry:sup_added_501", form: "புது", category: "Verb", gloss: "new" }]);
    expect(entryIds).not.toHaveBeenCalled();
    expect(entryLookup).not.toHaveBeenCalled();
  });

  it("does not call lexiconEntry on an idle engine (no cold start) and falls back to index", async () => {
    const lexiconEntry = vi.fn();
    const idleEngine = { state: { kind: "idle" as const }, lexiconEntry };
    expect(await searchEntryChoices(idleEngine, index, { id: "g2" })).toEqual([
      { id: "g2", form: "gambar", category: "n", gloss: "picture" },
    ]);
    expect(lexiconEntry).not.toHaveBeenCalled();
  });

  it("rejects non-matching entries returned by lexiconEntry instead of falling back to entries[0]", async () => {
    const wrongEntry = {
      id: "other-entry",
      headword: { id: "wrong" },
      lexemeForm: { id: "wrong" },
      morphType: {},
      allomorphs: [],
      msas: [{ id: "m-other", kind: "stem" as const }],
      senses: [{ id: "s-other", msaId: "m-other", gloss: { en: "WRONG" }, posAbbr: { en: "n" } }],
    };
    const engine = {
      state: { kind: "ready" as const, project: "/p", loadMs: 0, capabilities: ["lexiconEntry"] },
      lexiconEntry: vi.fn(async () => ({ ok: true as const, value: { entries: [wrongEntry] } })),
    };
    expect(await searchEntryChoices(engine, index, { id: "entry:wanted-id" })).toEqual([]);
    expect(await searchEntryChoices(engine, index, { id: "msa:wanted-msa" })).toEqual([]);
  });
});
