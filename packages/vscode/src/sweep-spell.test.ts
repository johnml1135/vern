// What spell needs of the sweep (#455), on a fake document and fake time.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Doc, type DocumentView, type Look, OpenDocuments } from "./open-documents.ts";
import {
  type Block,
  type BlockAnswer,
  type BlockSource,
  type BlockSummary,
  type Found,
  HOLD_MS,
  type Located,
  type Settled,
  sweep,
  WORK_STEP,
} from "./sweep.ts";

class FakeDoc implements DocumentView {
  version = 1;
  languageId = "plaintext";
  readonly uri: { toString(): string };
  text: string;
  constructor(path: string, text: string) {
    this.uri = { toString: () => path };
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

const linesOf = (text: string): Block[] => {
  const out: Block[] = [];
  let at = 0;
  for (const line of text.split("\n")) {
    out.push({ start: at, end: at + line.length, key: line });
    at += line.length + 1;
  }
  return out;
};

const whole = (f: (text: string) => Block[] = linesOf): BlockSource<FakeDoc> => ({
  all: async function* ({ text }) {
    yield f(text);
  },
});

interface Call {
  slice: readonly Block[];
  lane: string;
  signal: AbortSignal;
  finish(answer?: ReadonlyMap<string, BlockAnswer<Located>>): void;
  done?: boolean;
}

interface Options {
  blocks?: BlockSource<FakeDoc>;
  chars?: number;
  /** Answers at once instead of waiting for the test. */
  auto?: boolean;
  answer?: (b: Block) => BlockAnswer<Located>;
  eligible?: () => boolean;
  hold?: boolean;
  concurrency?: number;
  margin?: number;
}

function setup(o: Options = {}) {
  const calls: Call[] = [];
  const shown: Found<Located>[] = [];
  const cleared: string[] = [];
  const logged: string[] = [];
  const events: Settled<FakeDoc, Located>[] = [];
  const checked: string[] = [];
  const docs = new OpenDocuments<FakeDoc>({
    log: (l) => logged.push(l),
    ...(o.concurrency ? { concurrency: o.concurrency } : {}),
  });
  const answer = o.answer ?? (() => ({ findings: [] }));
  const s = sweep<FakeDoc, Located>(docs, {
    name: "t",
    quietMs: () => 300,
    ...(o.eligible ? { eligible: o.eligible } : {}),
    slice: {
      chars: o.chars ?? 20,
      interactiveChars: 10,
      marginChars: o.margin ?? 0,
      budgetMs: 0,
    },
    blocks: o.blocks ?? whole(),
    check: (slice, { signal, lane }) =>
      new Promise((resolve) => {
        for (const b of slice) checked.push(b.key);
        const out = (given?: ReadonlyMap<string, BlockAnswer<Located>>) =>
          resolve(given ?? new Map(slice.map((b) => [b.key, answer(b)])));
        if (o.auto) return out();
        // A check that ignores its signal, like an engine that is already answering.
        void signal;
        const call: Call = { slice, lane, signal, finish: out };
        calls.push(call);
      }),
    ...(o.hold ? { hold: (f: Located) => [f.start, f.end] as const } : {}),
    show: (found) => shown.push(found),
    clear: (d) => cleared.push(d.key),
    log: (l) => logged.push(l),
  });
  s.onSettled((e) => events.push(e));
  const rec = (key = "a") => docs.get(key) as Doc<FakeDoc>;
  const look = (key: string, l: Look) => docs.look(key, l);
  return { docs, s, calls, shown, cleared, logged, events, checked, rec, look };
}

const flush = () => vi.advanceTimersByTimeAsync(0);
/** Turns of the event loop until `done`, for a job that gives the loop a turn every `WORK_STEP` units. */
async function until(done: () => boolean, turns = 5000) {
  for (let i = 0; i < turns && !done(); i++) await vi.advanceTimersByTimeAsync(1);
  expect(done()).toBe(true);
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("a sweep takes a queue place per slice (#455 item 1)", () => {
  it("four large hidden documents never delay the active document's interactive slice or a Guide read", async () => {
    const { docs, calls, rec } = setup({ concurrency: 1, chars: 4 });
    const guide = docs.reader<string>({ name: "guide", read: async () => "g" });
    for (const k of ["h1", "h2", "h3", "h4"]) docs.open(new FakeDoc(k, "aaaa\nbbbb\ncccc\ndddd"));
    docs.open(new FakeDoc("active", "xxxx"));
    docs.look("active", {
      shown: true,
      editors: [{ active: true, visible: [[0, 4]], carets: [1] }],
    });
    for (let i = 0; i < 20; i++) await flush();
    // The place goes to the active document's caret slice first, though the hidden sweeps asked earlier.
    expect(calls).toHaveLength(1);
    expect(calls[0]?.slice.map((b) => b.key)).toEqual(["xxxx"]);
    expect(calls[0]?.lane).toBe("interactive");
    let guided = false;
    void guide.read(docs.get("h1") as Doc<FakeDoc>).then(() => (guided = true));
    calls[0]?.finish();
    for (let i = 0; i < 20; i++) await flush();
    // Each hidden sweep has one slice waiting. The Guide's read comes after those four and before any second slice: a
    // sweep that held its place for its whole run would keep the Guide waiting for sixteen.
    let finished = 0;
    while (!guided && finished < 16) {
      const next = calls.find((c) => !c.done);
      if (!next) break;
      next.done = true;
      next.finish();
      finished++;
      for (let i = 0; i < 20; i++) await flush();
    }
    expect(guided).toBe(true);
    // The four slices that waited, and at most one that was asked in the same turns: far from sixteen.
    expect(finished).toBeLessThanOrEqual(5);
    expect(rec).toBeDefined();
  });
});

describe("a very large document (#455 items 2 and 3)", () => {
  it("300,000 blocks are swept: no spread over the blocks throws, and coverage reaches complete", async () => {
    const text = Array.from({ length: 300_000 }, (_, i) => `l${i % 97}`).join("\n");
    const { docs, s, rec } = setup({ auto: true, chars: 200_000 });
    docs.open(new FakeDoc("a", text));
    await until(() => s.found(rec())?.coverage.complete === true);
    expect(s.found(rec())?.coverage.total).toBeGreaterThan(300_000);
  });

  it("no synchronous step does more than a bounded amount of work, counted in property reads, not time", async () => {
    let reads = 0;
    const counted = (start: number, end: number, key: string): Block => ({
      get start() {
        reads++;
        return start;
      },
      get end() {
        reads++;
        return end;
      },
      get key() {
        reads++;
        return key;
      },
    });
    const N = 300_000;
    const source: BlockSource<FakeDoc> = {
      all: async function* () {
        for (let i = 0; i < N; i += 1000) {
          const piece: Block[] = [];
          for (let j = i; j < Math.min(N, i + 1000); j++)
            piece.push(counted(j * 2, j * 2 + 1, `k${j}`));
          yield piece;
        }
      },
    };
    // Every step ends when the sweep asks the event loop for a turn: the most reads between two such turns.
    let widest = 0;
    let since = 0;
    const real = globalThis.setTimeout;
    const spy = ((fn: () => void, ms?: number) => {
      if (ms === 0) {
        widest = Math.max(widest, reads - since);
        since = reads;
      }
      return real(fn, ms);
    }) as typeof setTimeout;
    globalThis.setTimeout = spy;
    try {
      const { docs, s, rec } = setup({
        auto: true,
        blocks: source,
        chars: 20_000,
        // Findings in every tenth block: placing them is work too.
        answer: (b) => ({ findings: b.key.endsWith("0") ? [{ start: 0, end: 1 }] : [] }),
      });
      docs.open(new FakeDoc("a", "x"));
      await until(() => s.found(rec())?.coverage.complete === true);
    } finally {
      globalThis.setTimeout = real;
    }
    widest = Math.max(widest, reads - since);
    // A slice holds at most WORK_STEP blocks, and taking it, the fake check and the memo write read each block about 8
    // times in one step; a step over all 300,000 blocks would be over two million reads.
    expect(widest).toBeLessThanOrEqual(10 * WORK_STEP);
    expect(reads).toBeGreaterThan(N);
  }, 60_000);
});

describe("gates (#455 item 4)", () => {
  /** A check that ignores its signal, so only the sweep's own gate stops an old answer. */
  it("an answer of an earlier sweep never reaches the memo (the generation check)", async () => {
    const { docs, s, calls, rec } = setup();
    docs.open(new FakeDoc("a", "one"));
    await flush();
    expect(calls).toHaveLength(1);
    s.rerun(rec());
    // The old engine answers late, with a finding, before the new sweep has asked for anything: a memo that took it
    // would leave the block looking checked, and nothing would ever check it again.
    calls[0]?.finish(new Map([["one", { findings: [{ start: 0, end: 3 }] }]]));
    await flush();
    while (calls.some((c) => !c.done)) {
      const c = calls.find((x) => !x.done) as Call;
      c.done = true;
      c.finish(new Map([["one", { findings: [] }]]));
      await flush();
    }
    expect(s.found(rec())?.findings).toEqual([]);
  });

  it("an answer of the old grammar arriving after a reload is not shown, and the reload clears what was shown", async () => {
    let grammar = "old";
    const { docs, calls, rec, shown, cleared, s } = setup({
      answer: () => ({ findings: grammar === "old" ? [{ start: 0, end: 3 }] : [] }),
    });
    docs.open(new FakeDoc("a", "one"));
    await flush();
    calls[0]?.finish();
    await flush();
    expect(s.found(rec())?.findings).toHaveLength(1);
    grammar = "new";
    docs.invalidate();
    expect(cleared).toEqual(["a"]);
    expect(s.found(rec())).toBeUndefined();
    await flush();
    calls.at(-1)?.finish();
    await flush();
    expect(s.found(rec())?.findings).toEqual([]);
    expect(shown.at(-1)?.findings).toEqual([]);
    // Late: a slice asked of the grammar that was reloaded again before it answered.
    docs.invalidate();
    await flush();
    const late = calls.length - 1;
    docs.invalidate();
    calls[late]?.finish(new Map([["one", { findings: [{ start: 0, end: 3 }] }]]));
    await flush();
    for (const c of calls.slice(late + 1)) {
      c.finish();
      await flush();
    }
    expect(s.found(rec())?.findings ?? []).toEqual([]);
  });

  it("show runs through doc.publish, the one gate", async () => {
    const { docs, s, calls, rec, shown } = setup();
    docs.open(new FakeDoc("a", "one"));
    const doc = rec();
    const inside: boolean[] = [];
    const publish = doc.publish.bind(doc);
    let gated = false;
    doc.publish = (version, fn) =>
      publish(version, () => {
        gated = true;
        try {
          fn();
        } finally {
          gated = false;
        }
      });
    // `show` is the one that records; wrap through the shown list by watching when it grows.
    const push = shown.push.bind(shown);
    shown.push = (...f) => {
      inside.push(gated);
      return push(...f);
    };
    await flush();
    calls[0]?.finish();
    await flush();
    expect(s.found(rec())).toBeDefined();
    expect(inside).toEqual([true]);
  });

  it("a version that was left is not shown", async () => {
    const { docs, calls, rec, shown } = setup();
    const doc = new FakeDoc("a", "one\ntwo");
    docs.open(doc);
    await flush();
    doc.edit("one\ntwo\nthree");
    docs.change(doc);
    calls[0]?.finish();
    await vi.advanceTimersByTimeAsync(300);
    expect(shown.every((f) => f.version === 2)).toBe(true);
    expect(rec().version).toBe(2);
  });
});

describe("clearing (#455 item 5)", () => {
  it("findings are cleared when the document becomes ineligible, on rerun and on an edit", async () => {
    let eligible = true;
    const { docs, s, rec, cleared } = setup({ auto: true, eligible: () => eligible });
    const doc = new FakeDoc("a", "one");
    docs.open(doc);
    await flush();
    expect(s.found(rec())).toBeDefined();
    eligible = false;
    s.rerun(rec());
    expect(cleared).toEqual(["a"]);
    expect(s.found(rec())).toBeUndefined();
    // Nothing to clear twice.
    s.rerun(rec());
    expect(cleared).toEqual(["a"]);
    eligible = true;
    s.rerun(rec());
    await flush();
    expect(s.found(rec())).toBeDefined();
    eligible = false;
    doc.edit("two");
    docs.change(doc);
    expect(cleared).toEqual(["a", "a"]);
  });
});

describe("side data per block (#455 item 6)", () => {
  it("adds up accepted characters per language, unknown words and flags, and keeps no words", async () => {
    const summaries: Record<string, BlockSummary> = {
      one: { accepted: [{ language: "swh", chars: 5, words: 2 }], unknown: 1, flags: ["no-check"] },
      two: {
        accepted: [
          { language: "swh", chars: 3, words: 1 },
          { language: "en", chars: 4, words: 1 },
        ],
      },
      three: {},
    };
    const { docs, s, rec } = setup({
      auto: true,
      answer: (b) => ({ findings: [], summary: summaries[b.key] as BlockSummary }),
    });
    docs.open(new FakeDoc("a", "one\ntwo\nthree\none"));
    await flush();
    const sum = s.found(rec())?.summary;
    // "one" is twice in the text: counted twice, like two occurrences.
    expect(sum?.accepted).toEqual([
      { language: "swh", chars: 13, words: 5 },
      { language: "en", chars: 4, words: 1 },
    ]);
    expect(sum?.unknown).toBe(2);
    expect(sum?.flags).toEqual(["no-check"]);
    expect(Object.keys(sum ?? {}).sort()).toEqual(["accepted", "flags", "unknown"]);
  });
});

describe("settled event (#455 item 7)", () => {
  it("is sent once when the document is fully checked, with what was shown", async () => {
    const { docs, events, s, rec } = setup({ auto: true });
    docs.open(new FakeDoc("a", "one\ntwo"));
    await flush();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ state: "done", version: 1 });
    expect((events[0] as { found: Found<Located> }).found).toBe(s.found(rec()));
  });

  it("is sent as failed when a check throws or the blocks cannot be built, and not when the run is aborted", async () => {
    const boom = setup({
      blocks: {
        all: () => ({
          [Symbol.asyncIterator]: () => ({
            next: async (): Promise<IteratorResult<Block[]>> => {
              throw new Error("no blocks");
            },
          }),
        }),
      },
    });
    boom.docs.open(new FakeDoc("a", "one"));
    await flush();
    expect(boom.events).toMatchObject([{ state: "failed", reason: "no blocks" }]);
    const aborted = setup();
    const doc = new FakeDoc("a", "one");
    aborted.docs.open(doc);
    await flush();
    doc.edit("two");
    aborted.docs.change(doc);
    aborted.calls[0]?.finish();
    await flush();
    expect(aborted.events).toEqual([]);
  });
});

describe("order (#455 item 8)", () => {
  it("the caret's block, the visible ones, the edited ones off screen; the active document first", async () => {
    const { docs, s, rec, look, checked } = setup({ auto: true, chars: 5 });
    const doc = new FakeDoc("a", "l1\nl2\nl3\nl4\nl5\nl6");
    docs.open(doc);
    await until(() => s.found(rec())?.coverage.complete === true);
    // Lines 2 and 6 are edited; line 6 is on screen, line 4 holds the caret: text order would be L2 then L6.
    look("a", {
      shown: true,
      editors: [{ active: true, visible: [[15, 17]], carets: [9] }],
    });
    checked.length = 0;
    doc.edit("l1\nL2\nl3\nl4\nl5\nL6");
    docs.change(doc);
    await vi.advanceTimersByTimeAsync(300);
    await until(() => checked.length >= 2);
    expect(checked).toEqual(["L6", "L2"]);
  });
});

describe("hold-back at every caret (#455 item 9)", () => {
  const word = (b: Block): BlockAnswer<Located> => ({
    findings: [{ start: 0, end: b.end - b.start }],
  });
  const at = (...carets: number[]): Look => ({
    shown: true,
    editors: [{ active: true, visible: [[0, 100]], carets }],
  });

  it("holds the word at each of two carets for 1,000 ms at most, and keeps them in findings", async () => {
    const { docs, s, rec, look, shown } = setup({ auto: true, hold: true, answer: word });
    docs.open(new FakeDoc("a", "aaa\nbbb\nccc"));
    await flush();
    look("a", at(1, 9));
    await flush();
    const f = s.found(rec());
    expect(f?.findings).toHaveLength(3);
    expect(f?.held.map((h) => h.start)).toEqual([0, 8]);
    expect(shown.at(-1)).toBe(f);
    await vi.advanceTimersByTimeAsync(HOLD_MS + 10);
    expect(s.found(rec())?.held).toEqual([]);
    expect(s.found(rec())?.findings).toHaveLength(3);
  });

  it("one caret leaving releases its word alone", async () => {
    const { docs, s, rec, look } = setup({ auto: true, hold: true, answer: word });
    docs.open(new FakeDoc("a", "aaa\nbbb\nccc"));
    await flush();
    look("a", at(1, 9));
    look("a", at(50, 9));
    expect(s.found(rec())?.held.map((h) => h.start)).toEqual([8]);
  });
});

describe("after an edit only the edited lines are read (#455 item 10)", () => {
  const counts = { all: 0, reads: [] as [number, number][] };
  const lineSource = (): BlockSource<FakeDoc> => ({
    all: async function* ({ text }) {
      counts.all++;
      yield linesOf(text);
    },
    lines: {
      align: (doc, [a, b]) => {
        const text = doc.view.text;
        const end = text.indexOf("\n", b);
        return [text.lastIndexOf("\n", a - 1) + 1, end < 0 ? text.length : end];
      },
      read: async ({ text, range }) => {
        counts.reads.push([range[0], range[1]]);
        return linesOf(text.slice(range[0], range[1])).map((b) => ({
          ...b,
          start: b.start + range[0],
          end: b.end + range[0],
        }));
      },
      reaches: (doc, e) => doc.view.text.slice(e.start, e.start + e.newLength).includes(":::"),
    },
  });
  const change = (
    docs: OpenDocuments<FakeDoc>,
    doc: FakeDoc,
    at: number,
    cut: number,
    text: string,
  ) => {
    doc.edit(doc.text.slice(0, at) + text + doc.text.slice(at + cut));
    const p = { line: 0, character: 0 };
    docs.change(doc, [{ start: p, end: p, text, offset: at, length: cut }]);
  };
  const bad = (b: Block): BlockAnswer<Located> => ({
    findings: b.key.startsWith("bad") ? [{ start: 0, end: b.end - b.start }] : [],
  });

  beforeEach(() => {
    counts.all = 0;
    counts.reads = [];
  });

  it("an edit reads the edited line again, keeps and moves every other block, and checks one block", async () => {
    const { docs, s, rec, checked } = setup({ auto: true, blocks: lineSource(), answer: bad });
    const text = Array.from({ length: 1000 }, (_, i) => (i === 700 ? "bad one" : `line ${i}`)).join(
      "\n",
    );
    const doc = new FakeDoc("a", text);
    docs.open(doc);
    await until(() => s.found(rec())?.coverage.complete === true);
    expect(counts.all).toBe(1);
    expect(checked).toHaveLength(1000);
    checked.length = 0;
    const at = text.indexOf("line 300");
    change(docs, doc, at, 0, "new ");
    await vi.advanceTimersByTimeAsync(300);
    await until(() => s.found(rec())?.version === 2);
    expect(counts.all).toBe(1);
    expect(counts.reads).toEqual([[at, at + "new line 300".length]]);
    expect(checked).toEqual(["new line 300"]);
    const f = s.found(rec());
    const expected = doc.text.indexOf("bad one");
    expect(f?.findings).toEqual([{ start: expected, end: expected + 7 }]);
    expect(f?.coverage.complete).toBe(true);
    // Three more edits at once (typing before a pause): composed, still one read of the lines they touch.
    change(docs, doc, doc.text.indexOf("line 10\n"), 0, "A");
    change(docs, doc, doc.text.indexOf("line 11\n"), 0, "B");
    change(docs, doc, doc.text.indexOf("line 900"), 0, "C\n");
    counts.reads.length = 0;
    await vi.advanceTimersByTimeAsync(300);
    await until(() => s.found(rec())?.version === 5);
    expect(counts.all).toBe(1);
    expect(counts.reads).toHaveLength(3);
    expect(s.found(rec())?.findings[0]?.start).toBe(doc.text.indexOf("bad one"));
  });

  it("markup that reaches other lines, or an edit that is not described, reads the whole text again", async () => {
    const { docs, s, rec } = setup({ auto: true, blocks: lineSource() });
    const doc = new FakeDoc("a", "one\ntwo\nthree");
    docs.open(doc);
    await flush();
    change(docs, doc, 0, 0, "::: ");
    await vi.advanceTimersByTimeAsync(300);
    await flush();
    expect(counts.all).toBe(2);
    doc.edit("one\ntwo");
    docs.change(doc);
    await vi.advanceTimersByTimeAsync(300);
    await flush();
    expect(counts.all).toBe(3);
    expect(s.found(rec())?.version).toBe(3);
  });
});
