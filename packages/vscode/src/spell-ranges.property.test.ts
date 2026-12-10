import type { CheckVerdict, PanGlossEngine, RoutedWord } from "@vern/engine";
import { SpellEngine } from "@vern/engine";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SEVERITY, type SpellFinding } from "./spell-checker.ts";
import { SpellController, type SpellDoc } from "./spell-controller.ts";
import { lineDoc } from "./spell-line-doc.fixture.ts";
import { alignToLines } from "./spell-lines.ts";
import type { TextEdit } from "./spell-ranges.ts";

interface Doc extends SpellDoc {
  version: number;
  text: string;
  visible: [number, number][];
}

/** A small seeded generator, so a failure repeats. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const WORDS = ["bad1", "ok1", "bad22", "ok", "badx", "fine", "bad", "good9"];

function harness(text: string, wholeFirst: boolean) {
  const doc: Doc = { key: "file:///p.txt", version: 1, text, visible: [[0, text.length]] };
  const published: SpellFinding[][] = [];
  const engine = {
    state: { kind: "idle" },
    check: async (words: string[]) => ({
      ok: true,
      value: words.map(
        (w) => ({ status: w.startsWith("bad") ? "misspelled" : "accepted" }) as CheckVerdict,
      ),
    }),
  } as unknown as PanGlossEngine;
  const spell = new SpellEngine(engine);
  const c = new SpellController<Doc>({
    settings: () => ({ enabled: true, severity: DEFAULT_SEVERITY, debounceMs: 5, maxWords: 1000 }),
    eligible: () => true,
    words: async (d, _s, range) => {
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
    align: (d, r) => alignToLines(lineDoc(d.text), r),
    ...(wholeFirst ? { checkWholeFirst: true } : {}),
    spellOf: async () => spell,
    ignored: async () => new Set(),
    publish: (_d, f) => published.push([...f]),
    clear: () => published.push([]),
    log: () => {},
  });
  return { c, doc, published };
}

const key = (f: readonly SpellFinding[]) => f.map((x) => `${x.start}-${x.end}:${x.word}`);

/** A batch of changes in the old text's coordinates, as VS Code reports one (undo and multi-cursor included). */
function randomBatch(
  rand: () => number,
  text: string,
  eol: string,
): { edits: (TextEdit & { text: string })[]; next: string } {
  const n = rand() < 0.25 ? 2 + Math.floor(rand() * 2) : 1;
  const cuts = Array.from({ length: n * 2 }, () => Math.floor(rand() * (text.length + 1))).sort(
    (a, b) => a - b,
  );
  const edits: (TextEdit & { text: string })[] = [];
  for (let i = 0; i < n; i++) {
    const start = cuts[i * 2] as number;
    const end = cuts[i * 2 + 1] as number;
    const kind = rand();
    const oldLength = kind < 0.4 ? 0 : end - start;
    const lines = Math.floor(rand() * 3);
    let ins = "";
    if (kind > 0.25 || oldLength === 0)
      for (let k = 0; k <= lines; k++)
        ins += `${WORDS[Math.floor(rand() * WORDS.length)]}${rand() < 0.5 ? " " : ""}${k < lines ? eol : ""}`;
    if (kind > 0.9) ins = eol;
    if (i > 0 && start < (edits[i - 1] as TextEdit).start + (edits[i - 1] as TextEdit).oldLength)
      continue;
    edits.push({ start, oldLength, newLength: ins.length, text: ins });
  }
  let next = text;
  for (const e of [...edits].reverse())
    next = next.slice(0, e.start) + e.text + next.slice(e.start + e.oldLength);
  return { edits, next };
}

/** The batch that undoes `edits`, in the coordinates of the text after them. */
function inverse(edits: (TextEdit & { text: string })[], before: string) {
  let shift = 0;
  return edits.map((e) => {
    const out = {
      start: e.start + shift,
      oldLength: e.newLength,
      newLength: e.oldLength,
      text: before.slice(e.start, e.start + e.oldLength),
    };
    shift += e.newLength - e.oldLength;
    return out;
  });
}

describe("range-limited checking ends with what a whole check finds (#103)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  for (const [wholeFirst, eol, seed] of [
    [true, "\n", 1],
    [false, "\n", 2],
    [true, "\r\n", 3],
    [false, "\r\n", 4],
    [false, "\n", 5],
  ] as const)
    it(`random edits, undo, multi-cursor and scrolling (wholeFirst ${wholeFirst}, ${JSON.stringify(eol)}, seed ${seed})`, async () => {
      const rand = rng(seed);
      let text = Array.from(
        { length: 30 },
        () =>
          `${WORDS[Math.floor(rand() * WORDS.length)]} ${WORDS[Math.floor(rand() * WORDS.length)]}`,
      ).join(eol);
      const h = harness(text, wholeFirst);
      h.doc.visible = [[0, 40]];
      h.c.schedule(h.doc);
      await vi.advanceTimersByTimeAsync(20);
      let last: (TextEdit & { text: string })[] | undefined;
      let before = text;
      for (let step = 0; step < 60; step++) {
        const undo = last && rand() < 0.15;
        const batch = undo
          ? (() => {
              const edits = inverse(last as (TextEdit & { text: string })[], before);
              return { edits, next: before };
            })()
          : randomBatch(rand, text, eol);
        if (!undo) {
          last = batch.edits;
          before = text;
        } else last = undefined;
        text = batch.next;
        h.doc.text = text;
        h.doc.version++;
        const at = Math.floor(rand() * (text.length + 1));
        h.doc.visible = [[Math.max(0, at - 30), Math.min(text.length, at + 30)]];
        h.c.schedule(h.doc, undefined, batch.edits);
        await vi.advanceTimersByTimeAsync(20);
      }
      // Scroll through the whole document.
      for (let at = 0; at <= text.length; at += 25) {
        h.doc.visible = [[at, Math.min(text.length, at + 40)]];
        h.c.schedule(h.doc);
        await vi.advanceTimersByTimeAsync(20);
      }
      const whole = harness(text, true);
      whole.c.schedule(whole.doc);
      await vi.advanceTimersByTimeAsync(20);
      expect(key(h.c.findings(h.doc.key))).toEqual(key(whole.c.findings(whole.doc.key)));
    });
});
