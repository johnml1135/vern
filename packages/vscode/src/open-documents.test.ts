import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type Doc,
  type DocumentView,
  type Lane,
  OpenDocuments,
  quietMs,
  rankOf,
  type Span,
  visibleSpans,
} from "./open-documents.ts";

/** An editor document that tests edit by hand. `reopen` makes the new document VS Code makes for a file opened again. */
class FakeDoc implements DocumentView {
  version = 1;
  languageId = "fwmd";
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
  range?: Span;
  lane: Lane;
  finish(value: string | undefined): void;
}

type FakeState = { n: number };
type Rec = Doc<FakeDoc>;

/** A reader whose reads finish when the test says so. `settle` and `maxWait` are the reader's own times. */
function setup(settle = 0, maxWait = Number.POSITIVE_INFINITY) {
  const calls: Call[] = [];
  const closed: string[] = [];
  const logged: string[] = [];
  const docs = new OpenDocuments<FakeDoc>({ log: (l) => logged.push(l) });
  const reader = docs.reader<string, FakeState>({
    name: "fake",
    settleMs: () => settle,
    maxWaitMs: () => maxWait,
    newState: () => ({ n: 0 }),
    read: ({ text, range, lane }, signal) =>
      new Promise((resolve) => {
        const call: Call = { text, signal, range, lane, finish: resolve };
        signal.addEventListener("abort", () => resolve(undefined));
        calls.push(call);
      }),
  });
  docs.onClose((d) => closed.push(`${d.key}@${d.version}`));
  const quiet: string[] = [];
  reader.onQuiet((d) => quiet.push(`${d.key}@${d.version}`));
  const rec = (key = "a"): Rec => docs.get(key) as Rec;
  return { docs, reader, calls, closed, quiet, logged, rec };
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
    const { docs, rec } = setup();
    const doc = new FakeDoc("a", "one");
    docs.open(doc);
    const first = rec().signal;
    doc.edit("two");
    docs.change(doc);
    expect(first.aborted).toBe(true);
    const second = rec().signal;
    expect(second.aborted).toBe(false);
    docs.close(doc);
    expect(second.aborted).toBe(true);
  });

  it("answers a read once per version and shares it between callers", async () => {
    const { docs, reader, calls, rec } = setup();
    docs.open(new FakeDoc("a", "one"));
    const x = reader.read(rec());
    const y = reader.read(rec());
    expect(calls).toHaveLength(1);
    calls[0]?.finish("read of one");
    expect(await x).toEqual({ value: "read of one", version: 1 });
    expect(await y).toEqual({ value: "read of one", version: 1 });
    expect(await reader.read(rec())).toEqual({ value: "read of one", version: 1 });
    expect(calls).toHaveLength(1);
  });

  it("drops a late result for an old version: the read answers undefined and publishes nothing", async () => {
    const { docs, reader, calls, rec } = setup();
    const doc = new FakeDoc("a", "one");
    docs.open(doc);
    const r = rec();
    const old = reader.read(r);
    const published: string[] = [];
    const late = old.then((x) => {
      if (x) r.publish(1, () => published.push(x.value));
      return x;
    });
    doc.edit("two");
    docs.change(doc);
    // The run for version 1 was aborted; even a reader that answers anyway is not published.
    calls[0]?.finish("read of one");
    expect(await late).toBeUndefined();
    expect(published).toEqual([]);
    expect(r.publish(1, () => published.push("late"))).toBe(false);
    expect(r.isCurrent(2)).toBe(true);
    const fresh = reader.read(r);
    calls[1]?.finish("read of two");
    expect(await fresh).toEqual({ value: "read of two", version: 2 });
  });

  it("answers undefined to an ask for a version the document has moved past", async () => {
    const { docs, reader, rec } = setup(1500);
    const doc = new FakeDoc("a", "one");
    docs.open(doc);
    doc.edit("zero");
    docs.change(doc);
    const old = reader.read(rec());
    doc.edit("two");
    docs.change(doc);
    expect(await old).toBeUndefined();
  });

  it("close aborts the read, stops the timers and forgets the record", async () => {
    const { docs, reader, calls, closed, quiet, rec } = setup();
    const doc = new FakeDoc("a", "one");
    docs.open(doc);
    const r = rec();
    const pending = reader.read(r);
    doc.edit("two");
    docs.change(doc);
    const second = reader.read(r);
    docs.close(doc);
    expect(await pending).toBeUndefined();
    expect(await second).toBeUndefined();
    expect(calls[0]?.signal.aborted).toBe(true);
    expect(closed).toEqual(["a@2"]);
    vi.advanceTimersByTime(10_000);
    expect(quiet).toEqual(["a@1"]);
    expect(docs.get("a")).toBeUndefined();
    expect(await reader.read(r)).toBeUndefined();
  });

  it("edit, close, reopen, edit: the new record is fresh and the old document cannot reach it (#454)", async () => {
    const { docs, reader, calls, quiet, rec } = setup();
    const first = new FakeDoc("a", "one");
    docs.open(first);
    const old = rec();
    reader.state(old).n = 7;
    first.edit("two");
    docs.change(first);
    docs.close(first);

    const second = new FakeDoc("a", "again");
    docs.open(second);
    expect(rec()).not.toBe(old);
    expect(reader.state(rec()).n).toBe(0);
    expect(rec().view).toBe(second);

    // The quiet-period timer the first document left behind does not fire into the new record.
    second.edit("again!");
    docs.change(second);
    vi.advanceTimersByTime(quietMs(1) - 1);
    expect(quiet).toEqual(["a@1", "a@1"]);
    vi.advanceTimersByTime(1);
    expect(quiet).toEqual(["a@1", "a@1", "a@2"]);
    expect(rec().view).toBe(second);

    const read = reader.read(rec());
    expect(calls.at(-1)?.text).toBe("again!");
    calls.at(-1)?.finish("read of again");
    expect(await read).toEqual({ value: "read of again", version: 2 });
    expect(old.publish(old.version, () => expect.unreachable())).toBe(false);
    expect(await reader.read(old)).toBeUndefined();
  });

  it("a late change or close from the old document of a reopened file does not reach the new record (#454)", () => {
    const { docs, quiet, closed, rec } = setup();
    const first = new FakeDoc("a", "one");
    docs.open(first);
    const second = new FakeDoc("a", "again");
    docs.open(second);
    first.edit("one, late");
    docs.change(first);
    docs.close(first);
    expect(rec().view).toBe(second);
    expect(rec().version).toBe(1);
    expect(rec().signal.aborted).toBe(false);
    vi.advanceTimersByTime(10_000);
    expect(quiet).toEqual(["a@1", "a@1"]);
    expect(closed).toEqual(["a@1"]);
  });

  it("a consumer that throws is logged and the other consumers still run; a publish that throws is logged too", () => {
    const { docs, reader, quiet, logged, rec } = setup();
    reader.onQuiet(() => {
      throw new Error("consumer broke");
    });
    const seen: string[] = [];
    reader.onQuiet((d) => seen.push(d.key));
    const doc = new FakeDoc("a", "one");
    docs.open(doc);
    expect(quiet).toEqual(["a@1"]);
    expect(seen).toEqual(["a"]);
    expect(logged.join("\n")).toContain("consumer broke");
    doc.edit("two");
    docs.change(doc);
    vi.advanceTimersByTime(quietMs(1));
    expect(seen).toEqual(["a", "a"]);
    const r = rec();
    expect(
      r.publish(r.version, () => {
        throw new Error("publish broke");
      }),
    ).toBe(true);
    expect(logged.join("\n")).toContain("publish broke");
    expect(r.isCurrent(r.version)).toBe(true);
  });

  it("a document opened again without a close replaces the record", () => {
    const { docs, closed } = setup();
    docs.open(new FakeDoc("a", "one"));
    docs.open(new FakeDoc("a", "one"));
    expect(closed).toEqual(["a@1"]);
  });

  it("a large document's read waits for its settle time; typing aborts a read that has started", async () => {
    const { docs, reader, calls, rec } = setup(1500);
    const doc = new FakeDoc("a", "one");
    docs.open(doc);
    doc.edit("two");
    docs.change(doc);
    const read = reader.read(rec());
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
    const { docs, reader, calls, rec } = setup(1500, 10_000);
    const doc = new FakeDoc("a", "text");
    docs.open(doc);
    let last: Promise<unknown> = Promise.resolve();
    for (let t = 0; t < 10; t++) {
      doc.edit(`text ${t}`);
      docs.change(doc);
      last = reader.read(rec());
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
    expect(reader.latest(rec())?.version).toBe(started);
  });

  it("a 50,000-line Guide typed in without a pause: the outline's read keeps arriving, nothing is published for an old version, an older ask never cancels a newer one", async () => {
    const { docs, reader, calls, rec } = setup(1500, 10_000);
    const body = Array.from({ length: 50_000 }, (_, i) => `line ${i}`).join("\n");
    const doc = new FakeDoc("a", body);
    docs.open(doc);
    const r = rec();
    const published: number[] = [];
    const seen: number[] = [];
    const finished = new Set<(typeof calls)[number]>();
    // Typing every 200 ms for 35 s. Each keystroke asks for the outline's read (the newest ask replaces the older).
    let older: Promise<unknown> = Promise.resolve();
    for (let t = 0; t < 175; t++) {
      const startedBefore = calls.length;
      older = reader.read(r);
      doc.edit(`${body}\n${t}`);
      docs.change(doc);
      const newer = reader.read(r);
      void newer.then((x) => {
        if (!x) return;
        seen.push(x.version);
        if (x.version === r.version) r.publish(x.version, () => published.push(x.version));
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
    expect(reader.latest(r)?.version).toBeLessThan(r.version);
    // The user stops: one current-version read follows, and it publishes.
    const last = reader.read(r);
    for (const c of calls.filter((c) => !finished.has(c))) c.finish("late"); // a read still running ends
    await vi.advanceTimersByTimeAsync(1500);
    const current = calls.filter((c) => !finished.has(c) && c.text === doc.text);
    expect(current.length).toBeGreaterThan(0);
    for (const c of current) c.finish("final");
    const x = await last;
    expect(x?.version).toBe(r.version);
    expect(r.publish(r.version, () => published.push(r.version))).toBe(true);
  });

  it("invalidate forgets finished reads and throws away one in flight", async () => {
    const { docs, reader, calls, rec } = setup();
    docs.open(new FakeDoc("a", "one"));
    const first = reader.read(rec());
    calls[0]?.finish("old project");
    await first;
    docs.invalidate();
    const again = reader.read(rec());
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
    const docs = new OpenDocuments<FakeDoc>({ log: (l) => lines.push(l) });
    const reader = docs.reader<string>({
      name: "boom",
      read: () => Promise.reject(new Error("boom")),
    });
    docs.open(new FakeDoc("a", "one"));
    expect(await reader.read(docs.get("a") as Rec)).toBeUndefined();
    expect(lines[0]).toContain("boom");
  });

  it("a timer's work that throws is logged and does not escape", () => {
    const { docs, logged } = setup();
    docs.defer("x", () => {
      throw new Error("deferred broke");
    });
    vi.advanceTimersByTime(1000);
    expect(logged.join("\n")).toContain("deferred broke");
  });
});

describe("typed readers (#468)", () => {
  it("each reader has its own result, state and quiet period on one record", async () => {
    const docs = new OpenDocuments<FakeDoc>({ log: () => {} });
    const quietA: string[] = [];
    const quietB: string[] = [];
    const a = docs.reader<number, { tag: string }>({
      name: "a",
      quietMs: () => 300,
      newState: () => ({ tag: "a" }),
      read: async ({ text }) => text.length,
    });
    const b = docs.reader<string, { tag: string }>({
      name: "b",
      quietMs: () => 1000,
      newState: () => ({ tag: "b" }),
      read: async ({ text }) => text.toUpperCase(),
    });
    a.onQuiet((d) => quietA.push(`${d.version}`));
    b.onQuiet((d) => quietB.push(`${d.version}`));
    const doc = new FakeDoc("a", "one");
    docs.open(doc);
    const rec = docs.get("a") as Rec;
    expect(a.state(rec).tag).toBe("a");
    expect(b.state(rec).tag).toBe("b");
    expect(await a.read(rec)).toEqual({ value: 3, version: 1 });
    expect(await b.read(rec)).toEqual({ value: "ONE", version: 1 });
    doc.edit("three");
    docs.change(doc);
    vi.advanceTimersByTime(300);
    expect(quietA).toEqual(["1", "2"]);
    expect(quietB).toEqual(["1"]);
    vi.advanceTimersByTime(700);
    expect(quietB).toEqual(["1", "2"]);
    expect(a.latest(rec)?.value).toBe(3);
  });

  it("an ineligible document is never read and gets no consumer run", async () => {
    const docs = new OpenDocuments<FakeDoc>({ log: () => {} });
    const ran: string[] = [];
    const r = docs.reader<string>({
      name: "fwmd only",
      eligible: (d) => d.view.languageId === "fwmd",
      read: async () => "x",
    });
    r.onQuiet((d) => ran.push(d.key));
    const other = new FakeDoc("b", "text");
    other.languageId = "plaintext";
    docs.open(other);
    docs.open(new FakeDoc("a", "text"));
    expect(ran).toEqual(["a"]);
    expect(await r.read(docs.get("b") as Rec)).toBeUndefined();
  });

  it("reads wait in one queue: interactive lane, then the caret's range, then visible, then the rest; the active document first", async () => {
    const started: string[] = [];
    const finishers: (() => void)[] = [];
    const docs = new OpenDocuments<FakeDoc>({ log: () => {}, concurrency: 1 });
    const r = docs.reader<string>({
      name: "q",
      read: ({ doc, range, lane }) =>
        new Promise((resolve) => {
          started.push(`${doc.key}:${range ? range.join("-") : "all"}:${lane}`);
          finishers.push(() => resolve("x"));
        }),
    });
    const a = new FakeDoc("a", "x".repeat(100));
    const b = new FakeDoc("b", "x".repeat(100));
    docs.open(a);
    docs.open(b);
    docs.look("a", { shown: true, editors: [{ active: true, visible: [[0, 50]], caret: 60 }] });
    docs.look("b", { shown: true, editors: [{ active: false, visible: [[0, 100]], caret: 5 }] });
    const ra = docs.get("a") as Rec;
    const rb = docs.get("b") as Rec;
    // The first one starts at once (the only free place); the rest queue.
    void r.read(rb, { range: [90, 100] });
    void r.read(ra, { range: [80, 90], lane: "background" }); // the rest of a
    void r.read(ra, { range: [10, 20] }); // visible in a
    void r.read(ra, { range: [55, 65] }); // holds a's caret
    void r.read(rb, { range: [0, 10] }); // b's caret
    void r.read(rb, { range: [30, 40], lane: "interactive" });
    for (let i = 0; i < 6; i++) {
      finishers[i]?.();
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(started).toEqual([
      "b:90-100:background",
      "b:30-40:interactive",
      "a:55-65:background",
      "b:0-10:background",
      "a:10-20:background",
      "a:80-90:background",
    ]);
  });

  it("a read for a range is its own read and is not kept as the document's", async () => {
    const { docs, reader, calls, rec } = setup();
    docs.open(new FakeDoc("a", "one two"));
    const part = reader.read(rec(), { range: [0, 3] });
    expect(calls[0]?.range).toEqual([0, 3]);
    calls[0]?.finish("one");
    expect(await part).toEqual({ value: "one", version: 1 });
    expect(reader.latest(rec())).toBeUndefined();
    void reader.read(rec());
    expect(calls).toHaveLength(2);
  });

  it("a document shown with no text editor counts as wholly visible; one not shown has nothing visible", () => {
    expect(visibleSpans({ shown: true, editors: [] }, 40)).toEqual([[0, 40]]);
    expect(visibleSpans({ shown: false, editors: [] }, 40)).toEqual([]);
    expect(
      visibleSpans(
        {
          shown: true,
          editors: [
            { active: true, visible: [[0, 10]] },
            { active: false, visible: [[20, 30]] },
          ],
        },
        40,
      ),
    ).toEqual([
      [0, 10],
      [20, 30],
    ]);
    expect(rankOf({ shown: true, editors: [] }, [30, 35])).toBe(1);
    expect(rankOf({ shown: false, editors: [] }, [30, 35])).toBe(2);
  });
});

describe("slices (#455)", () => {
  it("a long job takes a place per slice: four large hidden documents never starve the active document's read or the Guide's", async () => {
    const docs = new OpenDocuments<FakeDoc>({ log: () => {}, concurrency: 2 });
    const slices: { key: string; finish(): void }[] = [];
    const guideStarts: string[] = [];
    const sweeping = docs.reader<string>({ name: "sweeping", read: async () => undefined });
    const guide = docs.reader<string>({
      name: "guide",
      read: ({ doc }) => {
        guideStarts.push(doc.key);
        return Promise.resolve("g");
      },
    });
    for (const k of ["h1", "h2", "h3", "h4", "active"]) docs.open(new FakeDoc(k, "x".repeat(10)));
    docs.look("active", { shown: true, editors: [{ active: true, visible: [[0, 10]], caret: 1 }] });
    // Each hidden document sweeps 50 slices, asked one after the other like a sweep does.
    const sweep = async (key: string) => {
      const d = docs.get(key) as Rec;
      for (let n = 0; n < 50; n++)
        await sweeping.slice(
          d,
          { lane: "background", range: [0, 5] },
          () => new Promise<void>((r) => slices.push({ key, finish: r })),
        );
    };
    for (const k of ["h1", "h2", "h3", "h4"]) void sweep(k);
    await vi.advanceTimersByTimeAsync(0);
    // Two places, both held by hidden slices; the active document's interactive read and a Guide read wait.
    expect(slices.map((x) => x.key)).toEqual(["h1", "h2"]);
    const active = docs.get("active") as Rec;
    const read = guide.read(active, { lane: "interactive" });
    const gread = guide.read(docs.get("h3") as Rec);
    slices.shift()?.finish();
    await vi.advanceTimersByTimeAsync(0);
    // The first place that frees goes to the interactive read, then to the Guide's, not to a hidden sweep's next slice.
    expect(await read).toEqual({ value: "g", version: 1 });
    expect(guideStarts).toEqual(["active"]);
    // The Guide's read waits for the slices queued before it (one each of the other two documents), not for a whole sweep.
    let finished = 1;
    let done = false;
    void gread.then(() => (done = true));
    while (!done && finished < 8) {
      slices.shift()?.finish();
      finished++;
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(done).toBe(true);
    expect(finished).toBeLessThanOrEqual(4);
    expect(guideStarts).toEqual(["active", "h3"]);
  });

  it("an edit or a close answers a waiting slice undefined and runs none of it", async () => {
    const docs = new OpenDocuments<FakeDoc>({ log: () => {}, concurrency: 1 });
    const r = docs.reader<string>({ name: "r", read: async () => undefined });
    const a = new FakeDoc("a", "one");
    const b = new FakeDoc("b", "two");
    docs.open(a);
    docs.open(b);
    const ran: string[] = [];
    let hold: () => void = () => {};
    void r.slice(docs.get("b") as Rec, {}, () => new Promise<void>((res) => (hold = res)));
    const waiting = r.slice(docs.get("a") as Rec, {}, async () => void ran.push("a"));
    a.edit("one!");
    docs.change(a);
    expect(await waiting).toBeUndefined();
    hold();
    await vi.advanceTimersByTimeAsync(0);
    expect(ran).toEqual([]);
  });

  it("a slice that throws is logged and answers undefined; the place is given back", async () => {
    const logged: string[] = [];
    const docs = new OpenDocuments<FakeDoc>({ log: (l) => logged.push(l), concurrency: 1 });
    const r = docs.reader<string>({ name: "r", read: async () => undefined });
    docs.open(new FakeDoc("a", "one"));
    const rec = docs.get("a") as Rec;
    expect(await r.slice(rec, {}, async () => Promise.reject(new Error("boom")))).toBeUndefined();
    expect(logged.join()).toContain("boom");
    expect(await r.slice(rec, {}, async () => 7)).toBe(7);
  });
});

describe("dispose and onRead (#468)", () => {
  it("after dispose the editor's late events do nothing (#468)", async () => {
    const { docs, reader, calls } = setup();
    const doc = new FakeDoc("a", "one");
    docs.open(doc);
    const seen: string[] = [];
    docs.onChange(() => seen.push("change"));
    docs.onClose(() => seen.push("close"));
    docs.dispose();
    // Closing the records is dispose's own work; what comes after it is the editor's late events.
    seen.length = 0;
    calls.length = 0;
    doc.edit("two");
    docs.change(doc);
    docs.open(new FakeDoc("b", "x"));
    docs.look("a", { shown: true, editors: [] });
    docs.close(doc);
    docs.defer("late", () => seen.push("deferred"));
    await vi.advanceTimersByTimeAsync(2000);
    expect(seen).toEqual([]);
    expect(docs.all()).toEqual([]);
    expect(await reader.read({ key: "b" } as never)).toBeUndefined();
    expect(calls).toEqual([]);
  });
});

describe("onRead (#468)", () => {
  it("hears a finished read for the version it was made for, even when its caller was answered undefined", async () => {
    const heard: string[] = [];
    const docs = new OpenDocuments<FakeDoc>({ log: () => {} });
    let finish: (v: string) => void = () => {};
    const r = docs.reader<string>({
      name: "r",
      settleMs: () => 5000,
      maxWaitMs: () => 10_000,
      read: (_input, signal) =>
        new Promise((resolve) => {
          finish = resolve;
          signal.addEventListener("abort", () => resolve(undefined));
        }),
      onRead: (doc, read) => heard.push(`${read.value}@${read.version} now ${doc.version}`),
    });
    const doc = new FakeDoc("a", "x");
    docs.open(doc);
    const rec = docs.get("a") as Rec;
    const first = r.read(rec);
    await vi.advanceTimersByTimeAsync(0);
    // The first read of a document starts at once; typing on does not abort a read on the maximum wait, but this one is
    // not forced: use a second, forced read.
    doc.edit("y");
    docs.change(doc);
    expect(await first).toBeUndefined();
    for (let i = 0; i < 12; i++) {
      await vi.advanceTimersByTimeAsync(1000);
      doc.edit(`y${i}`);
      docs.change(doc);
    }
    void r.read(rec);
    await vi.advanceTimersByTimeAsync(0);
    doc.edit("more");
    docs.change(doc);
    finish("found");
    await vi.advanceTimersByTimeAsync(0);
    expect(heard).toEqual([`found@${doc.version - 1} now ${doc.version}`]);
  });
});

describe("scope and run (#468)", () => {
  it("scope aborts with the version's signal, with an extra signal, and with a cancellation token", () => {
    const { docs, rec } = setup();
    const doc = new FakeDoc("a", "one");
    docs.open(doc);
    const r = rec();
    expect(r.scope()).toBe(r.signal);
    const extra = new AbortController();
    const withSignal = r.scope(extra.signal);
    expect(withSignal.aborted).toBe(false);
    extra.abort();
    expect(withSignal.aborted).toBe(true);

    let cancel = () => {};
    const token = {
      isCancellationRequested: false,
      onCancellationRequested: (fn: () => void) => {
        cancel = fn;
        return { dispose() {} };
      },
    };
    const withToken = r.scope(token);
    expect(withToken.aborted).toBe(false);
    cancel();
    expect(withToken.aborted).toBe(true);
    expect(r.scope({ ...token, isCancellationRequested: true }).aborted).toBe(true);

    const byEdit = r.scope(new AbortController().signal);
    doc.edit("two");
    docs.change(doc);
    expect(byEdit.aborted).toBe(true);
  });

  it("run keeps the latest run of a name: the earlier aborts, the delay restarts, close aborts, an edit does not", async () => {
    const { docs, rec } = setup();
    const doc = new FakeDoc("a", "one");
    docs.open(doc);
    const r = rec();
    const ran: string[] = [];
    const signals: AbortSignal[] = [];
    const work = (name: string) => async (signal: AbortSignal) => {
      ran.push(name);
      signals.push(signal);
    };
    r.run("follow", work("one"), { delayMs: 150 });
    vi.advanceTimersByTime(100);
    r.run("follow", work("two"), { delayMs: 150 });
    vi.advanceTimersByTime(100);
    expect(ran).toEqual([]);
    vi.advanceTimersByTime(50);
    expect(ran).toEqual(["two"]);
    r.run("follow", work("three"));
    expect(signals[0]?.aborted).toBe(true);
    doc.edit("edited");
    docs.change(doc);
    expect(signals[1]?.aborted).toBe(false);
    r.run("later", work("later"), { delayMs: 1000 });
    docs.close(doc);
    expect(signals[1]?.aborted).toBe(true);
    vi.advanceTimersByTime(5000);
    expect(ran).toEqual(["two", "three"]);
  });

  it("run logs a work that throws or rejects, and not one that was aborted", async () => {
    const { docs, rec, logged } = setup();
    docs.open(new FakeDoc("a", "one"));
    const r = rec();
    r.run("sync", () => {
      throw new Error("sync broke");
    });
    r.run("async", async () => {
      throw new Error("async broke");
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(logged.join("\n")).toContain("sync broke");
    expect(logged.join("\n")).toContain("async broke");
    const before = logged.length;
    r.run("quiet", (signal) =>
      Promise.reject(signal.aborted ? new Error("late") : new Error("cancelled")),
    );
    r.run("quiet", async () => {});
    await vi.advanceTimersByTimeAsync(0);
    expect(logged.length).toBe(before);
  });

  it("a change handler hears the edits after the module has moved to the new version", () => {
    const { docs } = setup();
    const heard: string[] = [];
    docs.onChange((d, changes) => heard.push(`${d.version}:${changes.length}`));
    const doc = new FakeDoc("a", "one");
    docs.open(doc);
    doc.edit("two");
    docs.change(doc, [
      { start: { line: 0, character: 0 }, end: { line: 0, character: 3 }, text: "two" },
    ]);
    expect(heard).toEqual(["2:1"]);
  });
});
