// Very large Guides are read off the host thread (#264): the analysis is small, and the client keeps only the newest request.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type Finding, type Project, readGuide } from "@vern/fwmd";
import { afterEach, describe, expect, it, vi } from "vitest";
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
import { LargeGuideReader, type WorkerLike } from "./guide-large-client.ts";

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

describe("LargeGuideReader", () => {
  it("runs one parse at a time, and a newer request cancels the running read and drops one waiting", async () => {
    const w = new FakeWorker();
    const r = new LargeGuideReader(() => w);
    const v1 = r.analyse("a", 1, "t1", project);
    expect(w.sent.map((m) => m.text)).toEqual(["t1"]);
    const v2 = r.analyse("a", 2, "t2", project);
    const v3 = r.analyse("a", 3, "t3", project);
    expect(await v1).toBeUndefined();
    expect(await v2).toBeUndefined();
    expect(w.sent.map((m) => m.text)).toEqual(["t1", "t2", "t3"]);
    w.answer(3, 3);
    expect((await v3)?.startLines[0]).toBe(3);
    expect(r.started).toBe(3);
    expect(r.cancelled).toBe(2);
  });
  it("answers the newest version of each document and survives a worker error", async () => {
    const w = new FakeWorker();
    const r = new LargeGuideReader(() => w);
    const p = r.analyse("a", 1, "t", project);
    w.answer(1, 7);
    expect((await p)?.startLines[0]).toBe(7);
    r.forget("a");
    const q = r.analyse("b", 1, "u", project);
    r.dispose();
    expect(await q).toBeUndefined();
  });

  it("starts the worker again after a crash and reads once more", async () => {
    const made: FakeWorker[] = [];
    const failures: string[] = [];
    const r = new LargeGuideReader(
      () => {
        const w = new FakeWorker();
        made.push(w);
        return w;
      },
      (key, message) => failures.push(`${key}: ${message}`),
    );
    const p = r.analyse("a", 1, "t", project);
    made[0]?.crash("worker died");
    // The crashed worker is gone, a new one has the same text.
    expect(made).toHaveLength(2);
    expect(made[0]?.terminated).toBe(true);
    expect(made[1]?.sent.map((m) => m.text)).toEqual(["t"]);
    made[1]?.answer(2, 5);
    expect((await p)?.startLines[0]).toBe(5);
    expect(failures).toEqual([]);
  });
  it("reports a read that fails twice, once, and reads the next version afresh", async () => {
    const made: FakeWorker[] = [];
    const failures: string[] = [];
    const r = new LargeGuideReader(
      () => {
        const w = new FakeWorker();
        made.push(w);
        return w;
      },
      (key, message) => failures.push(`${key}: ${message}`),
    );
    const p = r.analyse("a", 1, "t", project);
    made[0]?.crash("first");
    made[1]?.fail(2, "second");
    expect(await p).toBeUndefined();
    expect(failures).toEqual(["a: second"]);
    const q = r.analyse("a", 2, "u", project);
    expect(made).toHaveLength(3);
    made[2]?.answer(3, 9);
    expect((await q)?.startLines[0]).toBe(9);
  });
  it("treats a worker that exits without an error as a failed read", async () => {
    const made: FakeWorker[] = [];
    const failures: string[] = [];
    const r = new LargeGuideReader(
      () => {
        const w = new FakeWorker();
        made.push(w);
        return w;
      },
      (key, message) => failures.push(`${key}: ${message}`),
    );
    const p = r.analyse("a", 1, "t", project);
    made[0]?.exit(1);
    expect(made).toHaveLength(2);
    made[1]?.exit(2);
    expect(await p).toBeUndefined();
    expect(failures).toEqual(["a: the worker exited (code 2)"]);
  });

  describe("while the document is being typed in (#433)", () => {
    afterEach(() => vi.useRealTimers());

    it("never decodes a read a newer version replaced: the running read is cancelled, not received", async () => {
      const made: FakeWorker[] = [];
      const r = new LargeGuideReader(() => {
        const w = new FakeWorker();
        made.push(w);
        return w;
      });
      const v1 = r.analyse("a", 1, "t1", project);
      const v2 = r.analyse("a", 2, "t2", project);
      expect(await v1).toBeUndefined();
      expect(made[0]?.terminated).toBe(true);
      expect(made[1]?.sent.map((m) => m.text)).toEqual(["t2"]);
      // The old worker's answer, if it was already on its way, is ignored.
      made[0]?.answer(1, 1);
      made[1]?.answer(2, 2);
      expect((await v2)?.startLines[0]).toBe(2);
      expect({ cancelled: r.cancelled, staleDecoded: r.staleDecoded }).toEqual({
        cancelled: 1,
        staleDecoded: 0,
      });
    });
    it("cancels the running read when the document changes, and starts the next only after the quiet time", async () => {
      vi.useFakeTimers();
      const made: FakeWorker[] = [];
      const r = new LargeGuideReader(
        () => {
          const w = new FakeWorker();
          made.push(w);
          return w;
        },
        () => {},
        1500,
      );
      const v1 = r.analyse("a", 1, "t1", project);
      expect(made[0]?.sent).toHaveLength(1);
      r.touch("a");
      expect(await v1).toBeUndefined();
      expect(made[0]?.terminated).toBe(true);
      const v2 = r.analyse("a", 2, "t2", project);
      expect(made).toHaveLength(1);
      vi.advanceTimersByTime(1000);
      r.touch("a");
      vi.advanceTimersByTime(1499);
      expect(made).toHaveLength(1);
      vi.advanceTimersByTime(1);
      expect(made[1]?.sent.map((m) => m.text)).toEqual(["t2"]);
      made[1]?.answer(2, 2);
      expect((await v2)?.startLines[0]).toBe(2);
      expect(r.staleDecoded).toBe(0);
    });
    it("reads a document nobody has typed in at once", () => {
      const w = new FakeWorker();
      const r = new LargeGuideReader(
        () => w,
        () => {},
        1500,
      );
      void r.analyse("a", 1, "t", project);
      expect(w.sent).toHaveLength(1);
    });
    it("reads on the maximum wait although typing never pauses, and typing does not cancel that read (#433)", async () => {
      vi.useFakeTimers();
      const made: FakeWorker[] = [];
      const Reader = LargeGuideReader as unknown as new (
        make: () => WorkerLike,
        failed: () => void,
        settleMs: number,
        maxWaitMs: number,
      ) => LargeGuideReader;
      const r = new Reader(
        () => {
          const w = new FakeWorker();
          made.push(w);
          return w;
        },
        () => {},
        1500,
        10_000,
      );
      r.touch("a");
      const v1 = r.analyse("a", 1, "t1", project);
      // A key every second: the document is never quiet for 1.5 s.
      for (let s = 0; s < 9; s++) {
        vi.advanceTimersByTime(1000);
        r.touch("a");
      }
      expect(made).toHaveLength(0);
      vi.advanceTimersByTime(1000);
      expect(made[0]?.sent.map((m) => m.text)).toEqual(["t1"]);
      r.touch("a");
      expect(made[0]?.terminated).toBe(false);
      made[0]?.answer(1, 1);
      expect((await v1)?.startLines[0]).toBe(1);
      expect((r as unknown as { forced: number }).forced).toBe(1);
    });
    it("answers a request for a version older than one already asked for at once, and leaves the newer read alone", async () => {
      const made: FakeWorker[] = [];
      const r = new LargeGuideReader(() => {
        const w = new FakeWorker();
        made.push(w);
        return w;
      });
      const v2 = r.analyse("a", 2, "t2", project);
      expect(await r.analyse("a", 1, "t1", project)).toBeUndefined();
      expect(made[0]?.terminated).toBe(false);
      expect(made[0]?.sent.map((m) => m.text)).toEqual(["t2"]);
      made[0]?.answer(1, 2);
      expect((await v2)?.startLines[0]).toBe(2);
    });
  });
});
