import type { CheckVerdict, PanGlossEngine, RoutedWord } from "@vern/engine";
import { SpellEngine } from "@vern/engine";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SEVERITY, type SpellFinding } from "./spell-checker.ts";
import { type AcceptedShare, SpellController, type SpellDoc } from "./spell-controller.ts";
import type { TextEdit } from "./spell-ranges.ts";

interface Doc extends SpellDoc {
  version: number;
  text: string;
  visible: [number, number][];
}

/** Words are runs of letters; "bad..." words are misspelled. */
function setup(
  text: string,
  visible: [number, number][],
  maxWords = 1000,
  more: {
    wholeFirst?: boolean;
    markup?: (d: Doc, e: TextEdit) => boolean;
    hasMarkup?: (d: Doc) => boolean;
    /** Held by every `words` call: a test releases it to let the run go on. */
    gate?: { p?: Promise<void> };
    overCap?: (d: Doc, maxWords: number) => void;
    shown?: (d: Doc) => boolean;
  } = {},
) {
  const doc: Doc = { key: "file:///a.txt", version: 1, text, visible };
  const ranges: (readonly [number, number] | undefined)[] = [];
  const checked: string[][] = [];
  const published: SpellFinding[][] = [];
  const logs: string[] = [];
  const shares: (AcceptedShare | undefined)[] = [];
  const engine = {
    state: { kind: "idle" },
    check: async (words: string[]) => {
      checked.push(words);
      return {
        ok: true,
        value: words.map(
          (w) => ({ status: w.startsWith("bad") ? "misspelled" : "accepted" }) as CheckVerdict,
        ),
      };
    },
  } as unknown as PanGlossEngine;
  const spell = new SpellEngine(engine);
  const c = new SpellController<Doc>({
    settings: () => ({ enabled: true, severity: DEFAULT_SEVERITY, debounceMs: 10, maxWords }),
    eligible: () => true,
    words: async (d, _s, range) => {
      ranges.push(range);
      await more.gate?.p;
      const [a, b] = range ?? [0, d.text.length];
      const out: RoutedWord[] = [];
      for (const m of d.text.slice(a, b).matchAll(/[\p{L}\p{N}]+/gu))
        out.push({
          text: m[0],
          start: a + m.index,
          end: a + m.index + m[0].length,
          project: "/p",
          lang: "x",
        });
      return out;
    },
    visible: (d) => d.visible,
    length: (d) => d.text.length,
    ...(more.wholeFirst ? { checkWholeFirst: true } : {}),
    ...(more.overCap ? { overCap: more.overCap } : {}),
    ...(more.shown ? { shown: more.shown } : {}),
    ...(more.markup ? { markup: more.markup } : {}),
    ...(more.hasMarkup ? { hasMarkup: more.hasMarkup } : {}),
    accepted: (_d, share) => shares.push(share),
    // Whole lines with their line break, as the host widens a range, so neighbouring lines join.
    align: (d, [a, b]) => {
      const s = d.text.lastIndexOf("\n", a - 1) + 1;
      const e = d.text.indexOf("\n", b);
      return [s, e < 0 ? d.text.length : e + 1];
    },
    spellOf: async () => spell,
    ignored: async () => new Set(),
    publish: (_d, f) => published.push([...f]),
    clear: () => published.push([]),
    log: (l) => logs.push(l),
  });
  return { c, doc, ranges, checked, published, logs, shares };
}

const TEXT = "bad1 ok1\nbad2 ok2\nbad3 ok3\n";
// Line starts: 0, 9, 18.
const L1: [number, number] = [0, 8];
const L2: [number, number] = [9, 17];
const L3: [number, number] = [18, 26];
const words = (f: readonly SpellFinding[]) => f.map((x) => x.word);
const last = <T>(a: T[]): T => a[a.length - 1] as T;

describe("SpellController checks only visible and changed ranges (#103)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("segments and checks only the visible lines", async () => {
    const t = setup(TEXT, [L1]);
    t.c.schedule(t.doc);
    await vi.advanceTimersByTimeAsync(20);
    expect(t.ranges).toEqual([[0, 9]]);
    expect(words(last(t.published))).toEqual(["bad1"]);
  });

  it("scrolling checks only the newly visible lines and keeps the earlier verdicts", async () => {
    const t = setup(TEXT, [L1]);
    t.c.schedule(t.doc);
    await vi.advanceTimersByTimeAsync(20);
    t.doc.visible = [L1, L3];
    t.c.schedule(t.doc);
    await vi.advanceTimersByTimeAsync(20);
    expect(last(t.ranges)).toEqual([18, 27]);
    expect(words(last(t.published))).toEqual(["bad1", "bad3"]);
  });

  it("does not segment again for ranges already checked", async () => {
    const t = setup(TEXT, [L1, L2]);
    t.c.schedule(t.doc);
    await vi.advanceTimersByTimeAsync(20);
    const n = t.ranges.length;
    t.doc.visible = [L1];
    t.c.schedule(t.doc);
    await vi.advanceTimersByTimeAsync(20);
    expect(t.ranges.length).toBe(n);
    expect(words(last(t.published))).toEqual(["bad1", "bad2"]);
  });

  it("an edit rechecks only the changed line and shifts findings after it", async () => {
    const t = setup(TEXT, [L1, L2, L3]);
    t.c.schedule(t.doc);
    await vi.advanceTimersByTimeAsync(20);
    expect(words(last(t.published))).toEqual(["bad1", "bad2", "bad3"]);
    // Type "xx" before "ok2": line 2 grows by 3 ("xx " inserted at 14).
    t.doc.text = "bad1 ok1\nbad2 xx ok2\nbad3 ok3\n";
    t.doc.version = 2;
    t.doc.visible = [
      [0, 8],
      [9, 20],
      [21, 29],
    ];
    t.c.schedule(t.doc, undefined, [{ start: 14, oldLength: 0, newLength: 3 }]);
    await vi.advanceTimersByTimeAsync(20);
    expect(last(t.ranges)).toEqual([9, 21]);
    const f = last(t.published);
    expect(words(f)).toEqual(["bad1", "bad2", "bad3"]);
    expect(f.map((x) => text(t.doc, x))).toEqual(["bad1", "bad2", "bad3"]);
  });

  it("an edit outside the screen is still checked (the changed region)", async () => {
    const t = setup(TEXT, [L1]);
    t.c.schedule(t.doc);
    await vi.advanceTimersByTimeAsync(20);
    t.doc.text = "bad1 ok1\nbad2 ok2\nbad3 ok3 bad4\n";
    t.doc.version = 2;
    t.c.schedule(t.doc, undefined, [{ start: 26, oldLength: 0, newLength: 5 }]);
    await vi.advanceTimersByTimeAsync(20);
    expect(last(t.ranges)).toEqual([18, 32]);
    expect(words(last(t.published))).toEqual(["bad1", "bad3", "bad4"]);
  });

  it("scrolling through the whole document ends with the same findings as checking it whole", async () => {
    const t = setup(TEXT, [L1]);
    t.c.schedule(t.doc);
    await vi.advanceTimersByTimeAsync(20);
    for (const v of [L2, L3]) {
      t.doc.visible = [v];
      t.c.schedule(t.doc);
      await vi.advanceTimersByTimeAsync(20);
    }
    const whole = setup(TEXT, [[0, TEXT.length]]);
    whole.c.schedule(whole.doc);
    await vi.advanceTimersByTimeAsync(20);
    expect(last(t.published)).toEqual(last(whole.published));
  });

  it("the word cap counts the words checked so far, then only the lines in view stay read, with one notice", async () => {
    const notes: number[] = [];
    const t = setup(TEXT, [L1], 5, { overCap: (_d, n) => notes.push(n) });
    t.c.schedule(t.doc);
    await vi.advanceTimersByTimeAsync(20);
    expect(words(last(t.published))).toEqual(["bad1"]);
    expect(notes).toEqual([]);
    t.doc.visible = [L1, L2, L3];
    t.c.schedule(t.doc);
    await vi.advanceTimersByTimeAsync(20);
    // Not skipped: the findings are shown, the cap only says so.
    expect(words(last(t.published))).toEqual(["bad1", "bad2", "bad3"]);
    expect(notes).toEqual([5]);
    expect(t.logs.some((l) => l.includes("vern.spell.maxWords"))).toBe(true);
  });

  it("a refresh forgets earlier verdicts and checks the visible lines again", async () => {
    const t = setup(TEXT, [L1]);
    t.c.schedule(t.doc);
    await vi.advanceTimersByTimeAsync(20);
    t.c.refresh([t.doc]);
    await vi.advanceTimersByTimeAsync(20);
    expect(t.ranges).toEqual([
      [0, 9],
      [0, 9],
    ]);
  });

  it("a partial run leaves the share alone, a run that covers the document gives it", async () => {
    const t = setup(TEXT, [L1]);
    t.c.schedule(t.doc);
    await vi.advanceTimersByTimeAsync(20);
    expect(last(t.shares)?.complete).toBe(false);
    t.doc.visible = [L1, L2, L3];
    t.c.schedule(t.doc);
    await vi.advanceTimersByTimeAsync(20);
    const share = last(t.shares);
    expect(share?.complete).toBe(true);
    // ok1 ok2 ok3: every line, not only the last run's.
    expect(share?.counts).toEqual([{ language: "x", chars: 9, words: 3 }]);
  });

  it("the first check reads the whole document, so the share is complete at once", async () => {
    const t = setup(TEXT, [L1], 1000, { wholeFirst: true });
    t.c.schedule(t.doc);
    await vi.advanceTimersByTimeAsync(20);
    expect(t.ranges).toEqual([[0, 27]]);
    expect(last(t.shares)?.complete).toBe(true);
    expect(words(last(t.published))).toEqual(["bad1", "bad2", "bad3"]);
  });

  it("an edit to language markup rereads the whole document, a plain edit only its line", async () => {
    const t = setup(TEXT, [[0, 26]], 1000, {
      wholeFirst: true,
      markup: (d, e) => d.text.slice(e.start, e.start + e.newLength).includes("{"),
    });
    t.c.schedule(t.doc);
    await vi.advanceTimersByTimeAsync(20);
    t.doc.text = "bad1 ok1\nbad2 ok2\nbad3 ok3 x\n";
    t.doc.version = 2;
    t.c.schedule(t.doc, undefined, [{ start: 26, oldLength: 0, newLength: 2 }]);
    await vi.advanceTimersByTimeAsync(20);
    expect(last(t.ranges)).toEqual([18, 29]);
    t.doc.text = "bad1 [ok1]{ws=ar}\nbad2 ok2\nbad3 ok3 x\n";
    t.doc.version = 3;
    t.c.schedule(t.doc, undefined, [{ start: 5, oldLength: 0, newLength: 9 }]);
    await vi.advanceTimersByTimeAsync(20);
    expect(last(t.ranges)).toEqual([0, t.doc.text.length]);
  });

  describe("a long document, with checkWholeFirst", () => {
    // 3000 lines of 2 distinct words each: about 31k characters, more than one whole-read chunk (20k).
    const lines = Array.from({ length: 3000 }, (_, i) => `bad${i} ok${i}`);
    const big = `${lines.join("\n")}\n`;
    const start = (n: number) => lines.slice(0, n).join("\n").length + (n > 0 ? 1 : 0);
    const win = (a: number, b: number): [number, number] => [start(a), start(b) - 1];
    const partial = (r: readonly [number, number] | undefined, len: number) =>
      r !== undefined && r[1] - r[0] < len;

    it("over the cap by a real count: visible range, more after a scroll, never read whole, one notice", async () => {
      const notes: number[] = [];
      const t = setup(big, [win(0, 2)], 3, { wholeFirst: true, overCap: (_d, n) => notes.push(n) });
      t.c.schedule(t.doc);
      await vi.advanceTimersByTimeAsync(20);
      expect(words(last(t.published))).toEqual(["bad0", "bad1"]);
      t.doc.visible = [win(0, 2), win(2000, 2002)];
      t.c.schedule(t.doc);
      await vi.advanceTimersByTimeAsync(20);
      expect(words(last(t.published))).toEqual(["bad0", "bad1", "bad2000", "bad2001"]);
      expect(t.ranges.every((r) => partial(r, big.length))).toBe(true);
      // The count stopped in the first chunk, then only the lines in view were read.
      expect(t.ranges.slice(1)).toEqual([
        [0, start(2)],
        [start(2000), start(2002)],
      ]);
      expect(notes).toEqual([3]);
      expect(t.logs.filter((l) => l.includes("more than 3 distinct words"))).toHaveLength(1);
    });

    it("says so once over edits, a scroll and a refresh, rereading the edited line only", async () => {
      const notes: number[] = [];
      const t = setup(big, [win(0, 2)], 3, { wholeFirst: true, overCap: (_d, n) => notes.push(n) });
      t.c.schedule(t.doc);
      await vi.advanceTimersByTimeAsync(20);
      const before = t.ranges.length;
      t.doc.text = big.replace("ok1\n", "bad9x\n");
      t.doc.version = 2;
      t.c.schedule(t.doc, undefined, [{ start: start(1) + 5, oldLength: 3, newLength: 5 }]);
      await vi.advanceTimersByTimeAsync(20);
      expect(t.ranges.slice(before)).toEqual([[start(1), start(2) + 2]]);
      expect(words(last(t.published))).toEqual(["bad0", "bad1", "bad9x"]);
      t.doc.visible = [win(10, 12)];
      t.c.schedule(t.doc);
      await vi.advanceTimersByTimeAsync(20);
      t.c.refresh([t.doc]);
      await vi.advanceTimersByTimeAsync(20);
      expect(notes).toEqual([3]);
      expect(t.logs.filter((l) => l.includes("vern.spell.maxWords"))).toHaveLength(1);
      expect(t.ranges.every((r) => partial(r, big.length))).toBe(true);
    });

    it("a long repetitive document under the cap is read whole, in chunks, with no notice", async () => {
      const rep = `${Array.from({ length: 3000 }, (_, i) => (i % 2 ? "bad1 ok1" : "bad2 ok2")).join("\n")}\n`;
      const notes: number[] = [];
      const t = setup(rep, [[0, 8]], 5, { wholeFirst: true, overCap: (_d, n) => notes.push(n) });
      t.c.schedule(t.doc);
      await vi.advanceTimersByTimeAsync(20);
      // Counted over the whole text in pieces (no read of it all at once), and every line is checked.
      expect(t.ranges.length).toBeGreaterThan(1);
      expect(t.ranges.every((r) => partial(r, rep.length))).toBe(true);
      expect(words(last(t.published)).length).toBe(3000);
      expect(notes).toEqual([]);
      expect(t.logs.filter((l) => l.includes("vern.spell.maxWords"))).toHaveLength(0);
      // An edit does not read the document again.
      const n = t.ranges.length;
      t.doc.text = `Z${rep}`;
      t.doc.version = 2;
      t.c.schedule(t.doc, undefined, [{ start: 0, oldLength: 0, newLength: 1 }]);
      await vi.advanceTimersByTimeAsync(20);
      expect(t.ranges.length - n).toBe(1);
      expect(notes).toEqual([]);
    });

    it("a document no editor shows is not read once over the cap and says nothing until it is shown", async () => {
      const notes: number[] = [];
      let shown = false;
      const t = setup(big, [[0, big.length]], 3, {
        wholeFirst: true,
        overCap: (_d, n) => notes.push(n),
        shown: () => shown,
      });
      t.c.schedule(t.doc);
      await vi.advanceTimersByTimeAsync(20);
      // Only the count's first chunk was read, not the document.
      expect(t.ranges.length).toBe(1);
      expect(partial(t.ranges[0], big.length)).toBe(true);
      expect(notes).toEqual([]);
      t.doc.version = 2;
      t.c.schedule(t.doc, undefined, [{ start: 0, oldLength: 0, newLength: 1 }]);
      await vi.advanceTimersByTimeAsync(20);
      expect(t.ranges.length).toBe(1);
      shown = true;
      t.doc.visible = [win(0, 2)];
      t.c.schedule(t.doc);
      await vi.advanceTimersByTimeAsync(20);
      expect(notes).toEqual([3]);
      expect(words(last(t.published))).toEqual(["bad0", "bad1"]);
      expect(t.ranges.every((r) => partial(r, big.length))).toBe(true);
    });

    it("a deletion of markup rebuilds only the lines in view, committing when it finishes", async () => {
      const gate: { p?: Promise<void> } = {};
      const t = setup(big, [win(0, 2)], 3, { wholeFirst: true, hasMarkup: () => true, gate });
      t.c.schedule(t.doc);
      await vi.advanceTimersByTimeAsync(20);
      const before = t.published.length;
      let release: () => void = () => {};
      gate.p = new Promise<void>((r) => {
        release = r;
      });
      t.doc.version = 2;
      t.c.schedule(t.doc, undefined, [{ start: 0, oldLength: 1, newLength: 0 }]);
      await vi.advanceTimersByTimeAsync(20);
      expect(t.published.length).toBe(before);
      release();
      await vi.advanceTimersByTimeAsync(20);
      expect(t.published.length).toBe(before + 1);
      expect(t.ranges.every((r) => partial(r, big.length))).toBe(true);
    });

    it("a short document under the cap is read whole first", async () => {
      const t = setup(TEXT, [L1], 100, { wholeFirst: true });
      t.c.schedule(t.doc);
      await vi.advanceTimersByTimeAsync(20);
      expect(t.ranges).toEqual([[0, TEXT.length]]);
    });

    it("a short document over the cap falls back to the visible lines", async () => {
      const notes: number[] = [];
      const t = setup(TEXT, [L1], 2, { wholeFirst: true, overCap: (_d, n) => notes.push(n) });
      t.c.schedule(t.doc);
      await vi.advanceTimersByTimeAsync(20);
      expect(t.ranges).toEqual([
        [0, TEXT.length],
        [0, 9],
      ]);
      expect(words(last(t.published))).toEqual(["bad1"]);
      expect(notes).toEqual([2]);
    });
  });

  describe("deleted markup", () => {
    const has = (d: Doc) => /[[\]{}]|^---/m.test(d.text);
    const deleted = async (before: string, from: number, count: number) => {
      const t = setup(before, [[0, before.length]], 1000, { wholeFirst: true, hasMarkup: has });
      t.c.schedule(t.doc);
      await vi.advanceTimersByTimeAsync(20);
      t.doc.text = before.slice(0, from) + before.slice(from + count);
      t.doc.version = 2;
      t.c.schedule(t.doc, undefined, [{ start: from, oldLength: count, newLength: 0 }]);
      await vi.advanceTimersByTimeAsync(20);
      return { ranges: last(t.ranges), length: t.doc.text.length };
    };

    it("rereads the whole document after `]{ws=..}` is deleted", async () => {
      const text = "bad1 [ok1]{ws=ar}\nbad2 ok2\nbad3 ok3\n";
      const r = await deleted(text, text.indexOf("]{ws=ar}"), 8);
      expect(r.ranges).toEqual([0, r.length]);
    });

    it("rereads the whole document after `[` is deleted", async () => {
      const text = "bad1 [ok1]{ws=ar}\nbad2 ok2\nbad3 ok3\n";
      const r = await deleted(text, 5, 1);
      expect(r.ranges).toEqual([0, r.length]);
    });

    it("rereads the whole document after the front matter `---` is deleted", async () => {
      const text = "---\nlanguages: [sw]\n---\nbad1 ok1\nbad2 ok2\n";
      const r = await deleted(text, 0, 4);
      expect(r.ranges).toEqual([0, r.length]);
    });

    it("rereads only the line when the document holds no markup", async () => {
      const text = "bad1 ok1\nbad2 ok2\nbad3 ok3\n";
      const r = await deleted(text, 10, 1);
      expect(r.ranges).toEqual([9, 17]);
    });
  });

  it("deleting the last text clears the diagnostics and the share", async () => {
    const t = setup("bad ok", [[0, 6]], 1000, { wholeFirst: true });
    t.c.schedule(t.doc);
    await vi.advanceTimersByTimeAsync(20);
    expect(words(last(t.published))).toEqual(["bad"]);
    expect(last(t.shares)).toBeDefined();
    t.doc.text = "";
    t.doc.version = 2;
    t.c.schedule(t.doc, undefined, [{ start: 0, oldLength: 6, newLength: 0 }]);
    await vi.advanceTimersByTimeAsync(20);
    expect(last(t.published)).toEqual([]);
    expect(last(t.shares)).toBeUndefined();
  });

  it("an aborted whole rebuild leaves it to the next run: coverage ends whole", async () => {
    const gate: { p?: Promise<void> } = {};
    const t = setup(TEXT, [L1], 1000, {
      wholeFirst: true,
      markup: (d, e) => d.text.slice(e.start, e.start + e.newLength).includes("{"),
      gate,
    });
    t.c.schedule(t.doc);
    await vi.advanceTimersByTimeAsync(20);
    let release = () => {};
    gate.p = new Promise<void>((r) => {
      release = r;
    });
    t.doc.text = "bad1 {ok1}\nbad2 ok2\nbad3 ok3\n";
    t.doc.version = 2;
    t.c.schedule(t.doc, undefined, [{ start: 5, oldLength: 0, newLength: 6 }]);
    await vi.advanceTimersByTimeAsync(20);
    // The person types on while the rebuild waits: it is aborted.
    t.doc.text = "bad1 {ok1}\nbad2 ok2\nbad3 ok3 x\n";
    t.doc.version = 3;
    t.c.schedule(t.doc, undefined, [{ start: t.doc.text.length - 1, oldLength: 0, newLength: 2 }]);
    gate.p = undefined;
    release();
    await vi.advanceTimersByTimeAsync(40);
    expect(last(t.ranges)).toEqual([0, t.doc.text.length]);
    expect(last(t.shares)?.complete).toBe(true);
    expect(words(last(t.published))).toEqual(["bad1", "bad2", "bad3"]);
  });
});

const text = (d: Doc, f: SpellFinding) => d.text.slice(f.start, f.end);
