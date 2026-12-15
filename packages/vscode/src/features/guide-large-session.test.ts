// A very large Guide under typing that never pauses (#433): the forced read's result reaches the features that publish
// findings and lines, against the version it was read at, and a closed document keeps nothing.
import type { Project } from "@vern/fwmd";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LargeReply, LargeRequest } from "./guide-large.ts";
import { LargeGuideReader, type WorkerLike } from "./guide-large-client.ts";
import { type LargeDoc, LargeGuideSession } from "./guide-large-session.ts";
import { publishAfterRead } from "./guide-publish.ts";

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
  return { workers, reader, session, doc };
}

describe("typing that never pauses (#433)", () => {
  afterEach(() => vi.useRealTimers());

  it("the forced read refreshes the outline, and diagnostics are not replaced with older-version findings", async () => {
    vi.useFakeTimers();
    const { workers, reader, session, doc } = setup();
    const key = doc.uri.toString();
    const outlines: { read: number; docNow: number }[] = [];
    const diagnostics: number[] = [];
    // What the guide does on a change: tell the reader, and ask for the read the outline and the diagnostics use.
    // A key every 700 ms for 14 s: never 1.5 s of quiet.
    for (let i = 0; i < 20; i++) {
      doc.version++;
      reader.touch(key);
      const asked = doc.version;
      void session
        .of(doc)
        .then((r) => r && outlines.push({ read: r.version, docNow: doc.version }));
      void publishAfterRead(doc, session.of(doc), (r) => diagnostics.push(r.version));
      expect(asked).toBe(doc.version);
      vi.advanceTimersByTime(700);
    }
    // Nothing was read before the 10 s maximum wait; then one read started.
    expect(workers).toHaveLength(1);
    expect(workers[0]?.sent).toHaveLength(1);
    workers[0]?.answerLast(7);
    await vi.advanceTimersByTimeAsync(0);
    // The outline got the read, which is older than the document ...
    expect(outlines).toHaveLength(1);
    expect(outlines[0]?.read).toBeGreaterThan(10);
    expect(outlines[0]?.read).toBeLessThan(doc.version);
    expect(session.done(key)?.version).toBe(outlines[0]?.read);
    expect(reader.forced).toBe(1);
    // ... and diagnostics were not replaced with its findings: they keep their last, which move with the text.
    expect(diagnostics).toEqual([]);
  });

  it("publishes a read made at the document's own version once typing pauses", async () => {
    vi.useFakeTimers();
    const { workers, reader, session, doc } = setup();
    const diagnostics: number[] = [];
    reader.touch(doc.uri.toString());
    const p = publishAfterRead(doc, session.of(doc), (r) => diagnostics.push(r.version));
    vi.advanceTimersByTime(1500);
    workers[0]?.answerLast(1);
    expect(await p).toBe(true);
    expect(diagnostics).toEqual([doc.version]);
  });

  it("keeps nothing for a document that closes while a forced read is running", async () => {
    vi.useFakeTimers();
    const { workers, reader, session, doc } = setup();
    const key = doc.uri.toString();
    reader.touch(key);
    const p = session.of(doc);
    vi.advanceTimersByTime(10_000);
    expect(workers[0]?.sent).toHaveLength(1);
    // The document closes (the guide's onDidCloseTextDocument): the running read is cancelled and nothing is written.
    doc.isClosed = true;
    session.forget(key);
    expect(workers[0]?.terminated).toBe(true);
    workers[0]?.answerLast(1);
    expect(await p).toBeUndefined();
    expect(session.done(key)).toBeUndefined();
  });
});
