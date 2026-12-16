import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Doc, type DocumentView, type Look, OpenDocuments } from "./open-documents.ts";
import { type Block, type Found, HOLD_MS, type Located, sweep } from "./sweep.ts";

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

/** One block per line; a line that starts with "bad" has one finding, the whole line. */
const linesOf = (text: string, project = "p"): Block[] => {
  const out: Block[] = [];
  let at = 0;
  for (const line of text.split("\n")) {
    out.push({ start: at, end: at + line.length, key: `${project}:${line}` });
    at += line.length + 1;
  }
  return out;
};

interface Call {
  slice: readonly Block[];
  lane: string;
  signal: AbortSignal;
  finish(): void;
}

function setup(
  opts: {
    slice?: {
      chars: number;
      interactiveChars: number;
      marginChars: number;
      budgetMs: number;
      showEveryMs?: number;
    };
    project?: () => string;
    auto?: boolean;
    throwShow?: boolean;
    costMs?: number;
    onCheck?: () => void;
    concurrency?: number;
    hold?: boolean;
  } = {},
) {
  const calls: Call[] = [];
  const shown: Found<Located>[] = [];
  const logged: string[] = [];
  const checked: string[] = [];
  const docs = new OpenDocuments<FakeDoc>({
    log: (l) => logged.push(l),
    ...(opts.concurrency ? { concurrency: opts.concurrency } : {}),
  });
  const s = sweep<FakeDoc, Located>(docs, {
    name: "test",
    quietMs: () => 300,
    slice: opts.slice ?? { chars: 20, interactiveChars: 10, marginChars: 0, budgetMs: 0 },
    blocks: whole((text) => linesOf(text, opts.project?.() ?? "p")),
    check: (slice, { signal, lane }) =>
      new Promise((resolve) => {
        opts.onCheck?.();
        if (opts.costMs) vi.setSystemTime(Date.now() + opts.costMs);
        for (const b of slice) checked.push(b.key.slice(b.key.indexOf(":") + 1));
        const answer = () =>
          resolve(
            new Map(
              slice
                .filter((b) => b.key.slice(b.key.indexOf(":") + 1).startsWith("bad"))
                .map((b) => [b.key, { findings: [{ start: 0, end: b.end - b.start }] }]),
            ),
          );
        signal.addEventListener("abort", () => resolve(undefined));
        if (opts.auto) return answer();
        calls.push({ slice, lane, signal, finish: answer });
      }),
    ...(opts.hold ? { hold: (f: Located) => [f.start, f.end] as const } : {}),
    log: (l) => logged.push(l),
    clear: () => {},
    show: (found) => {
      shown.push(found);
      if (opts.throwShow) throw new Error("show broke");
    },
  });
  const rec = (key = "a") => docs.get(key) as Doc<FakeDoc>;
  const look = (key: string, l: Look) => docs.look(key, l);
  return { docs, s, calls, shown, logged, checked, rec, look };
}

/** A block source that has only the whole text. */
const whole = (f: (text: string) => Block[]) => ({
  all: async function* ({ text }: { text: string }) {
    yield f(text);
  },
});

const flush = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("sweep (#468)", () => {
  it("checks every block once, places findings at the blocks' offsets, and counts coverage as done of total", async () => {
    const { docs, s, shown, rec } = setup({ auto: true });
    docs.open(new FakeDoc("a", "good\nbad one\nfine"));
    await flush();
    const found = s.found(rec());
    expect(found?.findings).toEqual([{ start: 5, end: 12 }]);
    expect(found?.coverage).toEqual({ done: 15, total: 15, complete: true });
    expect(shown.at(-1)).toBe(found);
  });

  it("an unchanged block is not checked again, and its findings follow it to its new offset (no mapping)", async () => {
    const { docs, s, checked, rec } = setup({ auto: true });
    const doc = new FakeDoc("a", "good\nbad one");
    docs.open(doc);
    await flush();
    expect(checked).toEqual(["good", "bad one"]);
    doc.edit("a new first line\ngood\nbad one");
    docs.change(doc);
    await vi.advanceTimersByTimeAsync(300);
    expect(checked).toEqual(["good", "bad one", "a new first line"]);
    expect(s.found(rec())?.findings).toEqual([{ start: 22, end: 29 }]);
    expect(s.found(rec())?.version).toBe(2);
  });

  it("a block that is gone has its findings dropped", async () => {
    const { docs, s, rec } = setup({ auto: true });
    const doc = new FakeDoc("a", "bad one\nbad two");
    docs.open(doc);
    await flush();
    expect(s.found(rec())?.findings).toHaveLength(2);
    doc.edit("bad two");
    docs.change(doc);
    await vi.advanceTimersByTimeAsync(300);
    expect(s.found(rec())?.findings).toEqual([{ start: 0, end: 7 }]);
  });

  it("checks the caret's block first, then the visible ones with their margin, then the rest; the interactive lane only near the person", async () => {
    const { docs, calls, look } = setup({
      slice: { chars: 100, interactiveChars: 10, marginChars: 5, budgetMs: 0 },
    });
    // line starts: 0, 5, 10, 15, 20, 25, 30
    const lines = ["aaaa", "bbbb", "cccc", "dddd", "eeee", "ffff", "gggg"];
    docs.open(new FakeDoc("a", lines.join("\n")));
    look("a", {
      shown: true,
      editors: [{ active: true, visible: [[10, 19]], carets: [12] }],
    });
    // The first request went out at open, before the look arrived: let it finish, then the look decides the rest.
    docs.invalidate();
    await flush();
    const order: string[] = [];
    for (let i = 0; i < 20 && calls.length > i; i++) {
      calls[i]?.finish();
      order.push(`${calls[i]?.slice.map((b) => b.key.slice(2)).join("+")}@${calls[i]?.lane}`);
      await flush();
    }
    // After the invalidate: the caret's line (cccc) alone, then the visible lines (dddd; bbbb is within the margin), then the rest.
    const afterInvalidate = order.slice(order.indexOf("cccc@interactive"));
    expect(afterInvalidate[0]).toBe("cccc@interactive");
    expect(afterInvalidate[1]).toBe("bbbb+dddd@interactive");
    expect(afterInvalidate[2]).toBe("eeee@interactive");
    expect(afterInvalidate[3]).toBe("aaaa+ffff+gggg@background");
  });

  it("an edit during a slice aborts it; the slices that finished are kept, the aborted one is checked again after the edit", async () => {
    const { docs, calls, checked, rec, s } = setup({
      slice: { chars: 4, interactiveChars: 4, marginChars: 0, budgetMs: 0 },
    });
    const doc = new FakeDoc("a", "aaaa\nbbbb\ncccc");
    docs.open(doc);
    await flush();
    calls[0]?.finish();
    await flush();
    expect(calls).toHaveLength(2);
    doc.edit("aaaa\nbbbb\nccXX");
    docs.change(doc);
    expect(calls[1]?.signal.aborted).toBe(true);
    // A check that answers after the abort changes nothing.
    calls[1]?.finish();
    await flush();
    expect(s.found(rec())?.version ?? 0).toBeLessThan(2);
    await vi.advanceTimersByTimeAsync(300);
    // aaaa was checked before the edit and is kept; bbbb (aborted) and ccXX (new) are checked now.
    expect(checked).toEqual(["aaaa", "bbbb", "bbbb"]);
    for (const c of calls.slice(2)) c.finish();
    await flush();
    for (const c of calls.slice(2)) c.finish();
    await flush();
    expect(checked).toEqual(["aaaa", "bbbb", "bbbb", "ccXX"]);
    expect(s.found(rec())?.coverage.complete).toBe(true);
  });

  it("close, reopen and edit: the new record starts with nothing checked, and the old record's late answer shows nothing", async () => {
    const { docs, calls, shown, checked, rec, s } = setup();
    const first = new FakeDoc("a", "bad one");
    docs.open(first);
    await flush();
    const old = rec();
    docs.close(first);
    calls[0]?.finish();
    await flush();
    expect(shown).toEqual([]);
    expect(s.found(old)).toBeUndefined();
    const second = new FakeDoc("a", "bad one");
    docs.open(second);
    await flush();
    // The same text is checked again: nothing came across from the closed record.
    expect(checked).toEqual(["bad one", "bad one"]);
    second.edit("bad two");
    docs.change(second);
    await vi.advanceTimersByTimeAsync(300);
    expect(rec()).not.toBe(old);
    expect(s.found(rec())).toBeUndefined();
  });

  it("two editors on one document: either one's visible lines count; the active editor's caret decides the first block", async () => {
    const { docs, calls, look } = setup({
      slice: { chars: 100, interactiveChars: 100, marginChars: 0, budgetMs: 0 },
    });
    docs.open(new FakeDoc("a", "aaaa\nbbbb\ncccc\ndddd\neeee"));
    look("a", {
      shown: true,
      editors: [
        { active: false, visible: [[0, 4]], carets: [0] },
        { active: true, visible: [[15, 19]], carets: [21] },
      ],
    });
    docs.invalidate();
    await flush();
    const mine = calls.filter((c) => c.slice.length < 5);
    expect(mine[0]?.slice.map((b) => b.key)).toEqual(["p:eeee"]);
    mine[0]?.finish();
    await flush();
    expect(calls.at(-1)?.slice.map((b) => b.key)).toEqual(["p:aaaa", "p:dddd"]);
  });

  it("a document shown only in the live editor has no text editor and counts as wholly visible: no block waits as idle", async () => {
    const { docs, calls, look } = setup({
      slice: { chars: 8, interactiveChars: 4, marginChars: 0, budgetMs: 0 },
    });
    docs.open(new FakeDoc("a", "aaaa\nbbbb\ncccc\ndddd"));
    look("a", { shown: true, editors: [] });
    docs.invalidate();
    await flush();
    const after = calls;
    // Wholly visible but not under a caret: background lane, blocks in text order, chars per slice.
    expect(after[0]?.lane).toBe("background");
    expect(after[0]?.slice.map((b) => b.key)).toEqual(["p:aaaa", "p:bbbb"]);
  });

  it("a hidden document waits for the shown one's blocks when reads are queued", async () => {
    const { docs, calls, look } = setup({
      concurrency: 1,
      slice: { chars: 100, interactiveChars: 100, marginChars: 0, budgetMs: 0 },
    });
    docs.open(new FakeDoc("c", "cccc"));
    await flush();
    docs.open(new FakeDoc("a", "aaaa"));
    docs.open(new FakeDoc("b", "bbbb"));
    look("a", { shown: false, editors: [] });
    look("b", { shown: true, editors: [{ active: true, visible: [[0, 4]], carets: [0] }] });
    // Both documents have asked for a place by now; the shown one gets it first.
    await flush();
    calls[0]?.finish();
    await flush();
    expect(calls.map((c) => c.slice[0]?.key)).toEqual(["p:cccc", "p:bbbb"]);
    calls[1]?.finish();
    await flush();
    expect(calls.map((c) => c.slice[0]?.key)).toEqual(["p:cccc", "p:bbbb", "p:aaaa"]);
  });

  it("a 50,000-line document: slices of the cap, the event loop gets a turn between them, shows are throttled, coverage climbs to complete", async () => {
    const text = Array.from({ length: 50_000 }, (_, i) =>
      i % 1000 === 0 ? `bad ${i}` : `line ${i}`,
    ).join("\n");
    let turns = 0;
    const seenTurns: number[] = [];
    const { docs, s, shown, rec, look } = setup({
      auto: true,
      costMs: 10,
      onCheck: () => {
        seenTurns.push(turns);
        setTimeout(() => turns++, 0);
      },
      slice: {
        chars: 20_000,
        interactiveChars: 4_000,
        marginChars: 1_000,
        budgetMs: 8,
        showEveryMs: 750,
      },
    });
    const doc = new FakeDoc("a", text);
    look("a", { shown: true, editors: [] });
    docs.open(doc);
    look("a", { shown: true, editors: [{ active: true, visible: [[0, 2000]], carets: [10] }] });
    await vi.advanceTimersByTimeAsync(100);
    expect(s.found(rec())?.coverage.complete).toBe(true);
    expect(s.found(rec())?.findings).toHaveLength(50);
    // The first slice and the last show; the slices between do not (each costs 10 ms, the cadence is 750).
    expect(shown.length).toBe(2);
    expect(shown.at(-1)?.coverage).toEqual({
      done: text.length - 49_999,
      total: text.length - 49_999,
      complete: true,
    });
    // Slices of the cap: far fewer checks than blocks, and the event loop ran between every two of them.
    expect(seenTurns.length).toBeGreaterThan(5);
    expect(seenTurns.length).toBeLessThan(60);
    expect(seenTurns.every((t, i) => i < 2 || t > (seenTurns[i - 1] ?? 0))).toBe(true);
  });

  it("show is throttled while slices finish, and the first and the last slice always show", async () => {
    const { docs, calls, shown } = setup({
      slice: { chars: 4, interactiveChars: 4, marginChars: 0, budgetMs: 0, showEveryMs: 750 },
    });
    docs.open(new FakeDoc("a", "aaaa\nbbbb\ncccc\ndddd"));
    await flush();
    for (let i = 0; i < 4; i++) {
      calls[i]?.finish();
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(shown.map((f) => f.coverage.done)).toEqual([4, 16]);
    expect(shown.at(-1)?.coverage.complete).toBe(true);
  });

  it("a check that throws is logged and the other documents still sweep; a show that throws is logged", async () => {
    const logged: string[] = [];
    const docs = new OpenDocuments<FakeDoc>({ log: (l) => logged.push(l) });
    const seen: string[] = [];
    sweep<FakeDoc, Located>(docs, {
      name: "t",
      slice: { chars: 100, interactiveChars: 100, marginChars: 0, budgetMs: 0 },
      blocks: whole((text) => linesOf(text)),
      check: async (slice) => {
        if (slice[0]?.key === "p:boom") throw new Error("check broke");
        return new Map();
      },
      log: (l) => logged.push(l),
      clear: () => {},
      show: (f, d) => {
        seen.push(d.key);
        throw new Error(`show broke ${f.version}`);
      },
    });
    docs.open(new FakeDoc("a", "boom"));
    docs.open(new FakeDoc("b", "fine"));
    await flush();
    expect(logged.join("\n")).toContain("check broke");
    expect(logged.join("\n")).toContain("show broke 1");
    expect(seen).toEqual(["b"]);
  });

  it("a changed key is checked again; a key that stays is not; a result for another key is ignored and a missing one is no findings", async () => {
    let project = "one";
    const { docs, s, checked, rec } = setup({ auto: true, project: () => project });
    const doc = new FakeDoc("a", "bad x");
    docs.open(doc);
    await flush();
    doc.edit("bad x");
    docs.change(doc);
    await vi.advanceTimersByTimeAsync(300);
    expect(checked).toEqual(["bad x"]);
    project = "two";
    doc.edit("bad x");
    docs.change(doc);
    await vi.advanceTimersByTimeAsync(300);
    expect(checked).toEqual(["bad x", "bad x"]);
    expect(s.found(rec())?.findings).toHaveLength(1);

    const docs2 = new OpenDocuments<FakeDoc>({ log: () => {} });
    const s2 = sweep<FakeDoc, Located>(docs2, {
      name: "wrong",
      slice: { chars: 100, interactiveChars: 100, marginChars: 0, budgetMs: 0 },
      blocks: whole((text) => linesOf(text)),
      check: async () => new Map([["p:stranger", { findings: [{ start: 0, end: 1 }] }]]),
      log: () => {},
      clear: () => {},
      show: () => {},
    });
    docs2.open(new FakeDoc("a", "one"));
    await flush();
    const f = s2.found(docs2.get("a") as Doc<FakeDoc>);
    expect(f?.findings).toEqual([]);
    expect(f?.coverage.complete).toBe(true);
  });

  it("invalidate and rerun check every block again", async () => {
    const { docs, s, checked, rec } = setup({ auto: true });
    docs.open(new FakeDoc("a", "one\ntwo"));
    await flush();
    expect(checked).toHaveLength(2);
    docs.invalidate();
    await flush();
    expect(checked).toHaveLength(4);
    s.rerun(rec());
    await flush();
    expect(checked).toHaveLength(6);
  });

  describe("the hold-back at the caret", () => {
    const typing = async () => {
      const t = setup({ auto: true, hold: true });
      const doc = new FakeDoc("a", "fine\nbad word");
      t.docs.open(doc);
      await flush();
      return { ...t, doc };
    };
    it("holds the finding the caret is on, but it stays in findings; it is drawn when the caret leaves", async () => {
      const { s, shown, look, rec, docs, doc } = await typing();
      doc.edit("fine\nbad word!");
      look("a", { shown: true, editors: [{ active: true, visible: [[0, 20]], carets: [10] }] });
      docs.change(doc);
      look("a", { shown: true, editors: [{ active: true, visible: [[0, 20]], carets: [10] }] });
      await vi.advanceTimersByTimeAsync(300);
      let found = s.found(rec());
      expect(found?.findings).toHaveLength(1);
      expect(found?.held).toHaveLength(1);
      const before = shown.length;
      // The caret goes to the first line: the word is drawn.
      look("a", { shown: true, editors: [{ active: true, visible: [[0, 20]], carets: [1] }] });
      found = s.found(rec());
      expect(shown.length).toBe(before + 1);
      expect(found?.held).toEqual([]);
      expect(found?.findings).toHaveLength(1);
    });

    it("holds it for 1,000 ms at most", async () => {
      const { s, shown, look, rec, docs, doc } = await typing();
      doc.edit("fine\nbad word!");
      docs.change(doc);
      look("a", { shown: true, editors: [{ active: true, visible: [[0, 20]], carets: [10] }] });
      await vi.advanceTimersByTimeAsync(300);
      expect(s.found(rec())?.held).toHaveLength(1);
      const before = shown.length;
      await vi.advanceTimersByTimeAsync(HOLD_MS - 1);
      expect(s.found(rec())?.held).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(s.found(rec())?.held).toEqual([]);
      expect(shown.length).toBe(before + 1);
      expect(shown.at(-1)?.held).toEqual([]);
    });

    it("holds nothing without a caret or when the caret is on another word", async () => {
      const { s, look, rec, docs, doc } = await typing();
      doc.edit("fine\nbad word!");
      docs.change(doc);
      look("a", { shown: true, editors: [] });
      await vi.advanceTimersByTimeAsync(300);
      expect(s.found(rec())?.held).toEqual([]);
      look("a", { shown: true, editors: [{ active: true, visible: [[0, 20]], carets: [2] }] });
      expect(s.found(rec())?.held).toEqual([]);
    });
  });
});
