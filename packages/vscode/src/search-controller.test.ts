import type { Result, WorkspaceOutcome } from "@vern/engine";
import type { Entry, WsInfo } from "@vern/fieldworks/types";
import { describe, expect, it, vi } from "vitest";
import { entryChoices, SearchController, type SearchRun } from "./search-controller.ts";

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
  projectsLeftOut: [],
  resolved: [],
  omitted: { files: 0, oversize: 0, overTotal: 0 },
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
  it("goes idle, running, done and tells the view each time", async () => {
    const { run, calls } = manual();
    const onChange = vi.fn();
    const c = new SearchController(run, onChange, "Indo");
    expect(c.state).toEqual({ query: "", status: "idle", project: "Indo" });
    const p = c.start("AV");
    expect(c.state).toEqual({ query: "AV", status: "running", project: "Indo" });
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
    expect(c.state).toEqual({ query: "AV", status: "cancelled" });
    calls[0]?.settle({ ok: true, value: outcome(9) });
    await p;
    expect(c.state.status).toBe("cancelled");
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

  it("lists entries as form, category and gloss; form prefix first, then gloss prefix, then form contains", () => {
    expect(entryChoices(index, { text: "ga" })).toEqual([
      { id: "g1", form: "ga", category: "v", gloss: "go" },
      { id: "g2", form: "gambar", category: "n", gloss: "picture" },
    ]);
    expect(entryChoices(index, { text: "go" })?.map((c) => c.id)).toEqual(["g1", "g4"]);
    expect(entryChoices(index, { text: "agi" })?.map((c) => c.id)).toEqual(["g3"]);
  });

  it("matches a gloss that starts with the text, ignoring case, and nothing for empty text", () => {
    expect(entryChoices(index, { text: "PICT" })?.map((c) => c.id)).toEqual(["g2"]);
    expect(entryChoices(index, { text: "  " })).toEqual([]);
  });

  it("finds one entry by id, and none for an unknown id", () => {
    expect(entryChoices(index, { id: "g2" })).toEqual([
      { id: "g2", form: "gambar", category: "n", gloss: "picture" },
    ]);
    expect(entryChoices(index, { id: "zz" })).toEqual([]);
  });

  it("is null, not empty, without an index, so the view can say no lexicon is loaded", () => {
    expect(entryChoices(undefined, { text: "ga" })).toBeNull();
    expect(entryChoices(undefined, { id: "g1" })).toBeNull();
  });
});
