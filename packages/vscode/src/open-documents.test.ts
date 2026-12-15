import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type DocumentReader,
  type DocumentView,
  type OpenDocument,
  OpenDocuments,
  quietMs,
} from "./open-documents.ts";

/** An editor document that tests edit by hand. `reopen` makes the new document VS Code makes for a file opened again. */
class FakeDoc implements DocumentView {
  version = 1;
  text: string;
  readonly uri = { toString: () => this.path };
  readonly path: string;
  constructor(path: string, text: string) {
    this.path = path;
    this.text = text;
  }
  get lineCount() {
    return this.text.split("\n").length;
  }
  getText() {
    return this.text;
  }
  edit(text: string) {
    this.text = text;
    this.version++;
  }
}

interface Call {
  text: string;
  signal: AbortSignal;
  finish(value: string | undefined): void;
}

/** A reader whose reads finish when the test says so. `settle` and `maxWait` are the reader's own times. */
function fakeReader(settle = 0, maxWait = Number.POSITIVE_INFINITY) {
  const calls: Call[] = [];
  const reader: DocumentReader<string> = {
    settleMs: () => settle,
    maxWaitMs: () => maxWait,
    read: ({ text }, signal) =>
      new Promise((resolve) => {
        const call: Call = { text, signal, finish: resolve };
        signal.addEventListener("abort", () => resolve(undefined));
        calls.push(call);
      }),
  };
  return { reader, calls };
}

function setup(settle = 0, maxWait = Number.POSITIVE_INFINITY) {
  const { reader, calls } = fakeReader(settle, maxWait);
  const closed: string[] = [];
  const logged: string[] = [];
  const docs = new OpenDocuments<FakeDoc, string, { n: number }>({
    reader,
    newState: () => ({ n: 0 }),
    log: (l) => logged.push(l),
  });
  docs.onClose((d) => closed.push(`${d.key}@${d.version}`));
  const quiet: string[] = [];
  docs.onQuiet((d) => quiet.push(`${d.key}@${d.version}`));
  return { docs, calls, closed, quiet, logged };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("OpenDocuments", () => {
  it("runs consumers at open and once after the quiet period, not on every key", () => {
    const { docs, quiet } = setup();
    const doc = new FakeDoc("a", "one");
    docs.open(doc);
    expect(quiet).toEqual(["a@1"]);
    for (let i = 0; i < 5; i++) {
      doc.edit(`one ${i}`);
      docs.change(doc);
      vi.advanceTimersByTime(100);
    }
    expect(quiet).toEqual(["a@1"]);
    vi.advanceTimersByTime(quietMs(1));
    expect(quiet).toEqual(["a@1", "a@6"]);
  });

  it("scales the quiet period with the document: 300 ms up to 800 ms", () => {
    expect(quietMs(10)).toBe(300);
    expect(quietMs(1_600)).toBe(300);
    expect(quietMs(10_000)).toBe(500);
    expect(quietMs(500_000)).toBe(800);
  });

  it("aborts the run's signal on an edit and on close", () => {
    const { docs } = setup();
    const doc = new FakeDoc("a", "one");
    docs.open(doc);
    const rec = docs.get("a") as OpenDocument<FakeDoc, string, { n: number }>;
    const first = rec.signal;
    doc.edit("two");
    docs.change(doc);
    expect(first.aborted).toBe(true);
    const second = rec.signal;
    expect(second.aborted).toBe(false);
    docs.close("a");
    expect(second.aborted).toBe(true);
  });

  it("answers a read once per version and shares it between callers", async () => {
    const { docs, calls } = setup();
    const doc = new FakeDoc("a", "one");
    docs.open(doc);
    const x = docs.read("a", 1);
    const y = docs.read("a", 1);
    expect(calls).toHaveLength(1);
    calls[0]?.finish("read of one");
    expect(await x).toEqual({ value: "read of one", version: 1 });
    expect(await y).toEqual({ value: "read of one", version: 1 });
    expect(await docs.read("a", 1)).toEqual({ value: "read of one", version: 1 });
    expect(calls).toHaveLength(1);
  });

  it("drops a late result for an old version: the read answers undefined and publishes nothing", async () => {
    const { docs, calls } = setup();
    const doc = new FakeDoc("a", "one");
    docs.open(doc);
    const rec = docs.get("a") as OpenDocument<FakeDoc, string, { n: number }>;
    const old = docs.read("a", 1);
    const published: string[] = [];
    const late = old.then((r) => {
      if (r) rec.publish(1, () => published.push(r.value));
      return r;
    });
    doc.edit("two");
    docs.change(doc);
    // The run for version 1 was aborted; even a reader that answers anyway is not published.
    calls[0]?.finish("read of one");
    expect(await late).toBeUndefined();
    expect(published).toEqual([]);
    expect(rec.publish(1, () => published.push("late"))).toBe(false);
    expect(rec.isCurrent(2)).toBe(true);
    const fresh = docs.read("a", 2);
    calls[1]?.finish("read of two");
    expect(await fresh).toEqual({ value: "read of two", version: 2 });
  });

  it("answers undefined for a version the document has moved past", async () => {
    const { docs } = setup();
    const doc = new FakeDoc("a", "one");
    docs.open(doc);
    doc.edit("two");
    docs.change(doc);
    expect(await docs.read("a", 1)).toBeUndefined();
  });

  it("close aborts the read, stops the timers and forgets the record", async () => {
    const { docs, calls, closed, quiet } = setup();
    const doc = new FakeDoc("a", "one");
    docs.open(doc);
    const pending = docs.read("a", 1);
    doc.edit("two");
    docs.change(doc);
    const second = docs.read("a", 2);
    docs.close("a");
    expect(await pending).toBeUndefined();
    expect(await second).toBeUndefined();
    expect(calls[0]?.signal.aborted).toBe(true);
    expect(closed).toEqual(["a@2"]);
    vi.advanceTimersByTime(10_000);
    expect(quiet).toEqual(["a@1"]);
    expect(docs.get("a")).toBeUndefined();
    expect(await docs.read("a", 2)).toBeUndefined();
  });

  it("edit, close, reopen, edit: the new record is fresh and the old document cannot reach it (#454)", async () => {
    const { docs, calls, quiet } = setup();
    const first = new FakeDoc("a", "one");
    docs.open(first);
    const old = docs.get("a") as OpenDocument<FakeDoc, string, { n: number }>;
    old.state.n = 7;
    first.edit("two");
    docs.change(first);
    docs.close("a");

    const second = new FakeDoc("a", "again");
    docs.open(second);
    const rec = docs.get("a") as OpenDocument<FakeDoc, string, { n: number }>;
    expect(rec).not.toBe(old);
    expect(rec.state.n).toBe(0);
    expect(rec.view).toBe(second);

    // The quiet-period timer the first document left behind does not fire into the new record.
    second.edit("again!");
    docs.change(second);
    vi.advanceTimersByTime(quietMs(1) - 1);
    expect(quiet).toEqual(["a@1", "a@1"]);
    vi.advanceTimersByTime(1);
    expect(quiet).toEqual(["a@1", "a@1", "a@2"]);
    expect(rec.view).toBe(second);

    const read = docs.read("a", 2);
    expect(calls.at(-1)?.text).toBe("again!");
    calls.at(-1)?.finish("read of again");
    expect(await read).toEqual({ value: "read of again", version: 2 });
    expect(old.publish(old.version, () => expect.unreachable())).toBe(false);
  });

  it("a late change from the old document of a reopened file does not reach the new record (#454)", () => {
    const { docs, quiet } = setup();
    const first = new FakeDoc("a", "one");
    docs.open(first);
    const second = new FakeDoc("a", "again");
    docs.open(second);
    const rec = docs.get("a") as OpenDocument<FakeDoc, string, { n: number }>;
    first.edit("one, late");
    docs.change(first);
    expect(rec.view).toBe(second);
    expect(rec.version).toBe(1);
    expect(rec.signal.aborted).toBe(false);
    vi.advanceTimersByTime(10_000);
    expect(quiet).toEqual(["a@1", "a@1"]);
  });

  it("a consumer that throws is logged and the other consumers still run; a publish that throws is logged too", () => {
    const { docs, quiet, logged } = setup();
    docs.onQuiet(() => {
      throw new Error("consumer broke");
    });
    const seen: string[] = [];
    docs.onQuiet((d) => seen.push(d.key));
    const doc = new FakeDoc("a", "one");
    docs.open(doc);
    expect(quiet).toEqual(["a@1"]);
    expect(seen).toEqual(["a"]);
    expect(logged.join("\n")).toContain("consumer broke");
    doc.edit("two");
    docs.change(doc);
    vi.advanceTimersByTime(quietMs(1));
    expect(seen).toEqual(["a", "a"]);
    const rec = docs.get("a") as OpenDocument<FakeDoc, string, { n: number }>;
    expect(
      rec.publish(rec.version, () => {
        throw new Error("publish broke");
      }),
    ).toBe(true);
    expect(logged.join("\n")).toContain("publish broke");
    expect(rec.isCurrent(rec.version)).toBe(true);
  });

  it("a document opened again without a close replaces the record", () => {
    const { docs, closed } = setup();
    docs.open(new FakeDoc("a", "one"));
    docs.open(new FakeDoc("a", "one"));
    expect(closed).toEqual(["a@1"]);
  });

  it("a large document's read waits for its settle time; typing aborts a read that has started", async () => {
    const { docs, calls } = setup(1500);
    const doc = new FakeDoc("a", "one");
    docs.open(doc);
    doc.edit("two");
    docs.change(doc);
    const read = docs.read("a", 2);
    vi.advanceTimersByTime(1499);
    expect(calls).toHaveLength(0);
    vi.advanceTimersByTime(1);
    expect(calls).toHaveLength(1);
    doc.edit("three");
    docs.change(doc);
    expect(calls[0]?.signal.aborted).toBe(true);
    expect(await read).toBeUndefined();
  });

  it("typing that never pauses still gets a read on the maximum wait, and edits do not abort it", async () => {
    const { docs, calls } = setup(1500, 10_000);
    const doc = new FakeDoc("a", "text");
    docs.open(doc);
    let last: Promise<unknown> = Promise.resolve();
    for (let t = 0; t < 10; t++) {
      doc.edit(`text ${t}`);
      docs.change(doc);
      last = docs.read("a", doc.version);
      vi.advanceTimersByTime(1000);
    }
    expect(calls).toHaveLength(1);
    expect(calls[0]?.signal.aborted).toBe(false);
    doc.edit("more");
    docs.change(doc);
    expect(calls[0]?.signal.aborted).toBe(false);
    const started = doc.version - 1;
    calls[0]?.finish("forced");
    // The finished read says which version it was made for; the newer ask waits for its own read.
    expect(await last).toEqual({ value: "forced", version: started });
    const rec = docs.get("a") as OpenDocument<FakeDoc, string, { n: number }>;
    expect(rec.latest()?.version).toBe(started);
  });

  it("a 50,000-line Guide typed in without a pause: the outline's read keeps arriving, nothing is published for an old version, an older ask never cancels a newer one", async () => {
    const { docs, calls } = setup(1500, 10_000);
    const body = Array.from({ length: 50_000 }, (_, i) => `line ${i}`).join("\n");
    const doc = new FakeDoc("a", body);
    docs.open(doc);
    const rec = docs.get("a") as OpenDocument<FakeDoc, string, { n: number }>;
    const published: number[] = [];
    const seen: number[] = [];
    const finished = new Set<(typeof calls)[number]>();
    // Typing every 200 ms for 35 s. Each keystroke asks for the outline's read (the newest ask replaces the older).
    let older: Promise<unknown> = Promise.resolve();
    for (let t = 0; t < 175; t++) {
      const startedBefore = calls.length;
      older = docs.read("a", doc.version);
      doc.edit(`${body}\n${t}`);
      docs.change(doc);
      // An ask for the version just left is answered undefined and does not touch the newer ask.
      expect(await docs.read("a", doc.version - 1)).toBeUndefined();
      const newer = docs.read("a", doc.version);
      void newer.then((r) => {
        if (!r) return;
        seen.push(r.version);
        if (r.version === rec.version) rec.publish(r.version, () => published.push(r.version));
      });
      await vi.advanceTimersByTimeAsync(200);
      // Each read takes about 2 s: the worker finishes the one still running.
      const running = calls
        .slice(0, startedBefore)
        .find((c) => !c.signal.aborted && !finished.has(c));
      if (running && t % 10 === 9) {
        finished.add(running);
        running.finish("outline");
      }
      await vi.advanceTimersByTimeAsync(0);
    }
    await older;
    // Reads started on the maximum wait, not on a pause that never came.
    expect(calls.length).toBeGreaterThanOrEqual(3);
    // (The very first read, made before any typing, started at once and the first keystroke aborted it; every later one
    // started on the maximum wait and survives the typing.)
    expect(calls[0]?.signal.aborted).toBe(true);
    expect(calls.slice(1).every((c) => !c.signal.aborted)).toBe(true);
    // The outline got newer data again and again while the user typed (each from an older version) ...
    expect(seen.length).toBeGreaterThanOrEqual(3);
    expect(new Set(seen).size).toBe(seen.length);
    // ... and nothing was published for a version the document had already left.
    expect(published).toEqual([]);
    expect(rec.latest()?.version).toBeLessThan(rec.version);
    // The user stops: one current-version read follows, and it publishes.
    const last = docs.read("a", rec.version);
    for (const c of calls.filter((c) => !finished.has(c))) c.finish("late"); // a read still running ends
    await vi.advanceTimersByTimeAsync(1500);
    const current = calls.filter((c) => !finished.has(c) && c.text === doc.text);
    expect(current.length).toBeGreaterThan(0);
    for (const c of current) c.finish("final");
    const r = await last;
    expect(r?.version).toBe(rec.version);
    expect(rec.publish(rec.version, () => published.push(rec.version))).toBe(true);
  });

  it("invalidate forgets finished reads and throws away one in flight", async () => {
    const { docs, calls } = setup();
    const doc = new FakeDoc("a", "one");
    docs.open(doc);
    const first = docs.read("a", 1);
    calls[0]?.finish("old project");
    await first;
    docs.invalidate();
    const again = docs.read("a", 1);
    expect(calls).toHaveLength(2);
    docs.invalidate();
    calls[1]?.finish("also old");
    expect(await again).toBeUndefined();
  });

  it("defer is one timer per name that restarts on every call and stops on dispose", () => {
    const { docs } = setup();
    const ran: number[] = [];
    docs.defer("workspace", () => ran.push(1));
    vi.advanceTimersByTime(200);
    docs.defer("workspace", () => ran.push(2));
    vi.advanceTimersByTime(299);
    expect(ran).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(ran).toEqual([2]);
    docs.defer("workspace", () => ran.push(3));
    docs.dispose();
    vi.advanceTimersByTime(10_000);
    expect(ran).toEqual([2]);
  });

  it("a reader that throws is logged, never an unhandled rejection", async () => {
    const lines: string[] = [];
    const docs = new OpenDocuments<FakeDoc, string, null>({
      reader: {
        settleMs: () => 0,
        maxWaitMs: () => Number.POSITIVE_INFINITY,
        read: () => Promise.reject(new Error("boom")),
      },
      newState: () => null,
      log: (l) => lines.push(l),
    });
    docs.open(new FakeDoc("a", "one"));
    expect(await docs.read("a", 1)).toBeUndefined();
    expect(lines[0]).toContain("boom");
  });
});
