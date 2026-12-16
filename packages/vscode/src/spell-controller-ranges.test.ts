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
  more: {
    markup?: (d: Doc, e: TextEdit) => boolean;
    hasMarkup?: (d: Doc) => boolean;
    /** Held by every `words` call: a test releases it to let the run go on. */
    gate?: { p?: Promise<void> };
    /** `words` calls after this many wait for `gate` (undefined: none wait). */
    holdAfter?: number;
    isActive?: (d: Doc) => boolean;
    order?: string[];
    /** The ignore list the run reads (the test may add to it). */
    ignore?: Set<string>;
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
    settings: () => ({ enabled: true, severity: DEFAULT_SEVERITY, debounceMs: 10 }),
    eligible: () => true,
    words: async (d, _s, range) => {
      ranges.push(range);
      more.order?.push(d.key);
      if (more.holdAfter === undefined || ranges.length > more.holdAfter) await more.gate?.p;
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
    ...(more.isActive ? { isActive: more.isActive } : {}),
    length: (d) => d.text.length,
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
    ignored: async () => more.ignore ?? new Set(),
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
const text = (d: Doc, f: SpellFinding) => d.text.slice(f.start, f.end);

describe("SpellController checks the whole document: what is in view first, then the rest (#103, #214)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("shows the visible lines first, then checks the rest in a later batch", async () => {
    const t = setup(TEXT, [L1]);
    t.c.schedule(t.doc);
    await vi.advanceTimersByTimeAsync(20);
    expect(t.ranges).toEqual([
      [0, 9],
      [9, 27],
    ]);
    expect(words(t.published[0] ?? [])).toEqual(["bad1"]);
    expect(words(last(t.published))).toEqual(["bad1", "bad2", "bad3"]);
  });

  it("scrolling to lines already checked reads nothing again", async () => {
    const t = setup(TEXT, [L1]);
    t.c.schedule(t.doc);
    await vi.advanceTimersByTimeAsync(20);
    const n = t.ranges.length;
    t.doc.visible = [L1, L3];
    t.c.schedule(t.doc);
    await vi.advanceTimersByTimeAsync(20);
    expect(t.ranges.length).toBe(n);
    expect(words(last(t.published))).toEqual(["bad1", "bad2", "bad3"]);
  });

  it("an edit rechecks only the changed line and shifts findings after it", async () => {
    const t = setup(TEXT, [L1, L2, L3]);
    t.c.schedule(t.doc);
    await vi.advanceTimersByTimeAsync(20);
    expect(words(last(t.published))).toEqual(["bad1", "bad2", "bad3"]);
    const n = t.ranges.length;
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
    expect(t.ranges.slice(n)).toEqual([[9, 21]]);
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
    expect(words(last(t.published))).toEqual(["bad1", "bad2", "bad3", "bad4"]);
  });

  it("a refresh forgets earlier verdicts and checks again, visible lines first", async () => {
    const t = setup(TEXT, [L1]);
    t.c.schedule(t.doc);
    await vi.advanceTimersByTimeAsync(20);
    t.c.refresh([t.doc]);
    await vi.advanceTimersByTimeAsync(20);
    expect(t.ranges).toEqual([
      [0, 9],
      [9, 27],
      [0, 9],
      [9, 27],
    ]);
  });

  it("a word put on a list drops its held findings and its not-known count with no new check", async () => {
    const ignore = new Set<string>();
    const t = setup(TEXT, [L1], { ignore });
    t.c.schedule(t.doc);
    await vi.advanceTimersByTimeAsync(20);
    expect(words(last(t.published))).toEqual(["bad1", "bad2", "bad3"]);
    expect(last(t.shares)?.unknown).toBe(3);
    const asks = t.checked.length;
    const reads = t.ranges.length;

    ignore.add("bad2");
    const shown = t.published.length;
    t.c.dropWords([t.doc], "x", ["bad2"]);
    expect(words(last(t.published))).toEqual(["bad1", "bad3"]);
    expect(last(t.shares)?.unknown).toBe(2);
    // A word of another language stays, and nothing was sent to PanGloss or read again.
    t.c.dropWords([t.doc], "y", ["bad1"]);
    expect(words(last(t.published))).toEqual(["bad1", "bad3"]);
    await vi.advanceTimersByTimeAsync(2000);
    expect(t.checked.length).toBe(asks);
    expect(t.ranges.length).toBe(reads);
    // The other squiggles never left the screen: every list shown after the click holds them.
    for (const f of t.published.slice(shown)) expect(words(f)).toEqual(["bad1", "bad3"]);
  });

  it("the share is complete only once the batches cover the document", async () => {
    const t = setup(TEXT, [L1]);
    t.c.schedule(t.doc);
    await vi.advanceTimersByTimeAsync(20);
    expect(t.shares[0]?.complete).toBe(false);
    const share = last(t.shares);
    expect(share?.complete).toBe(true);
    expect(share?.counts).toEqual([{ language: "x", chars: 9, words: 3 }]);
  });

  it("an edit to language markup checks the document again, a plain edit only its line", async () => {
    const t = setup(TEXT, [[0, 26]], {
      markup: (d, e) => d.text.slice(e.start, e.start + e.newLength).includes("{"),
    });
    t.c.schedule(t.doc);
    await vi.advanceTimersByTimeAsync(20);
    t.doc.text = "bad1 ok1\nbad2 ok2\nbad3 ok3 x\n";
    t.doc.version = 2;
    t.c.schedule(t.doc, undefined, [{ start: 26, oldLength: 0, newLength: 2 }]);
    await vi.advanceTimersByTimeAsync(20);
    expect(last(t.ranges)).toEqual([18, 29]);
    t.doc.text = "bad1 [ok1]{lang=ar}\nbad2 ok2\nbad3 ok3 x\n";
    t.doc.version = 3;
    t.c.schedule(t.doc, undefined, [{ start: 5, oldLength: 0, newLength: 9 }]);
    await vi.advanceTimersByTimeAsync(20);
    // Everything is checked again: the (stale) visible range first, then the rest.
    expect(t.ranges.slice(-2)).toEqual([
      [0, 29],
      [29, t.doc.text.length],
    ]);
  });

  describe("a long document", () => {
    // 3000 lines of 2 distinct words each (6000 distinct words, over the old 5000 cap): about 31k characters,
    // more than one batch (20k).
    const lines = Array.from({ length: 3000 }, (_, i) => `bad${i} ok${i}`);
    const big = `${lines.join("\n")}\n`;
    const start = (n: number) => lines.slice(0, n).join("\n").length + (n > 0 ? 1 : 0);
    const win = (a: number, b: number): [number, number] => [start(a), start(b) - 1];
    const covered = (rs: readonly (readonly [number, number] | undefined)[]) =>
      rs.reduce((n, r) => n + (r ? r[1] - r[0] : 0), 0);

    it("is checked far off screen too, in batches, with the screen first", async () => {
      const t = setup(big, [win(0, 2)]);
      t.c.schedule(t.doc);
      await vi.advanceTimersByTimeAsync(20);
      expect(words(t.published[0] ?? [])).toEqual(["bad0", "bad1"]);
      const all = words(last(t.published));
      expect(all).toHaveLength(3000);
      expect(all).toContain("bad2999");
      expect(last(t.shares)?.complete).toBe(true);
      // Batches of whole lines, none the whole document, and together exactly the document.
      expect(t.ranges.length).toBeGreaterThan(2);
      expect(t.ranges.every((r) => r !== undefined && r[1] - r[0] < big.length)).toBe(true);
      expect(covered(t.ranges)).toBe(big.length);
    });

    it("hands the host the findings once per interval, not once per batch (#238)", async () => {
      const t = setup(big, [win(0, 2)]);
      t.c.schedule(t.doc);
      await vi.advanceTimersByTimeAsync(20);
      // Several batches ran inside one interval: the first and the last were shown, none between.
      expect(t.ranges.length).toBeGreaterThan(2);
      expect(t.published).toHaveLength(2);
      expect(words(t.published[0] ?? [])).toEqual(["bad0", "bad1"]);
      expect(words(last(t.published))).toHaveLength(3000);
    });

    it("the active editor's document is checked before a background tab (#238)", async () => {
      const order: string[] = [];
      const t = setup(big, [win(0, 2)], { isActive: (d) => d.key === "file:///a.txt", order });
      const hidden: Doc = {
        key: "file:///b.txt",
        version: 1,
        text: big,
        visible: [[0, big.length]],
      };
      // The background tab is asked first and still waits for the active one.
      t.c.schedule(hidden);
      t.c.schedule(t.doc);
      await vi.advanceTimersByTimeAsync(2000);
      const lastA = order.lastIndexOf("file:///a.txt");
      const firstB = order.indexOf("file:///b.txt");
      expect(firstB).toBeGreaterThan(lastA);
      expect(order.filter((k) => k === "file:///b.txt").length).toBeGreaterThan(2);
    });

    it("an open document no editor shows is checked in full", async () => {
      const t = setup(big, [[0, big.length]]);
      t.c.schedule(t.doc);
      await vi.advanceTimersByTimeAsync(20);
      expect(words(last(t.published))).toHaveLength(3000);
      expect(covered(t.ranges)).toBe(big.length);
    });

    it("reports progress while batches run, and none when done", async () => {
      const gate: { p?: Promise<void> } = {};
      const t = setup(big, [win(0, 2)], { gate, holdAfter: 1 });
      let release: () => void = () => {};
      gate.p = new Promise<void>((r) => {
        release = r;
      });
      t.c.schedule(t.doc);
      await vi.advanceTimersByTimeAsync(20);
      const p = t.c.progressOf(t.doc.key);
      expect(p?.done).toBe(4);
      expect(p?.total).toBeGreaterThan(p?.done ?? 0);
      release();
      await vi.advanceTimersByTimeAsync(50);
      expect(t.c.progressOf(t.doc.key)).toBeUndefined();
      expect(t.c.outcomeOf(t.doc.key)).toBe("on");
    });

    it("an edit in the middle of a run continues from what is covered, not from zero", async () => {
      const gate: { p?: Promise<void> } = {};
      const t = setup(big, [win(0, 2)], { gate, holdAfter: 1 });
      let release: () => void = () => {};
      gate.p = new Promise<void>((r) => {
        release = r;
      });
      t.c.schedule(t.doc);
      await vi.advanceTimersByTimeAsync(20);
      expect(t.ranges).toHaveLength(2);
      // The person edits line 2 (inside what is covered) while the second batch waits.
      t.doc.text = big.replace("ok1\n", "bad9x\n");
      t.doc.version = 2;
      const before = t.ranges.length;
      t.c.schedule(t.doc, undefined, [{ start: start(1) + 5, oldLength: 3, newLength: 5 }]);
      gate.p = undefined;
      release();
      await vi.advanceTimersByTimeAsync(80);
      const after = t.ranges.slice(before);
      // The edited line first; nothing else of the first batch is read again.
      expect(after[0]).toEqual([start(1), start(2) + 2]);
      expect(after.slice(1).every((r) => (r?.[0] ?? 0) >= start(2) + 2)).toBe(true);
      expect(covered(after)).toBeLessThanOrEqual(big.length - start(1) + 2);
      const f = last(t.published);
      expect(f).toHaveLength(3001);
      expect(words(f)).toContain("bad9x");
      expect(last(t.shares)?.complete).toBe(true);
    });

    it("a long repetitive document is checked in batches and an edit does not read it all again", async () => {
      const rep = `${Array.from({ length: 3000 }, (_, i) => (i % 2 ? "bad1 ok1" : "bad2 ok2")).join("\n")}\n`;
      const t = setup(rep, [[0, 8]]);
      t.c.schedule(t.doc);
      await vi.advanceTimersByTimeAsync(20);
      expect(t.ranges.length).toBeGreaterThan(1);
      expect(words(last(t.published)).length).toBe(3000);
      const n = t.ranges.length;
      t.doc.text = `Z${rep}`;
      t.doc.version = 2;
      t.c.schedule(t.doc, undefined, [{ start: 0, oldLength: 0, newLength: 1 }]);
      await vi.advanceTimersByTimeAsync(20);
      expect(t.ranges.length - n).toBe(1);
    });
  });

  describe("deleted markup", () => {
    const has = (d: Doc) => /[[\]{}]|^---/m.test(d.text);
    const deleted = async (before: string, from: number, count: number) => {
      const t = setup(before, [[0, before.length]], { hasMarkup: has });
      t.c.schedule(t.doc);
      await vi.advanceTimersByTimeAsync(20);
      t.doc.text = before.slice(0, from) + before.slice(from + count);
      t.doc.version = 2;
      t.c.schedule(t.doc, undefined, [{ start: from, oldLength: count, newLength: 0 }]);
      await vi.advanceTimersByTimeAsync(20);
      return { ranges: last(t.ranges), length: t.doc.text.length };
    };

    it("rereads the whole document after `]{lang=..}` is deleted", async () => {
      const text = "bad1 [ok1]{lang=ar}\nbad2 ok2\nbad3 ok3\n";
      const r = await deleted(text, text.indexOf("]{lang=ar}"), 8);
      expect(r.ranges).toEqual([0, r.length]);
    });

    it("rereads the whole document after `[` is deleted", async () => {
      const text = "bad1 [ok1]{lang=ar}\nbad2 ok2\nbad3 ok3\n";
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
    const t = setup("bad ok", [[0, 6]]);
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

  it("an aborted rebuild leaves it to the next run: coverage ends whole", async () => {
    const gate: { p?: Promise<void> } = {};
    const t = setup(TEXT, [L1], {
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
    await vi.advanceTimersByTimeAsync(60);
    expect(last(t.shares)?.complete).toBe(true);
    expect(words(last(t.published))).toEqual(["bad1", "bad2", "bad3"]);
  });
});
