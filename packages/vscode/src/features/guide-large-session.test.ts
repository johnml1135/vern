// A very large Guide under typing that never pauses (#433): the forced read's result reaches the features that publish
// findings and lines, against the version it was read at, and a closed document keeps nothing.
import type { Project } from "@vern/fwmd";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LargeReply, LargeRequest } from "./guide-large.ts";
import { LargeGuideReader, type WorkerLike } from "./guide-large-client.ts";
import { type LargeDoc, LargeGuideSession } from "./guide-large-session.ts";
import { debounced, refreshTimings } from "./guide-query-refresh.ts";

const project = { writingSystems: {} } as unknown as Project;

class Worker implements WorkerLike {
  sent: LargeRequest[] = [];
  terminated = false;
  #msg: ((m: LargeReply) => void) | undefined;
  postMessage(m: LargeRequest) {
    this.sent.push(m);
  }
  on(event: string, fn: never) {
    if (event === "message") this.#msg = fn;
  }
  terminate() {
    this.terminated = true;
  }
  answerLast(tag: number) {
    const id = this.sent.at(-1)?.id ?? 0;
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

class FakeDoc implements LargeDoc {
  version = 1;
  isClosed = false;
  readonly uri = { toString: () => "file:///big.fw.md" };
  getText() {
    return `text of version ${this.version}`;
  }
}

function setup() {
  const workers: Worker[] = [];
  const t = refreshTimings(100_000);
  const reader = new LargeGuideReader(
    () => {
      const w = new Worker();
      workers.push(w);
      return w;
    },
    () => {},
    1500,
    10_000,
  );
  const session = new LargeGuideSession(reader, () => project);
  const doc = new FakeDoc();
  return { workers, reader, session, doc, t };
}

describe("typing that never pauses (#433)", () => {
  afterEach(() => vi.useRealTimers());

  it("publishes the forced read's findings against the version it was read at, and the lines of that version", async () => {
    vi.useFakeTimers();
    const { workers, reader, session, doc, t } = setup();
    const published: { read: number; docNow: number; lines: number[] }[] = [];
    // What the guide does on a change: tell the reader, and refresh on the debounce the very large Guide uses.
    const refresh = debounced(
      () =>
        void session.publish(doc, (r) =>
          published.push({ read: r.version, docNow: doc.version, lines: r.analysis.startLines }),
        ),
      t.delayMs,
      t.maxWaitMs,
    );
    // A key every 700 ms for 14 s: never 1.5 s of quiet.
    for (let i = 0; i < 20; i++) {
      doc.version++;
      reader.touch(doc.uri.toString());
      refresh();
      vi.advanceTimersByTime(700);
    }
    expect(workers).toHaveLength(1);
    workers[0]?.answerLast(7);
    await vi.advanceTimersByTimeAsync(0);
    expect(published).toHaveLength(1);
    const got = published[0];
    expect(got?.read).toBeLessThan(doc.version);
    // Read after about 10 s of typing (a key every 700 ms), not at the end of it.
    expect(got?.read).toBeGreaterThan(10);
    expect(got?.lines).toEqual([7]);
    // The lines of the version that was read, not the live document's.
    expect(session.done(doc.uri.toString())?.analysis.startLines).toEqual([7]);
    expect(session.done(doc.uri.toString())?.version).toBe(got?.read);
    expect(reader.forced).toBe(1);
  });

  it("keeps nothing for a document that closes while a forced read is running", async () => {
    vi.useFakeTimers();
    const { workers, reader, session, doc } = setup();
    const published: number[] = [];
    reader.touch(doc.uri.toString());
    const p = session.publish(doc, (r) => published.push(r.version));
    vi.advanceTimersByTime(10_000);
    expect(workers[0]?.sent).toHaveLength(1);
    // The document closes (the guide's onDidCloseTextDocument): the running read is cancelled and nothing is written.
    doc.isClosed = true;
    session.forget(doc.uri.toString());
    expect(workers[0]?.terminated).toBe(true);
    workers[0]?.answerLast(1);
    expect(await p).toBe(false);
    expect(published).toEqual([]);
    expect(session.done(doc.uri.toString())).toBeUndefined();
  });

  it("publishes nothing for a document that closed during the read", async () => {
    const { workers, session, doc } = setup();
    const published: number[] = [];
    const p = session.publish(doc, (r) => published.push(r.version));
    doc.isClosed = true;
    workers[0]?.answerLast(1);
    expect(await p).toBe(false);
    expect(published).toEqual([]);
  });
});
