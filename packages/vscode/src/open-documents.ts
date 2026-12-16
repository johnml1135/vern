// OpenDocuments (#454, #468, epic #453): the one owner of an open document's reads. See docs/design/open-documents.md.
// vscode-free: the adapter (open-documents-adapter.ts) feeds it open, change, close and look; features register a typed
// reader and call `read`, and publish through the record (`doc.publish`).

/** A half-open range of character offsets in a document's text. */
export type Span = readonly [start: number, end: number];

/** What `ServeClient` already takes (#437): the person is waiting, or it is idle work. */
export type Lane = "interactive" | "background";

/** What the module needs of an editor document. `V` below is the adapter's own type (a `vscode.TextDocument`). */
export interface DocumentView {
  readonly uri: { toString(): string };
  readonly languageId: string;
  readonly version: number;
  readonly lineCount: number;
  getText(): string;
}

/** One change an editor reports: a range of the text before the change, and what replaced it. */
export interface TextChange {
  start: { line: number; character: number };
  end: { line: number; character: number };
  text: string;
}

/** One text editor showing the document. */
export interface EditorLook {
  /** The editor the person is typing in. */
  active: boolean;
  /** What the editor shows now. */
  visible: readonly Span[];
  /** Where the active cursor is (an offset). */
  caret?: number;
}

/**
 * What the editors show. A document that is shown but has no text editor (the live Guide editor) has `shown: true` and
 * no editors: it counts as wholly visible, with no caret.
 */
export interface Look {
  shown: boolean;
  editors: readonly EditorLook[];
}

/** The spans of a `length`-character document that the person can see: all of it for a shown document with no text editor. */
export function visibleSpans(look: Look, length: number): readonly Span[] {
  if (!look.shown) return [];
  if (look.editors.length === 0) return length > 0 ? [[0, length]] : [];
  return look.editors.flatMap((e) => e.visible);
}

/** The offset the active editor's caret is at, if any. */
export const caretOf = (look: Look): number | undefined =>
  (look.editors.find((e) => e.active) ?? look.editors[0])?.caret;

/** 0: the range holds the caret; 1: it is visible (a document shown in the live editor is wholly visible); 2: the rest. */
export function rankOf(look: Look, range?: Span): 0 | 1 | 2 {
  if (!look.shown) return 2;
  if (!range || look.editors.length === 0) return 1;
  const [start, end] = range;
  const caret = caretOf(look);
  if (caret !== undefined && caret >= start && caret <= end) return 0;
  return look.editors.some((e) => e.visible.some(([s, e2]) => s < end && e2 > start)) ? 1 : 2;
}

/** A VS Code cancellation token, said without importing vscode. */
export interface CancellationLike {
  readonly isCancellationRequested: boolean;
  onCancellationRequested(fn: () => void): { dispose(): void };
}

/** A read, with the document version it was made for (a read started on the maximum wait can be older than the document). */
export interface Read<R> {
  readonly value: R;
  readonly version: number;
}

/** The module's view of one open document. A reopen is a different record. */
export interface Doc<V extends DocumentView> {
  readonly key: string;
  /** The editor document of this open (a reopened file has a new one). */
  readonly view: V;
  readonly version: number;
  readonly lineCount: number;
  /** What the editors show now. */
  readonly look: Look;
  /** Aborted on the next edit and on close: pass it to engine calls. */
  readonly signal: AbortSignal;
  text(): string;
  /** A signal that aborts when this version's does, or when `extra` (a signal or a VS Code token) does: hover, quick fix. */
  scope(extra?: AbortSignal | CancellationLike): AbortSignal;
  /** Open, and still at `version`. */
  isCurrent(version: number): boolean;
  /** Runs `fn` only if the document is still open at `version`; the one gate every publish passes. Returns whether it ran. */
  publish(version: number, fn: () => void): boolean;
  /**
   * The latest run of `name` for this document: the earlier one is aborted, `delayMs` restarts on each call, and close
   * aborts it. An edit does not (use `signal` for that). A throw is logged.
   */
  run(
    name: string,
    work: (signal: AbortSignal, lane: Lane) => Promise<void> | void,
    options?: { delayMs?: number; lane?: Lane },
  ): void;
}

export interface ReaderSpec<V extends DocumentView, R, S> {
  name: string;
  /** Which documents this reader serves (language and project checks); the others are never read or run. */
  eligible?(doc: Doc<V>): boolean;
  /** Quiet time after an edit before `onQuiet` consumers run. Default: `quietMs`. */
  quietMs?(lineCount: number): number;
  /** Quiet time after an edit before a read starts (0: at once). Larger documents wait. Default 0. */
  settleMs?(lineCount: number): number;
  /** Typing that never pauses still gets a read this often (Infinity: never). A read started this way survives edits. */
  maxWaitMs?(lineCount: number): number;
  /** The reader's per-document data; it goes with the record when the document closes. */
  newState?(doc: Doc<V>): S;
  /**
   * Called once for every finished whole-document read that is still wanted (not aborted, not forgotten), before its
   * callers are answered. A read started on the maximum wait finishes for an older version while the document has moved
   * on; its callers were answered `undefined` by then, so a reader that keeps what it read in `state` takes it here.
   */
  onRead?(doc: Doc<V>, read: Read<R>): void;
  /** The read of `text`; undefined when `signal` aborted it or it failed (the reader reports its own failures). */
  read(
    input: { doc: Doc<V>; text: string; lineCount: number; range?: Span; lane: Lane },
    signal: AbortSignal,
  ): Promise<R | undefined>;
}

/** A registered reader: its own result, state, quiet period and maximum wait. */
export interface Reader<V extends DocumentView, R, S> {
  /**
   * The read of the document's current version: one per version, shared by every caller; a read for a `range` is its own.
   * Reads wait in one queue, the `lane` first, then the range that holds the caret, then the visible one, then the rest,
   * the active document before the others. Undefined when the document is gone, has moved on, or the read was aborted. The
   * result's `version` can be older than the document's when a read started on the maximum wait finished after more
   * typing: check it before publishing anything tied to positions (`publish` does).
   */
  read(doc: Doc<V>, ask?: { range?: Span; lane?: Lane }): Promise<Read<R> | undefined>;
  /**
   * One slice of a long job (a sweep): waits in the same queue as every read, takes one of the places for the length of
   * `work` and gives it back, so a document that is checked for minutes never holds a place the person's own read, or
   * the Guide's, is waiting for. `work` gets the record's signal; the answer is undefined when the document was edited
   * or closed while the slice waited, or `work` threw (logged).
   */
  slice<T>(
    doc: Doc<V>,
    ask: { lane?: Lane; range?: Span },
    work: (signal: AbortSignal) => Promise<T>,
  ): Promise<T | undefined>;
  /** The newest finished whole-document read, whatever version it was made for. */
  latest(doc: Doc<V>): Read<R> | undefined;
  /** What this reader read was made under something that changed: forget its reads (of `doc`, else of every document). Reads in flight are thrown away. */
  forget(doc?: Doc<V>): void;
  state(doc: Doc<V>): S;
  /** Runs on open and once a document has been quiet for this reader's `quietMs`. */
  onQuiet(fn: (doc: Doc<V>) => void): { dispose(): void };
}

export interface OpenDocumentsOptions {
  /** One line to the output channel. */
  log(line: string): void;
  /** Reads running at once, across documents and readers (default 4); the rest wait in the queue. */
  concurrency?: number;
}

/** The quiet period after an edit before consumers run: TypeScript's formula, 300 ms for an ordinary file up to 800 ms. */
export const quietMs = (lineCount: number): number =>
  Math.min(Math.max(Math.ceil(lineCount / 20), 300), 800);

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

interface Wanted<R> {
  key: string;
  version: number;
  range: Span | undefined;
  lane: Lane;
  seq: number;
  promise: Promise<Read<R> | undefined>;
  resolve(r: Read<R> | undefined): void;
}

interface Job<R> {
  version: number;
  controller: AbortController;
  /** Started on the maximum wait: edits do not abort it. */
  forced: boolean;
  /** The slot's epoch when it began: a read begun under an older one is no answer to a new ask. */
  epoch: number;
  promise: Promise<Read<R> | undefined>;
}

/** What one reader keeps for one record. */
interface Slot<R, S> {
  readonly state: S;
  done: Read<R> | undefined;
  /** Reads asked for and not started, by range. */
  wanted: Map<string, Wanted<R>>;
  running: Map<string, Job<R>>;
  /** When the document first changed after a read last started. */
  dirtySince: number | undefined;
  /** Bumped by `invalidate`: a read begun under an older one is thrown away. */
  epoch: number;
}

interface ReaderImpl<V extends DocumentView, R, S> {
  readonly id: number;
  readonly spec: ReaderSpec<V, R, S>;
  readonly consumers: Set<(doc: Doc<V>) => void>;
  readonly slotFor: (rec: Entry<V>) => Slot<R, S>;
}

/** A whole read or range read of a reader, or one slice of a long job. */
interface Task<V extends DocumentView> {
  rec: Entry<V>;
  reader: ReaderImpl<V, unknown, unknown>;
  wanted: Wanted<unknown> | undefined;
  forced: boolean;
  /** Set for a slice: it takes a place in the queue for its own length and then gives it back. */
  slice?: {
    lane: Lane;
    range: Span | undefined;
    seq: number;
    run(): Promise<void>;
    cancel(): void;
  };
}

const rangeKey = (range: Span | undefined): string => (range ? `${range[0]}-${range[1]}` : "");

class Entry<V extends DocumentView> implements Doc<V> {
  /** Where a throw from a publish or a run is reported. */
  log: (line: string) => void = () => {};
  view: V;
  version: number;
  lineCount: number;
  readonly key: string;
  look: Look = { shown: false, editors: [] };
  controller = new AbortController();
  /** When the document last changed; -Infinity until it does, so a first read starts at once. */
  changedAt = Number.NEGATIVE_INFINITY;
  readonly slots = new Map<number, Slot<unknown, unknown>>();
  readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  readonly runs = new Map<
    string,
    { controller: AbortController; timer: ReturnType<typeof setTimeout> | undefined }
  >();
  alive = true;

  constructor(view: V) {
    this.view = view;
    this.key = view.uri.toString();
    this.version = view.version;
    this.lineCount = view.lineCount;
  }

  get signal(): AbortSignal {
    return this.controller.signal;
  }
  text(): string {
    return this.view.getText();
  }
  scope(extra?: AbortSignal | CancellationLike): AbortSignal {
    if (!extra) return this.signal;
    if ("aborted" in extra) return AbortSignal.any([this.signal, extra]);
    const c = new AbortController();
    if (extra.isCancellationRequested) c.abort();
    else extra.onCancellationRequested(() => c.abort());
    return AbortSignal.any([this.signal, c.signal]);
  }
  isCurrent(version: number): boolean {
    return this.alive && this.version === version;
  }
  publish(version: number, fn: () => void): boolean {
    if (!this.isCurrent(version)) return false;
    try {
      fn();
    } catch (e) {
      this.log(`Vern: publishing ${this.key} failed: ${errorText(e)}`);
    }
    return true;
  }
  run(
    name: string,
    work: (signal: AbortSignal, lane: Lane) => Promise<void> | void,
    options: { delayMs?: number; lane?: Lane } = {},
  ): void {
    const before = this.runs.get(name);
    before?.controller.abort();
    if (before?.timer !== undefined) clearTimeout(before.timer);
    this.runs.delete(name);
    if (!this.alive) return;
    const controller = new AbortController();
    const run = { controller, timer: undefined as ReturnType<typeof setTimeout> | undefined };
    this.runs.set(name, run);
    const go = () => {
      run.timer = undefined;
      if (controller.signal.aborted) return;
      const failed = (e: unknown) => {
        if (!controller.signal.aborted)
          this.log(`Vern: ${name} on ${this.key} failed: ${errorText(e)}`);
      };
      try {
        void Promise.resolve(work(controller.signal, options.lane ?? "background"))
          .catch(failed)
          .finally(() => {
            if (this.runs.get(name) === run) this.runs.delete(name);
          });
      } catch (e) {
        failed(e);
        if (this.runs.get(name) === run) this.runs.delete(name);
      }
    };
    if (options.delayMs && options.delayMs > 0) run.timer = setTimeout(go, options.delayMs);
    else go();
  }
}

export class OpenDocuments<V extends DocumentView> {
  readonly #opts: OpenDocumentsOptions;
  readonly #records = new Map<string, Entry<V>>();
  readonly #timers = new Map<string, ReturnType<typeof setTimeout>>();
  readonly #readers: ReaderImpl<V, never, never>[] = [];
  readonly #closers = new Set<(doc: Doc<V>) => void>();
  readonly #changers = new Set<(doc: Doc<V>, changes: readonly TextChange[]) => void>();
  readonly #invalidators = new Set<() => void>();
  readonly #lookers = new Set<(doc: Doc<V>) => void>();
  /** After `dispose` the editor's late events and timers do nothing. */
  #disposed = false;
  #queue: Task<V>[] = [];
  #active = 0;
  #seq = 0;
  #readerIds = 0;

  constructor(opts: OpenDocumentsOptions) {
    this.#opts = opts;
  }

  // ---- events in (the adapter) ----

  /** A document opened. Consumers run at once. A record that is still there (no close was seen) is replaced. */
  open(view: V): void {
    if (this.#disposed) return;
    const key = view.uri.toString();
    const had = this.#records.get(key);
    if (had) this.#drop(had);
    const rec = new Entry<V>(view);
    rec.log = this.#opts.log;
    this.#records.set(key, rec);
    for (const r of this.#readers) r.slotFor(rec as never);
    for (const r of this.#readers) this.#runConsumers(rec, r);
  }

  /**
   * A document changed (a document with no record is opened). Aborts the run, drops what was queued, restarts the quiet
   * period of every reader. `changes` are the edits, for `onChange` (the Guide's outline moves with them).
   */
  change(view: V, changes: readonly TextChange[] = []): void {
    if (this.#disposed) return;
    const rec = this.#records.get(view.uri.toString());
    if (!rec) {
      this.open(view);
      return;
    }
    // A late event from the document of an earlier open of this file is not this record's.
    if (rec.view !== view) return;
    rec.controller.abort();
    rec.controller = new AbortController();
    rec.version = view.version;
    rec.lineCount = view.lineCount;
    const now = Date.now();
    rec.changedAt = now;
    for (const slot of rec.slots.values()) {
      slot.dirtySince ??= now;
      for (const job of slot.running.values()) if (!job.forced) job.controller.abort();
      // A read asked for an older version is answered undefined; the next ask for this version starts the wait again.
      for (const w of slot.wanted.values()) w.resolve(undefined);
      slot.wanted.clear();
    }
    this.#dropQueued(rec);
    for (const name of [...rec.timers.keys()])
      if (name.startsWith("read:")) this.#cancelRec(rec, name);
    for (const r of this.#readers) {
      if (r.consumers.size === 0) continue;
      this.#setRec(
        rec,
        `quiet:${r.id}`,
        () => this.#runConsumers(rec, r),
        r.spec.quietMs?.(rec.lineCount) ?? quietMs(rec.lineCount),
      );
    }
    for (const fn of this.#changers) {
      try {
        fn(rec, changes);
      } catch (e) {
        this.#opts.log(`Vern: a change handler of ${rec.key} failed: ${errorText(e)}`);
      }
    }
  }

  /** A document closed: its run aborts, its timers stop, its reads answer undefined, its record is gone. */
  close(view: V): void {
    const rec = this.#records.get(view.uri.toString());
    // A close of an older document of this file must not take a newer open's record with it.
    if (!rec || rec.view !== view) return;
    this.#drop(rec);
  }

  /** What the editors show changed. */
  look(key: string, look: Look): void {
    if (this.#disposed) return;
    const rec = this.#records.get(key);
    if (!rec) return;
    rec.look = look;
    for (const fn of this.#lookers) this.#guard(`a look handler of ${key}`, () => fn(rec));
  }

  // ---- what features call ----

  get(key: string): Doc<V> | undefined {
    return this.#records.get(key);
  }

  /** The record of this editor document; undefined for an older document of a reopened file. */
  of(view: V): Doc<V> | undefined {
    const rec = this.#records.get(view.uri.toString());
    return rec?.view === view ? rec : undefined;
  }

  all(): Doc<V>[] {
    return [...this.#records.values()];
  }

  reader<R, S = void>(spec: ReaderSpec<V, R, S>): Reader<V, R, S> {
    const id = ++this.#readerIds;
    const slotFor = (rec: Entry<V>): Slot<R, S> => {
      let slot = rec.slots.get(id) as Slot<R, S> | undefined;
      if (!slot) {
        slot = {
          state: spec.newState?.(rec) as S,
          done: undefined,
          wanted: new Map(),
          running: new Map(),
          dirtySince: undefined,
          epoch: 0,
        };
        rec.slots.set(id, slot as Slot<unknown, unknown>);
      }
      return slot;
    };
    const impl: ReaderImpl<V, R, S> = { id, spec, consumers: new Set(), slotFor };
    this.#readers.push(impl as unknown as ReaderImpl<V, never, never>);
    for (const rec of this.#records.values()) slotFor(rec);
    const live = (doc: Doc<V>): Entry<V> | undefined => {
      const rec = this.#records.get(doc.key);
      return rec === doc && rec.alive ? rec : undefined;
    };
    return {
      read: (doc, ask = {}) => {
        const rec = live(doc);
        if (!rec || spec.eligible?.(rec) === false) return Promise.resolve(undefined);
        const slot = slotFor(rec);
        const key = rangeKey(ask.range);
        const version = rec.version;
        if (!ask.range && slot.done?.version === version) return Promise.resolve(slot.done);
        const running = slot.running.get(key);
        if (running?.version === version && running.epoch === slot.epoch) return running.promise;
        const have = slot.wanted.get(key);
        if (have?.version === version) {
          if (ask.lane === "interactive") have.lane = "interactive";
          return have.promise;
        }
        let resolve!: (r: Read<R> | undefined) => void;
        const promise = new Promise<Read<R> | undefined>((r) => {
          resolve = r;
        });
        slot.wanted.set(key, {
          key,
          version,
          range: ask.range,
          lane: ask.lane ?? "background",
          seq: ++this.#seq,
          promise,
          resolve,
        });
        this.#schedule(rec, impl as unknown as ReaderImpl<V, unknown, unknown>);
        return promise;
      },
      slice: (doc, ask, work) => {
        const rec = live(doc);
        if (!rec || spec.eligible?.(rec) === false) return Promise.resolve(undefined);
        return new Promise((resolve) => {
          const signal = rec.signal;
          this.#queue.push({
            rec,
            reader: impl as unknown as ReaderImpl<V, unknown, unknown>,
            wanted: undefined,
            forced: false,
            slice: {
              lane: ask.lane ?? "background",
              range: ask.range,
              seq: ++this.#seq,
              cancel: () => resolve(undefined),
              run: async () => {
                if (signal.aborted) return resolve(undefined);
                try {
                  const out = await work(signal);
                  resolve(signal.aborted ? undefined : out);
                } catch (e) {
                  this.#opts.log(`Vern: a slice of ${rec.key} failed: ${errorText(e)}`);
                  resolve(undefined);
                }
              },
            },
          });
          this.#drain();
        });
      },
      latest: (doc) => {
        const rec = live(doc);
        return rec ? slotFor(rec).done : undefined;
      },
      forget: (doc) => {
        for (const rec of doc ? [doc as Entry<V>] : this.#records.values()) {
          const slot = rec.slots.get(id);
          if (!slot) continue;
          slot.epoch++;
          slot.done = undefined;
          for (const job of slot.running.values()) job.controller.abort();
        }
      },
      state: (doc) => slotFor(doc as Entry<V>).state,
      onQuiet: (fn) => {
        impl.consumers.add(fn);
        return { dispose: () => void impl.consumers.delete(fn) };
      },
    };
  }

  /** Runs when a record is disposed (close), after its run was aborted. */
  onClose(fn: (doc: Doc<V>) => void): { dispose(): void } {
    this.#closers.add(fn);
    return { dispose: () => void this.#closers.delete(fn) };
  }

  /** Runs after each edit, once the module has moved on to the new version: the Guide's outline moves with it. */
  onChange(fn: (doc: Doc<V>, changes: readonly TextChange[]) => void): { dispose(): void } {
    this.#changers.add(fn);
    return { dispose: () => void this.#changers.delete(fn) };
  }

  /** Runs when what the editors show changed (a scroll, a caret move, a tab). */
  onLook(fn: (doc: Doc<V>) => void): { dispose(): void } {
    this.#lookers.add(fn);
    return { dispose: () => void this.#lookers.delete(fn) };
  }

  /** Runs on `invalidate`, after the reads were forgotten: a sweep checks again. */
  onInvalidate(fn: () => void): { dispose(): void } {
    this.#invalidators.add(fn);
    return { dispose: () => void this.#invalidators.delete(fn) };
  }

  /** The one timer for work that follows the user but is not a document's (a workspace change): restarts on every call. */
  defer(name: string, fn: () => void, ms = quietMs(0)): void {
    if (this.#disposed) return;
    this.#cancel(name);
    this.#timers.set(
      name,
      setTimeout(() => {
        this.#timers.delete(name);
        this.#guard(name, fn);
      }, ms),
    );
  }

  /** The reads were made under something that changed (the project): forget them. Reads in flight are thrown away. */
  invalidate(): void {
    for (const rec of this.#records.values())
      for (const slot of rec.slots.values()) {
        slot.epoch++;
        slot.done = undefined;
        for (const job of slot.running.values()) job.controller.abort();
      }
    for (const fn of this.#invalidators) this.#guard("an invalidate handler", fn);
  }

  /** Aborts everything and forgets every document. */
  dispose(): void {
    this.#disposed = true;
    for (const rec of [...this.#records.values()]) this.#drop(rec);
    for (const name of [...this.#timers.keys()]) this.#cancel(name);
    this.#invalidators.clear();
    this.#closers.clear();
    this.#changers.clear();
    this.#lookers.clear();
  }

  // ---- inside ----

  /** A throw from a timer's work is logged: it must not escape into the extension host. */
  #guard(what: string, fn: () => void): void {
    try {
      fn();
    } catch (e) {
      this.#opts.log(`Vern: ${what} failed: ${errorText(e)}`);
    }
  }

  #cancel(name: string): void {
    const t = this.#timers.get(name);
    if (t !== undefined) clearTimeout(t);
    this.#timers.delete(name);
  }

  #cancelRec(rec: Entry<V>, name: string): void {
    const t = rec.timers.get(name);
    if (t !== undefined) clearTimeout(t);
    rec.timers.delete(name);
  }

  #setRec(rec: Entry<V>, name: string, fn: () => void, ms: number): void {
    this.#cancelRec(rec, name);
    rec.timers.set(
      name,
      setTimeout(() => {
        rec.timers.delete(name);
        this.#guard(name, fn);
      }, ms),
    );
  }

  #drop(rec: Entry<V>): void {
    this.#records.delete(rec.key);
    rec.alive = false;
    rec.controller.abort();
    for (const slot of rec.slots.values()) {
      for (const job of slot.running.values()) job.controller.abort();
      for (const w of slot.wanted.values()) w.resolve(undefined);
      slot.wanted.clear();
    }
    for (const name of [...rec.timers.keys()]) this.#cancelRec(rec, name);
    for (const run of rec.runs.values()) {
      run.controller.abort();
      if (run.timer !== undefined) clearTimeout(run.timer);
    }
    rec.runs.clear();
    this.#dropQueued(rec);
    for (const fn of this.#closers) this.#guard(`a close handler of ${rec.key}`, () => fn(rec));
  }

  /** One reader's consumers for one record. One consumer's throw is logged and does not stop the others. */
  #runConsumers(rec: Entry<V>, reader: ReaderImpl<V, never, never>): void {
    if (!rec.alive || reader.spec.eligible?.(rec) === false) return;
    for (const fn of reader.consumers) {
      try {
        fn(rec);
      } catch (e) {
        this.#opts.log(`Vern: a reader of ${rec.key} failed: ${errorText(e)}`);
      }
    }
  }

  /** Queues the wanted reads that are due (the document is quiet, or has waited the maximum), else sets a timer for when they are. */
  #schedule(rec: Entry<V>, reader: ReaderImpl<V, unknown, unknown>): void {
    const timer = `read:${reader.id}`;
    this.#cancelRec(rec, timer);
    if (!rec.alive) return;
    const slot = reader.slotFor(rec);
    const waiting = [...slot.wanted.values()].filter((w) => !slot.running.has(w.key));
    if (waiting.length === 0) return;
    const now = Date.now();
    const quietAt = rec.changedAt + (reader.spec.settleMs?.(rec.lineCount) ?? 0);
    const dueAt =
      (slot.dirtySince ?? Number.POSITIVE_INFINITY) +
      (reader.spec.maxWaitMs?.(rec.lineCount) ?? Number.POSITIVE_INFINITY);
    if (quietAt > now && dueAt > now) {
      this.#setRec(rec, timer, () => this.#schedule(rec, reader), Math.min(quietAt, dueAt) - now);
      return;
    }
    for (const w of waiting)
      this.#queue.push({ rec, reader, wanted: w as Wanted<unknown>, forced: quietAt > now });
    this.#drain();
  }

  /** What was queued for a record and not started goes: a slice answers undefined. */
  #dropQueued(rec: Entry<V>): void {
    const keep: Task<V>[] = [];
    for (const t of this.#queue) {
      if (t.rec !== rec) keep.push(t);
      else t.slice?.cancel();
    }
    this.#queue = keep;
  }

  /** Lane, then the range's rank, then the active document, then first asked. */
  #priority(t: Task<V>): number[] {
    const { rec } = t;
    const ask = t.slice ?? (t.wanted as Wanted<unknown>);
    return [
      ask.lane === "interactive" ? 0 : 1,
      rankOf(rec.look, ask.range),
      rec.look.editors.some((e) => e.active) ? 0 : 1,
      ask.seq,
    ];
  }

  #drain(): void {
    const cap = this.#opts.concurrency ?? 4;
    const before = (a: number[], b: number[]): boolean => {
      for (let i = 0; i < a.length; i++)
        if (a[i] !== b[i]) return (a[i] as number) < (b[i] as number);
      return false;
    };
    while (this.#active < cap && this.#queue.length > 0) {
      let best = 0;
      let bestKey = this.#priority(this.#queue[0] as Task<V>);
      for (let i = 1; i < this.#queue.length; i++) {
        const key = this.#priority(this.#queue[i] as Task<V>);
        if (before(key, bestKey)) {
          best = i;
          bestKey = key;
        }
      }
      const [task] = this.#queue.splice(best, 1);
      if (task) this.#start(task);
    }
  }

  #start(task: Task<V>): void {
    const { rec, reader, forced } = task;
    if (task.slice) {
      if (!rec.alive) {
        task.slice.cancel();
        return;
      }
      this.#active++;
      void task.slice.run().finally(() => {
        this.#active--;
        this.#drain();
      });
      return;
    }
    const wanted = task.wanted as Wanted<unknown>;
    const slot = reader.slotFor(rec);
    // The edit that came after it was queued answered it undefined and took it off the slot.
    if (!rec.alive || slot.wanted.get(wanted.key) !== wanted) return;
    slot.wanted.delete(wanted.key);
    slot.dirtySince = undefined;
    const version = rec.version;
    const epoch = slot.epoch;
    const controller = new AbortController();
    const text = rec.text();
    this.#active++;
    const run = (async (): Promise<Read<unknown> | undefined> => {
      try {
        const value = await reader.spec.read(
          { doc: rec, text, lineCount: rec.lineCount, range: wanted.range, lane: wanted.lane },
          controller.signal,
        );
        if (value === undefined || controller.signal.aborted || !rec.alive || slot.epoch !== epoch)
          return undefined;
        const read = { value, version };
        if (!wanted.range) {
          slot.done = read;
          this.#guard(`the read of ${rec.key}`, () => reader.spec.onRead?.(rec, read as never));
        }
        return read;
      } catch (e) {
        this.#opts.log(`Vern: reading ${rec.key} failed: ${errorText(e)}`);
        return undefined;
      }
    })();
    // A caller asking again for the version being read gets the wanted promise, not a second read.
    const job: Job<unknown> = { version, controller, forced, epoch, promise: wanted.promise };
    slot.running.set(wanted.key, job);
    void run.then((r) => {
      this.#active--;
      if (slot.running.get(wanted.key) === job) slot.running.delete(wanted.key);
      wanted.resolve(r);
      this.#schedule(rec, reader);
      this.#drain();
    });
  }
}
