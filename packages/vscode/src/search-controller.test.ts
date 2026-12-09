import type { Result, WorkspaceOutcome } from "@vern/engine";
import { describe, expect, it, vi } from "vitest";
import { SearchController, type SearchRun } from "./search-controller.ts";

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
  omitted: { files: 0, oversize: 0, overTotal: 0, listingCapped: false },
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

  it("cancel with nothing running does nothing", () => {
    const onChange = vi.fn();
    new SearchController(async () => ({ ok: true, value: outcome(0) }), onChange).cancel();
    expect(onChange).not.toHaveBeenCalled();
  });
});
