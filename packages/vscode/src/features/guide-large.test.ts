// Very large Guides are read off the host thread (#264): the analysis is small, and an aborted read ends its worker.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type Finding, type Project, readGuide } from "@vern/fwmd";
import { describe, expect, it } from "vitest";
import { GUIDE_PARSE } from "./guide-format.ts";
import {
  analyseLargeGuide,
  capFindings,
  fromPlainRead,
  type LargeReply,
  type LargeRequest,
  MAX_LARGE_FINDINGS,
  toPlainRead,
} from "./guide-large.ts";
import { LargeGuideWorker, type WorkerLike } from "./guide-large-client.ts";

const project = { writingSystems: {} } as unknown as Project;
const doc = (records: number) =>
  `---\nfwmd: 1\nanalysis: en\nvernacular: qaa\nwritingSystems:\n  en:\n    lang: en\n    dir: "ltr"\n    font: "Charis SIL"\n---\n\n# Part\n\n${Array.from({ length: records }, (_, i) => `## Section ${i}\n\nSome *words* here.\n`).join("\n")}`;

describe("analyseLargeGuide", () => {
  it("returns the read as plain data with the outline and block start lines", () => {
    const text = doc(50);
    const a = analyseLargeGuide(text, project);
    expect(a.outline.symbols.length).toBeGreaterThan(0);
    expect(a.startLines.length).toBeGreaterThan(50);
    const back = fromPlainRead(structuredClone(a.read), text);
    expect(back.document).toEqual(
      readGuide(text, { ...GUIDE_PARSE, exportProject: project }).document,
    );
    expect(back.sourceLine(7)).toBe(7);
  });
  it("round-trips a whole-Guide export, its converted text and its line map", () => {
    const text = readFileSync(
      join(process.cwd(), "packages/fwmd/test/guides/export-small.fw.md"),
      "utf8",
    );
    const direct = readGuide(text, GUIDE_PARSE);
    expect(direct.isExport).toBe(true);
    const back = fromPlainRead(structuredClone(toPlainRead(direct)), text);
    expect(back.isExport).toBe(true);
    expect(back.text).toBe(direct.text);
    expect(back.document).toEqual(direct.document);
    const lines = direct.text.split("\n").length;
    for (let i = -1; i <= lines; i++) expect(back.sourceLine(i)).toBe(direct.sourceLine(i));
  });
  it("caps findings at the most serious", () => {
    const f = (i: number, severity: "error" | "warning" | "suggestion") =>
      ({
        id: "x",
        severity,
        message: "m",
        range: { start: { line: i, character: 0 }, end: { line: i, character: 1 } },
      }) as Finding;
    const all = Array.from({ length: 5000 }, (_, i) => f(i, i === 4000 ? "error" : "suggestion"));
    const kept = capFindings(all);
    expect(kept).toHaveLength(MAX_LARGE_FINDINGS);
    expect(kept[0]?.range.start.line).toBe(4000);
    expect(capFindings(all.slice(0, 3))).toHaveLength(3);
  });
});

class FakeWorker implements WorkerLike {
  sent: LargeRequest[] = [];
  #msg: ((m: LargeReply) => void) | undefined;
  #err: ((e: Error) => void) | undefined;
  #exit: ((code: number) => void) | undefined;
  terminated = false;
  postMessage(m: LargeRequest) {
    this.sent.push(m);
  }
  on(event: string, fn: never) {
    if (event === "message") this.#msg = fn;
    if (event === "error") this.#err = fn;
    if (event === "exit") this.#exit = fn;
  }
  terminate() {
    this.terminated = true;
  }
  exit(code = 1) {
    this.#exit?.(code);
  }
  crash(message = "boom") {
    this.#err?.(new Error(message));
  }
  fail(id: number, error: string) {
    this.#msg?.({ id, ok: false, error });
  }
  answer(id: number, tag: number) {
    this.#msg?.({
      id,
      ok: true,
      analysis: {
        read: { isExport: false, document: { findings: [], blocks: [] } as never },
        outline: { symbols: [], folds: [] },
        startLines: [tag],
        labels: [],
      },
    });
  }
}

const never = new AbortController().signal;
/** Lets the worker client's promise steps run (it retries and starts the next read on the next microtask). */
const tick = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
};
const makeWorkers = () => {
  const made: FakeWorker[] = [];
  const failures: string[] = [];
  const worker = new LargeGuideWorker(
    () => {
      const w = new FakeWorker();
      made.push(w);
      return w;
    },
    (key, message) => failures.push(`${key}: ${message}`),
  );
  return { made, failures, worker };
};

describe("LargeGuideWorker", () => {
  it("reads one document after another on one worker", async () => {
    const { made, worker } = makeWorkers();
    const a = worker.analyse("a", "t1", project, never);
    const b = worker.analyse("b", "t2", project, never);
    expect(made[0]?.sent.map((m) => m.text)).toEqual(["t1"]);
    made[0]?.answer(1, 7);
    expect((await a)?.startLines[0]).toBe(7);
    await tick();
    expect(made[0]?.sent.map((m) => m.text)).toEqual(["t1", "t2"]);
    made[0]?.answer(2, 8);
    expect((await b)?.startLines[0]).toBe(8);
    expect(made).toHaveLength(1);
  });

  it("an aborted read ends its worker and answers undefined; the worker's late answer is ignored", async () => {
    const { made, worker } = makeWorkers();
    const abort = new AbortController();
    const p = worker.analyse("a", "t1", project, abort.signal);
    abort.abort();
    expect(await p).toBeUndefined();
    expect(made[0]?.terminated).toBe(true);
    made[0]?.answer(1, 1);
    const q = worker.analyse("a", "t2", project, never);
    expect(made).toHaveLength(2);
    made[1]?.answer(2, 2);
    expect((await q)?.startLines[0]).toBe(2);
  });

  it("skips a read that was aborted while it waited for the worker", async () => {
    const { made, worker } = makeWorkers();
    const abort = new AbortController();
    const first = worker.analyse("a", "t1", project, never);
    const second = worker.analyse("b", "t2", project, abort.signal);
    abort.abort();
    made[0]?.answer(1, 1);
    await first;
    expect(await second).toBeUndefined();
    expect(made[0]?.sent.map((m) => m.text)).toEqual(["t1"]);
  });

  it("starts the worker again after a crash and reads once more", async () => {
    const { made, failures, worker } = makeWorkers();
    const p = worker.analyse("a", "t", project, never);
    made[0]?.crash("worker died");
    await tick();
    expect(made).toHaveLength(2);
    expect(made[0]?.terminated).toBe(true);
    expect(made[1]?.sent.map((m) => m.text)).toEqual(["t"]);
    made[1]?.answer(2, 5);
    expect((await p)?.startLines[0]).toBe(5);
    expect(failures).toEqual([]);
  });

  it("reports a read that fails twice, once, and reads the next one afresh", async () => {
    const { made, failures, worker } = makeWorkers();
    const p = worker.analyse("a", "t", project, never);
    made[0]?.crash("first");
    await tick();
    made[1]?.fail(2, "second");
    expect(await p).toBeUndefined();
    expect(failures).toEqual(["a: second"]);
    await tick();
    const q = worker.analyse("a", "u", project, never);
    expect(made).toHaveLength(3);
    made[2]?.answer(3, 9);
    expect((await q)?.startLines[0]).toBe(9);
  });

  it("treats a worker that exits without an error as a failed read", async () => {
    const { made, failures, worker } = makeWorkers();
    const p = worker.analyse("a", "t", project, never);
    made[0]?.exit(1);
    await tick();
    expect(made).toHaveLength(2);
    made[1]?.exit(2);
    expect(await p).toBeUndefined();
    expect(failures).toEqual(["a: the worker exited (code 2)"]);
  });
});
