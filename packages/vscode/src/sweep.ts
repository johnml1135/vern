// sweep (#468, epic #453): per-block engine work over a whole open document, as one registration. The consumer says what
// the blocks are, how to check a slice of them and how to show the findings; this file does the rest: which blocks are
// new, the order (the caret's block, the visible ones, the rest at idle), slices, lanes, the pause between slices,
// coverage, the hold-back at the caret, and placing findings at the blocks' current offsets.
//
// Not here, on purpose (ADR 0002, #453 decision 5 and 6): no finding is ever moved through an edit (the block list is
// computed again from the new text, and an unchanged block's findings are relative to its start), and no list of
// accepted or unknown words is kept. The per-block findings are a render memo, not a verdict cache.
import {
  caretOf,
  type Doc,
  type DocumentView,
  type Lane,
  type OpenDocuments,
  type Span,
  visibleSpans,
} from "./open-documents.ts";

/** A part of the text that is checked as a unit. `key` is its identity: the same key means the same findings. */
export interface Block {
  readonly start: number;
  readonly end: number;
  /** Everything the findings depend on: the text, the language route, the project. A key that leaves one out keeps stale findings. */
  readonly key: string;
}

/** A finding, with offsets relative to the start of its block. */
export interface Located {
  start: number;
  end: number;
}

export interface Coverage {
  /** Characters of blocks that have findings (possibly none). */
  done: number;
  /** Characters of all the blocks. */
  total: number;
  complete: boolean;
}

export interface Found<F extends Located> {
  /** The document version these findings are placed in. */
  readonly version: number;
  /** Every finding, at its absolute offsets in this version's text, in text order. */
  readonly findings: readonly F[];
  /** The findings at the caret that are not drawn yet. They are in `findings` too: a quick fix and "next problem" still see them. */
  readonly held: readonly F[];
  readonly coverage: Coverage;
}

export interface SweepSpec<V extends DocumentView, F extends Located> {
  name: string;
  eligible?(doc: Doc<V>): boolean;
  /** Quiet time after an edit before the sweep runs. Default: the module's `quietMs`. */
  quietMs?(lineCount: number): number;
  slice: {
    /** Characters of blocks in one background slice. */
    chars: number;
    /** Characters in a slice for the caret or the visible lines of the active editor: small, so the person is not kept waiting. */
    interactiveChars: number;
    /** How far past the visible lines still counts as visible. */
    marginChars: number;
    /** The sweep gives the event loop a turn between slices once it has run this long. */
    budgetMs: number;
    /** `show` at most this often while slices finish (default 750); the first slice and the last always show. */
    showEveryMs?: number;
  };
  /** The document as blocks, in text order. Undefined: aborted or failed. */
  blocks(
    input: { doc: Doc<V>; text: string },
    signal: AbortSignal,
  ): Promise<readonly Block[] | undefined>;
  /** The engine work for one slice: findings by block key (a missing key is a block with none). Undefined: aborted. */
  check(
    slice: readonly Block[],
    ctx: { doc: Doc<V>; signal: AbortSignal; lane: Lane },
  ): Promise<ReadonlyMap<string, readonly F[]> | undefined>;
  /** The span of a finding (relative to its block) that is held back while the caret is on it. Omit for no hold-back. */
  hold?(finding: F): Span;
  /** Through the gate (`doc.publish`): a version that was left is never shown. */
  show(found: Found<F>, doc: Doc<V>): void;
}

export interface Sweep<V extends DocumentView, F extends Located> {
  /** What was last shown for the document. */
  found(doc: Doc<V>): Found<F> | undefined;
  /** The engine, grammar or settings changed: check every block again, `doc` or all documents. */
  rerun(doc?: Doc<V>): void;
}

/** How long the word at the caret stays undrawn if the caret does not leave it. */
export const HOLD_MS = 1000;
const SHOW_EVERY_MS = 750;

interface State<F extends Located> {
  /** Findings by block key: what is on screen, remembered so an unchanged block is not checked again. */
  memo: Map<string, readonly F[]>;
  /** The blocks of the version last swept, in text order. */
  blocks: readonly Block[];
  found: Found<F> | undefined;
  /** Bumped when the memo is cleared: a sweep that began before it must not write into it. */
  generation: number;
  /** The finding the caret holds back, and since when. */
  hold: { id: string; since: number } | undefined;
  heldId: string;
}

const yieldNow = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

export function sweep<V extends DocumentView, F extends Located>(
  docs: OpenDocuments<V>,
  spec: SweepSpec<V, F>,
): Sweep<V, F> {
  const reader = docs.reader<Found<F>, State<F>>({
    name: spec.name,
    ...(spec.eligible ? { eligible: spec.eligible } : {}),
    ...(spec.quietMs ? { quietMs: spec.quietMs } : {}),
    newState: () => ({
      memo: new Map(),
      blocks: [],
      found: undefined,
      generation: 0,
      hold: undefined,
      heldId: "",
    }),
    read: ({ doc, text }, signal) => run(doc, text, signal),
  });
  reader.onQuiet((doc) => void reader.read(doc));

  const forgetAll = (doc: Doc<V>) => {
    const st = reader.state(doc);
    st.memo.clear();
    st.generation++;
    st.found = undefined;
    st.hold = undefined;
    st.heldId = "";
  };
  const kick = (doc: Doc<V>) => {
    reader.forget(doc);
    void reader.read(doc);
  };
  docs.onInvalidate(() => {
    for (const doc of docs.all()) {
      if (spec.eligible?.(doc) === false) continue;
      forgetAll(doc);
      kick(doc);
    }
  });
  docs.onLook((doc) => reshow(doc));

  /** The block that holds `offset`, by binary search over blocks in text order. */
  function blockAt(blocks: readonly Block[], offset: number): number {
    let lo = 0;
    let hi = blocks.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const b = blocks[mid] as Block;
      if (offset < b.start) hi = mid - 1;
      else if (offset > b.end) lo = mid + 1;
      else return mid;
    }
    return -1;
  }

  /** The findings of the version, placed at the blocks' offsets, with the one the caret holds back. */
  function place(doc: Doc<V>, st: State<F>, version: number, now: number): Found<F> {
    const findings: F[] = [];
    let done = 0;
    let total = 0;
    for (const b of st.blocks) {
      total += b.end - b.start;
      const own = st.memo.get(b.key);
      if (!own) continue;
      done += b.end - b.start;
      for (const f of own) findings.push({ ...f, start: b.start + f.start, end: b.start + f.end });
    }
    const held: F[] = [];
    let holdId = "";
    const caret = caretOf(doc.look);
    if (spec.hold && caret !== undefined) {
      const b = st.blocks[blockAt(st.blocks, caret)];
      for (const f of (b && st.memo.get(b.key)) || []) {
        const [s, e] = spec.hold(f);
        if (!b || caret < b.start + s || caret > b.start + e) continue;
        holdId = `${b.key}:${s}:${e}`;
        if (st.hold?.id !== holdId) st.hold = { id: holdId, since: now };
        if (now - st.hold.since < HOLD_MS)
          held.push({ ...f, start: b.start + f.start, end: b.start + f.end });
        break;
      }
    }
    // The caret left the word: the next time it comes back, the time starts again.
    if (!holdId) st.hold = undefined;
    st.heldId = held.length > 0 ? holdId : "";
    return { version, findings, held, coverage: { done, total, complete: done >= total } };
  }

  /** Through the gate, and a timer that brings the held word back after its time even if nothing else happens. */
  function publishFound(doc: Doc<V>, st: State<F>, found: Found<F>): void {
    st.found = found;
    doc.publish(found.version, () => spec.show(found, doc));
    const hold = st.hold;
    if (found.held.length > 0 && hold)
      doc.run(`${spec.name}:hold`, () => reshow(doc), {
        delayMs: Math.max(0, hold.since + HOLD_MS - Date.now()),
      });
    else doc.run(`${spec.name}:hold`, () => {});
  }

  /** The caret moved or the hold's time ran out: show again if what is held changed. */
  function reshow(doc: Doc<V>): void {
    if (!spec.hold || spec.eligible?.(doc) === false) return;
    const st = reader.state(doc);
    if (!st.found || st.found.version !== doc.version) return;
    const before = st.heldId;
    const found = place(doc, st, doc.version, Date.now());
    if (st.heldId !== before) publishFound(doc, st, found);
  }

  async function run(
    doc: Doc<V>,
    text: string,
    signal: AbortSignal,
  ): Promise<Found<F> | undefined> {
    const st = reader.state(doc);
    const version = doc.version;
    const generation = st.generation;
    const blocks = await spec.blocks({ doc, text }, signal);
    if (!blocks || signal.aborted || !doc.isCurrent(version) || st.generation !== generation)
      return undefined;
    st.blocks = blocks;
    // What no block holds any more is forgotten: the memo is the findings of this text, nothing older.
    const live = new Set(blocks.map((b) => b.key));
    for (const key of st.memo.keys()) if (!live.has(key)) st.memo.delete(key);

    let lastShown = Number.NEGATIVE_INFINITY;
    // Checked since the last show (or never shown): the end shows once more.
    let unseen = true;
    let lastYield = Date.now();
    const every = spec.slice.showEveryMs ?? SHOW_EVERY_MS;
    for (;;) {
      const next = nextSlice(doc, st, text.length);
      if (!next) break;
      const result = await spec.check(next.blocks, { doc, signal, lane: next.lane });
      if (!result || signal.aborted || !doc.isCurrent(version) || st.generation !== generation)
        return undefined;
      // A key the slice did not ask for is ignored; a block with no entry has no findings.
      for (const b of next.blocks) st.memo.set(b.key, result.get(b.key) ?? []);
      unseen = true;
      const now = Date.now();
      if (now - lastShown >= every) {
        lastShown = now;
        unseen = false;
        publishFound(doc, st, place(doc, st, version, now));
      }
      if (Date.now() - lastYield >= spec.slice.budgetMs) {
        await yieldNow();
        lastYield = Date.now();
        if (signal.aborted || !doc.isCurrent(version)) return undefined;
      }
    }
    if (unseen) publishFound(doc, st, place(doc, st, version, Date.now()));
    return st.found;
  }

  /** The next blocks to check, chosen from the look now: the caret's, then the visible ones, then the rest. */
  function nextSlice(
    doc: Doc<V>,
    st: State<F>,
    length: number,
  ): { blocks: Block[]; lane: Lane } | undefined {
    const look = doc.look;
    const caret = caretOf(look);
    const margin = spec.slice.marginChars;
    const visible = visibleSpans(look, length);
    const rankOf = (b: Block): 0 | 1 | 2 => {
      if (!look.shown) return 2;
      if (caret !== undefined && caret >= b.start && caret <= b.end) return 0;
      return visible.some(([s, e]) => s - margin < b.end && e + margin > b.start) ? 1 : 2;
    };
    const missing = st.blocks.filter((b) => !st.memo.has(b.key));
    if (missing.length === 0) return undefined;
    const ranked = missing.map((b) => ({ b, rank: rankOf(b) }));
    const best = Math.min(...ranked.map((r) => r.rank));
    // The caret's block alone first, so the word being typed is checked in the shortest possible request.
    const group = ranked.filter((r) => r.rank === best).map((r) => r.b);
    const touchesActive = best <= 1 && look.editors.some((e) => e.active);
    const cap = touchesActive ? spec.slice.interactiveChars : spec.slice.chars;
    const out: Block[] = [];
    const keys = new Set<string>();
    let chars = 0;
    for (const b of group) {
      if (keys.has(b.key)) continue;
      const n = b.end - b.start;
      if (out.length > 0 && chars + n > cap) break;
      out.push(b);
      keys.add(b.key);
      chars += n;
    }
    return {
      blocks: out,
      lane: touchesActive && chars <= spec.slice.interactiveChars ? "interactive" : "background",
    };
  }

  return {
    found: (doc) => reader.state(doc).found,
    rerun: (doc) => {
      for (const d of doc ? [doc] : docs.all()) {
        if (spec.eligible?.(d) === false) continue;
        forgetAll(d);
        kick(d);
      }
    },
  };
}
