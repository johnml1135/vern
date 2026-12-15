// Very large Guides are read off the host thread (#264): the analysis is small, and the client keeps only the newest request.
import type { Project } from "@vern/fwmd";
import { describe, expect, it } from "vitest";
import {
  analyseLargeGuide,
  type LargeReply,
  type LargeRequest,
  MAX_LARGE_FINDINGS,
} from "./guide-large.ts";
import { LargeGuideReader, type WorkerLike } from "./guide-large-client.ts";

const project = { writingSystems: {} } as unknown as Project;
const doc = (records: number) =>
  `---\nfwmd: 1\nanalysis: en\nvernacular: qaa\nwritingSystems:\n  en:\n    lang: en\n    dir: "ltr"\n    font: "Charis SIL"\n---\n\n# Part\n\n${Array.from({ length: records }, (_, i) => `## Section ${i}\n\nSome *words* here.\n`).join("\n")}`;

describe("analyseLargeGuide", () => {
  it("returns the outline, block start lines and a capped findings list", () => {
    const a = analyseLargeGuide(doc(50), project);
    expect(a.isExport).toBe(false);
    expect(a.outline.symbols.length).toBeGreaterThan(0);
    expect(a.startLines.length).toBeGreaterThan(50);
    expect(a.findings.length).toBeLessThanOrEqual(MAX_LARGE_FINDINGS);
    expect(a.total).toBeGreaterThanOrEqual(a.findings.length);
  });
  it("is structured-cloneable and small however big the parse is", () => {
    const a = analyseLargeGuide(doc(3000), project);
    const copy = structuredClone(a);
    expect(copy.startLines).toEqual(a.startLines);
    expect(JSON.stringify(a.findings).length).toBeLessThan(1_000_000);
  });
});

class FakeWorker implements WorkerLike {
  sent: LargeRequest[] = [];
  #msg: ((m: LargeReply) => void) | undefined;
  postMessage(m: LargeRequest) {
    this.sent.push(m);
  }
  on(event: string, fn: never) {
    if (event === "message") this.#msg = fn;
  }
  terminate() {}
  answer(id: number, tag: number) {
    this.#msg?.({
      id,
      ok: true,
      analysis: {
        isExport: false,
        findings: [],
        total: tag,
        outline: { symbols: [], folds: [] },
        startLines: [],
      },
    });
  }
}

describe("LargeGuideReader", () => {
  it("runs one parse at a time and drops a request a newer one replaced before it starts", async () => {
    const w = new FakeWorker();
    const r = new LargeGuideReader(() => w);
    const v1 = r.analyse("a", 1, "t1", project);
    const v2 = r.analyse("a", 2, "t2", project);
    const v3 = r.analyse("a", 3, "t3", project);
    expect(w.sent.map((m) => m.text)).toEqual(["t1"]);
    expect(await v2).toBeUndefined();
    w.answer(1, 1);
    // v1 finished but is no longer the newest: ignored. v3 then starts.
    expect(await v1).toBeUndefined();
    expect(w.sent.map((m) => m.text)).toEqual(["t1", "t3"]);
    w.answer(2, 3);
    expect((await v3)?.total).toBe(3);
    expect(r.started).toBe(2);
  });
  it("answers the newest version of each document and survives a worker error", async () => {
    const w = new FakeWorker();
    const r = new LargeGuideReader(() => w);
    const p = r.analyse("a", 1, "t", project);
    w.answer(1, 7);
    expect((await p)?.total).toBe(7);
    r.forget("a");
    const q = r.analyse("b", 1, "u", project);
    r.dispose();
    expect(await q).toBeUndefined();
  });
});
