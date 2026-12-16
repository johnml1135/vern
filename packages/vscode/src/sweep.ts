// sweep (#468, #455, epic #453): per-block engine work over a whole open document, as one registration. The consumer says what
// the blocks are, how to check a slice of them and how to show the findings; this file does the rest: which blocks are
// new, the order (the caret's block, the visible ones, the edited ones off screen, the rest), slices that each take one place
// in the module's queue and give it back, the pause between slices, coverage, the hold-back at every caret, and placing
// findings at the blocks' current offsets.
//
// Not here, on purpose (ADR 0002, #453 decision 5 and 6): no finding is ever moved through an edit (the block list is
// computed again, and an unchanged block's findings are relative to its start), and no list of accepted or unknown words is
// kept: a block's side data is counts and flags. The per-block findings are a render memo, not a verdict cache.
//
// No step over all the blocks does more than `WORK_STEP` units of work before the event loop gets a turn (#442): building
// the block list, hashing the keys, choosing the next slice, placing the findings and counting the coverage all go through
// `eachStep`/`Pace`.
import {
  caretOf,
  caretsOf,
  type Doc,
  type DocumentView,
  type Lane,
  type OpenDocuments,
  type Span,
  visibleSpans,
} from "./open-documents.ts";
import {
  addEdit,
  mapBlocks,
  mergeRanges,
  type Region,
  sequential,
  type TextEdit,
} from "./sweep-blocks.ts";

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

/** Accepted words of one deciding language: counts only, never the words (ADR 0002). */
export interface LanguageCount {
  language: string;
  /** Word characters of the accepted words. */
  chars: number;
  words: number;
}

/** What a block adds up to besides its findings: counts and flags, never a list of words. */
export interface BlockSummary {
  accepted?: readonly LanguageCount[];
  /** Word occurrences the check judged not known. */
  unknown?: number;
  /** Names the consumer chose for what it shows (`no-check`, `engine-unavailable`): present or not. */
  flags?: readonly string[];
}

/** The answer for one block. */
export interface BlockAnswer<F extends Located> {
  readonly findings: readonly F[];
  readonly summary?: BlockSummary;
}

/** `BlockSummary` summed over the blocks that were checked. */
export interface Summary {
  readonly accepted: readonly LanguageCount[];
  readonly unknown: number;
  readonly flags: readonly string[];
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
  /** The findings at a caret that are not drawn yet. They are in `findings` too: a quick fix and "next problem" still see them. */
  readonly held: readonly F[];
  readonly coverage: Coverage;
  readonly summary: Summary;
}

/** A document was fully checked, or the check failed (the reason is also logged). Not sent for an aborted run. */
export type Settled<V extends DocumentView, F extends Located> =
  | { state: "done"; doc: Doc<V>; version: number; found: Found<F> }
  | { state: "failed"; doc: Doc<V>; version: number; reason: string };

/** How the text becomes blocks. */
export interface BlockSource<V extends DocumentView> {
  /** The whole document as blocks in text order, in pieces: no piece is waited for longer than its own work. Throw to fail. */
  all(input: { doc: Doc<V>; text: string }, signal: AbortSignal): AsyncIterable<readonly Block[]>;
  /**
   * For text where a block never spans lines and an edit changes only the blocks of the lines it touches: after an edit
   * only the edited lines are read again, and every other block is kept and moved. Absent: `all` after every edit.
   */
  lines?: {
    /** `range` widened to whole lines (an empty range: the line it is in). */
    align(doc: Doc<V>, range: Span): Span;
    /** The blocks that start in `range` (whole lines of `text`), with offsets in `text`. Undefined: aborted or failed. */
    read(
      input: { doc: Doc<V>; text: string; range: Span },
      signal: AbortSignal,
    ): Promise<readonly Block[] | undefined>;
    /** `edit` (in the document as it is now) changes markup whose effect reaches other lines: the whole text is read again. */
    reaches(doc: Doc<V>, edit: TextEdit): boolean;
  };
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
  blocks: BlockSource<V>;
  /**
   * The engine work for one slice: the answer by block key (a missing key is a block with no findings). Undefined: aborted
   * or failed. `signal` ends when the document is edited or closed, and when the sweep starts over (`rerun`, `invalidate`).
   */
  check(
    slice: readonly Block[],
    ctx: { doc: Doc<V>; signal: AbortSignal; lane: Lane },
  ): Promise<ReadonlyMap<string, BlockAnswer<F>> | undefined>;
  /** `f` moved by `by` characters (offsets inside the finding that are not `start` and `end`, such as letter marks, move too). Default: `start` and `end`. */
  move?(finding: F, by: number): F;
  /** The span of a finding (relative to its block) that is held back while a caret is on it. Omit for no hold-back. */
  hold?(finding: F): Span;
  /** Through the gate (`doc.publish`): a version that was left is never shown. */
  show(found: Found<F>, doc: Doc<V>): void;
  /** What was shown is gone: the document is not eligible any more, or the grammar changed. Through the gate too. */
  clear(doc: Doc<V>): void;
  /** A line for the output channel: a throw from a listener, a failed check. */
  log(line: string): void;
}

export interface Sweep<V extends DocumentView, F extends Located> {
  /** What was last shown for the document. */
  found(doc: Doc<V>): Found<F> | undefined;
  /**
   * The engine, grammar, settings or the document's eligibility changed: a document that is no longer eligible is cleared,
   * the others check every block again. `doc`, or all documents.
   */
  rerun(doc?: Doc<V>): void;
  /** A document was fully checked, or failed. */
  onSettled(fn: (e: Settled<V, F>) => void): { dispose(): void };
}

/** How long a word at a caret stays undrawn if the caret does not leave it. */
export const HOLD_MS = 1000;
/** Units of work (a block, a key, a finding) a synchronous step may do before the event loop gets a turn: about 15 ms at worst. */
export const WORK_STEP = 8192;
/** Carets of the active editor that hold a word back (select-all-occurrences can make thousands). */
const MAX_CARETS = 256;
/** Edited places kept before the whole text is read again. */
const MAX_REGIONS = 16;
const SHOW_EVERY_MS = 750;

interface Entry<F extends Located> {
  findings: readonly F[];
  summary: BlockSummary | undefined;
}

interface Placed<F extends Located> {
  version: number;
  stamp: number;
  findings: F[];
  coverage: Coverage;
  summary: Summary;
}

interface State<F extends Located> {
  /** Findings by block key: what is on screen, remembered so an unchanged block is not checked again. */
  memo: Map<string, Entry<F>>;
  /** Bumped when the memo or the blocks change. */
  stamp: number;
  /** The blocks as last built, in text order. */
  blocks: readonly Block[];
  /** Edits since `blocks` were built, composed; undefined when the blocks cannot be carried through them. */
  regions: Region[] | undefined;
  found: Found<F> | undefined;
  placed: Placed<F> | undefined;
  /** Bumped when the memo is cleared: a sweep that began before it must not write into it. */
  generation: number;
  /** Every block was checked once, so a block with no findings entry is new or edited. */
  covered: boolean;
  /** The findings a caret holds back, by id, and since when. */
  holds: Map<string, number>;
  heldId: string;
  /** The run in flight (it holds no place in the queue between its slices). */
  running: { version: number; generation: number; controller: AbortController } | undefined;
}

const yieldNow = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** Counts work and says when the event loop is due a turn. */
class Pace {
  #n = 0;
  due(cost = 1): boolean {
    this.#n += cost;
    return this.#n >= WORK_STEP;
  }
  /** The turn; false when `current` says the work is stale. */
  async turn(current: () => boolean): Promise<boolean> {
    this.#n = 0;
    await yieldNow();
    return current();
  }
}

/** `fn` over `items`, at most `WORK_STEP` units per synchronous step. False: stale, stopped. */
async function eachStep<T>(
  items: readonly T[],
  fn: (item: T, index: number) => number | undefined,
  current: () => boolean,
): Promise<boolean> {
  const pace = new Pace();
  for (let i = 0; i < items.length; i++) {
    if (pace.due(fn(items[i] as T, i) || 1) && !(await pace.turn(current))) return false;
  }
  return true;
}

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

/** The first block that ends after `offset`. */
function firstEndingAfter(blocks: readonly Block[], offset: number): number {
  let lo = 0;
  let hi = blocks.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((blocks[mid] as Block).end > offset) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export function sweep<V extends DocumentView, F extends Located>(
  docs: OpenDocuments<V>,
  spec: SweepSpec<V, F>,
): Sweep<V, F> {
  const settled = new Set<(e: Settled<V, F>) => void>();
  const reader = docs.reader<Found<F>, State<F>>({
    name: spec.name,
    ...(spec.eligible ? { eligible: spec.eligible } : {}),
    ...(spec.quietMs ? { quietMs: spec.quietMs } : {}),
    newState: () => ({
      memo: new Map(),
      stamp: 0,
      blocks: [],
      regions: undefined,
      found: undefined,
      placed: undefined,
      generation: 0,
      covered: false,
      holds: new Map(),
      heldId: "",
      running: undefined,
    }),
  });
  reader.onQuiet((doc) => start(doc));
  const moved = (f: F, by: number): F =>
    spec.move ? spec.move(f, by) : { ...f, start: f.start + by, end: f.end + by };

  const emit = (e: Settled<V, F>) => {
    for (const fn of settled) {
      try {
        fn(e);
      } catch (err) {
        spec.log(`Vern: a ${spec.name} listener failed: ${errorText(err)}`);
      }
    }
  };

  const forgetAll = (doc: Doc<V>) => {
    const st = reader.state(doc);
    st.memo.clear();
    st.stamp++;
    st.generation++;
    st.blocks = [];
    st.regions = undefined;
    st.found = undefined;
    st.placed = undefined;
    st.covered = false;
    st.holds.clear();
    st.heldId = "";
    st.running?.controller.abort();
    st.running = undefined;
  };
  /** What was shown goes, through the gate. */
  const clearShown = (doc: Doc<V>) => {
    const st = reader.state(doc);
    const had = st.found !== undefined;
    forgetAll(doc);
    doc.run(`${spec.name}:hold`, () => {});
    if (had) doc.publish(doc.version, () => spec.clear(doc));
  };
  /**
   * One run per document and version. The run is not a read of the module's queue: it waits for a place only for each
   * slice, so it can never hold the places the slices of the same sweep wait for.
   */
  function start(doc: Doc<V>): void {
    if (spec.eligible?.(doc) === false) return;
    const st = reader.state(doc);
    if (st.running?.version === doc.version && st.running.generation === st.generation) return;
    st.running?.controller.abort();
    const mine = {
      version: doc.version,
      generation: st.generation,
      controller: new AbortController(),
    };
    st.running = mine;
    const signal = AbortSignal.any([doc.signal, mine.controller.signal]);
    run(doc, doc.text(), signal)
      .catch((e) => spec.log(`Vern: ${spec.name} on ${doc.key} failed: ${errorText(e)}`))
      .finally(() => {
        if (st.running === mine) st.running = undefined;
      });
  }
  const kick = (doc: Doc<V>) => start(doc);
  const ineligible = (doc: Doc<V>) => spec.eligible?.(doc) === false;

  docs.onInvalidate(() => {
    for (const doc of docs.all()) {
      // An answer of the old grammar must not stay on screen.
      clearShown(doc);
      if (!ineligible(doc)) kick(doc);
    }
  });
  docs.onChange((doc, changes) => {
    const st = reader.state(doc);
    if (st.found && ineligible(doc)) return clearShown(doc);
    if (!st.regions) return;
    const lines = spec.blocks.lines;
    // An edit that is not described, or that reaches other lines, cannot be carried through: the whole text is read again.
    if (!lines || changes.length === 0) {
      st.regions = undefined;
      return;
    }
    const edits = sequential(
      changes.map((c) => ({ start: c.offset, oldLength: c.length, newLength: c.text.length })),
    );
    for (const e of edits) {
      if (lines.reaches(doc, e)) {
        st.regions = undefined;
        return;
      }
      st.regions = addEdit(st.regions, e);
    }
  });
  docs.onLook((doc) => {
    if (ineligible(doc)) {
      if (reader.state(doc).found) clearShown(doc);
      return;
    }
    reshow(doc);
  });

  /** The findings that a caret holds back, with the id of what is held (empty: nothing). */
  function heldOf(
    doc: Doc<V>,
    st: State<F>,
    now: number,
  ): { held: F[]; id: string; expires: number } {
    const held: F[] = [];
    const ids: string[] = [];
    const seen = new Set<string>();
    let expires = Number.POSITIVE_INFINITY;
    if (spec.hold) {
      for (const caret of caretsOf(doc.look).slice(0, MAX_CARETS)) {
        const b = st.blocks[blockAt(st.blocks, caret)];
        const own = b && st.memo.get(b.key);
        if (!b || !own) continue;
        for (const f of own.findings) {
          const [s, e] = spec.hold(f);
          if (caret < b.start + s || caret > b.start + e) continue;
          const id = `${b.key}:${s}:${e}`;
          if (seen.has(id)) break;
          seen.add(id);
          if (!st.holds.has(id)) st.holds.set(id, now);
          const since = st.holds.get(id) as number;
          if (now - since < HOLD_MS) {
            held.push(moved(f, b.start));
            ids.push(id);
            expires = Math.min(expires, since + HOLD_MS);
          }
          break;
        }
      }
    }
    // A caret left the word: the next time it comes back, the time starts again.
    for (const id of [...st.holds.keys()]) if (!seen.has(id)) st.holds.delete(id);
    return { held, id: ids.sort().join("|"), expires };
  }

  /** The findings of the version, placed at the blocks' offsets, and the coverage and counts: in steps. Undefined: stale. */
  async function placeAll(
    st: State<F>,
    version: number,
    current: () => boolean,
  ): Promise<Placed<F> | undefined> {
    if (st.placed && st.placed.version === version && st.placed.stamp === st.stamp)
      return st.placed;
    const stamp = st.stamp;
    const findings: F[] = [];
    let done = 0;
    let total = 0;
    let unknown = 0;
    const flags = new Set<string>();
    const accepted = new Map<string, { chars: number; words: number }>();
    const ok = await eachStep(
      st.blocks,
      (b) => {
        const length = b.end - b.start;
        total += length;
        const own = st.memo.get(b.key);
        if (!own) return 1;
        done += length;
        for (const f of own.findings) findings.push(moved(f, b.start));
        const sum = own.summary;
        if (sum) {
          unknown += sum.unknown ?? 0;
          for (const flag of sum.flags ?? []) flags.add(flag);
          for (const a of sum.accepted ?? []) {
            const e = accepted.get(a.language) ?? { chars: 0, words: 0 };
            e.chars += a.chars;
            e.words += a.words;
            accepted.set(a.language, e);
          }
        }
        return 1 + own.findings.length + (sum?.accepted?.length ?? 0);
      },
      current,
    );
    if (!ok) return undefined;
    const placed: Placed<F> = {
      version,
      stamp,
      findings,
      coverage: { done, total, complete: done >= total },
      summary: {
        accepted: [...accepted].map(([language, e]) => ({ language, ...e })),
        unknown,
        flags: [...flags],
      },
    };
    if (stamp === st.stamp) st.placed = placed;
    return placed;
  }

  /** Through the gate, and a timer that brings a held word back after its time even if nothing else happens. */
  function publishFound(doc: Doc<V>, st: State<F>, placed: Placed<F>): Found<F> {
    const { held, id, expires } = heldOf(doc, st, Date.now());
    const found: Found<F> = {
      version: placed.version,
      findings: placed.findings,
      held,
      coverage: placed.coverage,
      summary: placed.summary,
    };
    if (
      doc.publish(found.version, () => {
        st.found = found;
        st.heldId = id;
        spec.show(found, doc);
      })
    ) {
      if (held.length > 0)
        doc.run(`${spec.name}:hold`, () => reshow(doc), {
          delayMs: Math.max(0, expires - Date.now()),
        });
      else doc.run(`${spec.name}:hold`, () => {});
    }
    return found;
  }

  /** A caret moved or a hold's time ran out: show again if what is held changed. */
  function reshow(doc: Doc<V>): void {
    if (!spec.hold || ineligible(doc)) return;
    const st = reader.state(doc);
    const shown = st.found;
    if (!shown || shown.version !== doc.version) return;
    const { held, id, expires } = heldOf(doc, st, Date.now());
    if (id === st.heldId) return;
    const found: Found<F> = { ...shown, held };
    if (
      doc.publish(found.version, () => {
        st.found = found;
        st.heldId = id;
        spec.show(found, doc);
      })
    ) {
      if (held.length > 0)
        doc.run(`${spec.name}:hold`, () => reshow(doc), {
          delayMs: Math.max(0, expires - Date.now()),
        });
      else doc.run(`${spec.name}:hold`, () => {});
    }
  }

  /** The blocks of `text`: the edited lines only when the source can, else all of it. Undefined: stale or failed. */
  async function buildBlocks(
    doc: Doc<V>,
    text: string,
    st: State<F>,
    signal: AbortSignal,
    current: () => boolean,
  ): Promise<Block[] | undefined> {
    const lines = spec.blocks.lines;
    const regions = st.regions;
    const pace = new Pace();
    if (lines && regions && regions.length <= MAX_REGIONS) {
      if (regions.length === 0) return [...st.blocks];
      const kept = await mapBlocks(st.blocks, regions, current);
      if (!kept) return undefined;
      const ranges = mergeRanges(
        regions.map((r) =>
          lines.align(doc, [Math.min(r.ns, text.length), Math.min(r.ne, text.length)]),
        ),
      );
      const out: Block[] = [];
      let i = 0;
      const copyUntil = async (limit: number, keep: boolean): Promise<boolean> => {
        while (i < kept.length && (kept[i] as Block).start < limit) {
          if (keep) out.push(kept[i] as Block);
          i++;
          if (pace.due() && !(await pace.turn(current))) return false;
        }
        return true;
      };
      for (const range of ranges) {
        if (!(await copyUntil(range[0], true))) return undefined;
        // What the edited lines held is replaced by what they hold now.
        if (!(await copyUntil(range[1], false))) return undefined;
        const read = await lines.read({ doc, text, range }, signal);
        if (!read || !current()) return undefined;
        for (const b of read) {
          if (b.start >= range[0] && b.start < range[1]) out.push(b);
          if (pace.due() && !(await pace.turn(current))) return undefined;
        }
      }
      if (!(await copyUntil(Number.POSITIVE_INFINITY, true))) return undefined;
      return out;
    }
    const out: Block[] = [];
    for await (const piece of spec.blocks.all({ doc, text }, signal)) {
      if (!current()) return undefined;
      for (const b of piece) {
        out.push(b);
        if (pace.due() && !(await pace.turn(current))) return undefined;
      }
    }
    return signal.aborted ? undefined : out;
  }

  async function run(
    doc: Doc<V>,
    text: string,
    signal: AbortSignal,
  ): Promise<Found<F> | undefined> {
    const st = reader.state(doc);
    const version = doc.version;
    const generation = st.generation;
    // The one gate for everything this run does after it waited: the document, its version and the memo's generation.
    const current = () => doc.isCurrent(version) && st.generation === generation;
    const fail = (reason: string): undefined => {
      if (!current()) return undefined;
      spec.log(`Vern: ${spec.name} on ${doc.key} failed: ${reason}`);
      emit({ state: "failed", doc, version, reason });
      return undefined;
    };

    let blocks: Block[] | undefined;
    try {
      blocks = await buildBlocks(doc, text, st, signal, current);
    } catch (e) {
      return fail(errorText(e));
    }
    if (!current()) return undefined;
    if (!blocks) return signal.aborted ? undefined : fail("the text gave no blocks");
    st.blocks = blocks;
    st.regions = spec.blocks.lines ? [] : undefined;
    st.stamp++;

    // What no block holds any more is forgotten: the memo is the findings of this text, nothing older. The blocks that have
    // no entry are the edited ones once a whole sweep was done.
    const live = new Set<string>();
    const edited: number[] = [];
    if (
      !(await eachStep(
        blocks,
        (b, i) => {
          live.add(b.key);
          if (st.covered && !st.memo.has(b.key)) edited.push(i);
          return undefined;
        },
        current,
      ))
    )
      return undefined;
    const prune = new Pace();
    for (const key of st.memo.keys()) {
      if (!live.has(key)) {
        st.memo.delete(key);
        st.stamp++;
      }
      if (prune.due() && !(await prune.turn(current))) return undefined;
    }

    const cursor = { ptr: 0, ep: 0 };
    let lastShown = Number.NEGATIVE_INFINITY;
    // Checked since the last show (or never shown): the end shows once more.
    let unseen = true;
    let lastYield = Date.now();
    const every = spec.slice.showEveryMs ?? SHOW_EVERY_MS;
    for (;;) {
      const next = await nextSlice(doc, st, blocks, edited, cursor, text.length, current);
      if (next === "stale") return undefined;
      if (!next) break;
      const first = next.blocks[0] as Block;
      const last = next.blocks[next.blocks.length - 1] as Block;
      const out = await reader.slice(
        doc,
        { lane: next.lane, range: [first.start, last.end] },
        async (
          sliceSignal,
        ): Promise<
          { answer: ReadonlyMap<string, BlockAnswer<F>> | undefined } | { error: string }
        > => {
          try {
            return {
              answer: await spec.check(next.blocks, {
                doc,
                signal: AbortSignal.any([sliceSignal, signal]),
                lane: next.lane,
              }),
            };
          } catch (e) {
            return { error: errorText(e) };
          }
        },
      );
      // An answer for an older version or an older sweep is dropped before it can touch the memo.
      if (!current() || !out) return undefined;
      if ("error" in out) return fail(out.error);
      if (!out.answer) return signal.aborted ? undefined : fail("the check gave no answer");
      // A key the slice did not ask for is ignored; a block with no entry has no findings.
      for (const b of next.blocks) {
        const a = out.answer.get(b.key);
        st.memo.set(b.key, { findings: a?.findings ?? [], summary: a?.summary });
      }
      st.stamp++;
      unseen = true;
      const now = Date.now();
      if (now - lastShown >= every) {
        lastShown = now;
        unseen = false;
        const placed = await placeAll(st, version, current);
        if (!placed) return undefined;
        publishFound(doc, st, placed);
      }
      if (Date.now() - lastYield >= spec.slice.budgetMs) {
        await yieldNow();
        lastYield = Date.now();
        if (!current()) return undefined;
      }
    }
    if (unseen) {
      const placed = await placeAll(st, version, current);
      if (!placed) return undefined;
      publishFound(doc, st, placed);
    }
    st.covered = true;
    const found = st.found;
    if (found && found.version === version) emit({ state: "done", doc, version, found });
    return found;
  }

  /**
   * The next blocks to check, chosen from the look now: the caret's, the visible ones, the edited ones off screen, the rest.
   * Every scan is in steps and never starts at a block that is known to have an entry.
   */
  async function nextSlice(
    doc: Doc<V>,
    st: State<F>,
    blocks: readonly Block[],
    edited: readonly number[],
    cursor: { ptr: number; ep: number },
    length: number,
    current: () => boolean,
  ): Promise<{ blocks: Block[]; lane: Lane } | undefined | "stale"> {
    const look = doc.look;
    const touchesActive = look.shown && look.editors.some((e) => e.active);
    const pace = new Pace();
    const missing = (b: Block) => !st.memo.has(b.key);

    /** Blocks from `indexes` that lack an entry, up to the cap. */
    async function take(
      indexes: Iterable<number>,
      cap: number,
    ): Promise<{ blocks: Block[]; chars: number } | "stale"> {
      const out: Block[] = [];
      const keys = new Set<string>();
      let chars = 0;
      for (const i of indexes) {
        if (pace.due() && !(await pace.turn(current))) return "stale";
        const b = blocks[i] as Block;
        if (!missing(b) || keys.has(b.key)) continue;
        const n = b.end - b.start;
        if (out.length > 0 && (chars + n > cap || out.length >= WORK_STEP)) break;
        out.push(b);
        keys.add(b.key);
        chars += n;
      }
      return { blocks: out, chars };
    }
    const result = (
      got: { blocks: Block[]; chars: number } | "stale",
      rank: 0 | 1 | 2 | 3,
    ): { blocks: Block[]; lane: Lane } | undefined | "stale" => {
      if (got === "stale") return "stale";
      if (got.blocks.length === 0) return undefined;
      const near = touchesActive && rank <= 1;
      return {
        blocks: got.blocks,
        lane: near && got.chars <= spec.slice.interactiveChars ? "interactive" : "background",
      };
    };
    const capNear = touchesActive ? spec.slice.interactiveChars : spec.slice.chars;

    // 0: the caret's block alone, so the word being typed is checked in the shortest possible request.
    const caret = caretOf(look);
    if (look.shown && caret !== undefined) {
      const i = blockAt(blocks, caret);
      if (i >= 0 && missing(blocks[i] as Block)) return result(await take([i], capNear), 0);
    }

    // 1: what is visible, with its margin, in text order; a block done before the first not done is skipped for good.
    while (cursor.ptr < blocks.length && !missing(blocks[cursor.ptr] as Block)) {
      cursor.ptr++;
      if (pace.due() && !(await pace.turn(current))) return "stale";
    }
    if (cursor.ptr >= blocks.length && cursor.ep >= edited.length) return undefined;
    const margin = spec.slice.marginChars;
    const spans = [...visibleSpans(look, length)].sort((a, b) => a[0] - b[0]);
    const got = await take(
      (function* () {
        for (const [s, e] of spans) {
          const from = Math.max(firstEndingAfter(blocks, s - margin), cursor.ptr);
          for (let i = from; i < blocks.length && (blocks[i] as Block).start < e + margin; i++)
            yield i;
        }
      })(),
      capNear,
    );
    if (got === "stale" || got.blocks.length > 0) return result(got, 1);

    // 2: the edited blocks that are not on screen.
    while (cursor.ep < edited.length && !missing(blocks[edited[cursor.ep] as number] as Block)) {
      cursor.ep++;
      if (pace.due() && !(await pace.turn(current))) return "stale";
    }
    if (cursor.ep < edited.length) {
      const got = await take(
        (function* () {
          for (let k = cursor.ep; k < edited.length; k++) yield edited[k] as number;
        })(),
        spec.slice.chars,
      );
      if (got === "stale" || got.blocks.length > 0) return result(got, 2);
    }

    // 3: the rest, in text order.
    return result(
      await take(
        (function* () {
          for (let i = cursor.ptr; i < blocks.length; i++) yield i;
        })(),
        spec.slice.chars,
      ),
      3,
    );
  }

  return {
    found: (doc) => reader.state(doc).found,
    rerun: (doc) => {
      for (const d of doc ? [doc] : docs.all()) {
        if (ineligible(d)) {
          clearShown(d);
          continue;
        }
        forgetAll(d);
        kick(d);
      }
    },
    onSettled: (fn) => {
      settled.add(fn);
      return { dispose: () => void settled.delete(fn) };
    },
  };
}
