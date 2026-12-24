// OpenDocuments (#454, #468, epic #453, ADR 0005): the one owner of an open document's record,
// abort scope, line-range TextSource, and lazy per-version BlockOutline.
// vscode-free: open-documents-adapter.ts feeds it open, change, close and look, and supplies TextSource.

import {
  type BlockFormat,
  type BlockOutline,
  type BlockReading,
  drive,
  rangeText,
  readBlockSteps,
  type SlicePriority,
  SliceScheduler,
  type SliceTask,
  scanBlocks,
  type TextSource,
} from "@vern/extract";

/** Default lines expanded beyond each visible range so a short scroll finds blocks ready. */
export const VISIBLE_MARGIN_LINES = 40;

const FRONT_MATTER_HEAD_MAX = 256 * 1024;

/** Expands zero-based inclusive `LineRange`s by `±margin` lines as `[startOffset, endOffset)` pairs on `source`. */
export function visibleLineOffsetRanges(
  source: Pick<TextSource, "lineCount" | "offsetAt">,
  ranges: readonly LineRange[],
  margin = VISIBLE_MARGIN_LINES,
): [number, number][] {
  const lastLine = Math.max(0, source.lineCount - 1);
  const out: [number, number][] = [];
  for (const r of ranges) {
    const startLine = Math.max(0, r.start - margin);
    const endLine = Math.min(lastLine, r.end + margin);
    out.push([source.offsetAt(startLine), source.offsetAt(endLine + 1)]);
  }
  return out;
}

/** Sorted, deduplicated block indices intersecting any of `ranges` (empty for an empty document or empty ranges). */
export function intersectingBlockIndices(
  outline: BlockOutline,
  ranges: readonly (readonly [number, number])[],
): number[] {
  const indices = new Set<number>();
  for (const [startOffset, endOffset] of ranges) {
    const first = outline.indexAt(startOffset);
    if (first < 0) continue;
    // Subtract 1 from non-empty endOffset so an end sitting on nextBlock.start does not pull in nextBlock.
    const last = outline.indexAt(Math.max(startOffset, endOffset - 1));
    if (last < 0) continue;
    for (let i = first; i <= last; i++) indices.add(i);
  }
  return [...indices].sort((a, b) => a - b);
}

/** Reads the document's front-matter slice `[0, min(outline.frontMatterEnd, 256 KB))`, reusing `head` when sufficient. */
export function headTextFor(
  source: TextSource,
  outline: BlockOutline,
  head: string | undefined,
): string {
  if (outline.frontMatterEnd <= 0) return "";
  const end = Math.min(outline.frontMatterEnd, FRONT_MATTER_HEAD_MAX);
  if (head !== undefined && end <= head.length) return head.slice(0, end);
  return rangeText(source, 0, end);
}

/** What the module needs of an editor document: no whole-document `getText()`. */
export interface DocumentView {
  readonly uri: { toString(): string };
  readonly languageId: string;
  readonly version: number;
  readonly lineCount: number;
  readonly isClosed?: boolean;
}

/** One change an editor reports: a range of the text before the change, and what replaced it. */
export interface TextChange {
  start: { line: number; character: number };
  end: { line: number; character: number };
  text: string;
}

/** A zero-based inclusive line span (visible range or caret line). */
export interface LineRange {
  readonly start: number;
  readonly end: number;
}

/** What the editors show of a document: shown in a tab, active editor, visible lines and carets. */
export interface Look {
  shown: boolean;
  active: boolean;
  visible?: readonly LineRange[];
  carets?: readonly LineRange[];
}

/** A VS Code cancellation token, said without importing vscode. */
export interface CancellationLike {
  readonly isCancellationRequested: boolean;
  onCancellationRequested(fn: () => void): { dispose(): void };
}

/** A combined abort signal and its disposable subscription (if `extra` was a CancellationLike). */
export interface AbortScope {
  readonly signal: AbortSignal;
  dispose(): void;
}

/**
 * Links an optional base `AbortSignal` with an extra `AbortSignal` or VS Code `CancellationLike`,
 * returning a disposable handle that removes any `onCancellationRequested` listener.
 */
export function scopeSignal(
  base?: AbortSignal,
  extra?: AbortSignal | CancellationLike,
): AbortScope {
  if (!extra) {
    return { signal: base ?? new AbortController().signal, dispose: () => {} };
  }
  if ("aborted" in extra) {
    return {
      signal: base ? AbortSignal.any([base, extra]) : extra,
      dispose: () => {},
    };
  }
  const c = new AbortController();
  let sub: { dispose(): void } | undefined;
  if (extra.isCancellationRequested) {
    c.abort();
  } else {
    sub = extra.onCancellationRequested(() => {
      c.abort();
      sub?.dispose();
      sub = undefined;
    });
  }
  return {
    signal: base ? AbortSignal.any([base, c.signal]) : c.signal,
    dispose: () => {
      sub?.dispose();
      sub = undefined;
    },
  };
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
  /** A signal that aborts when this version's does, or when `extra` does; call `dispose()` in `finally`. */
  scope(extra?: AbortSignal | CancellationLike): AbortScope;
  /** Open, and still at `version`. */
  isCurrent(version: number): boolean;
  /** Runs `fn` only if the document is still open at `version`; returns whether it ran. */
  publish(version: number, fn: () => void): boolean;
  /** Line-range `TextSource` for the document's current version. */
  source(): TextSource;
  /** Front-matter slice `[0, min(outline.frontMatterEnd, 256 KB))`, reusing `head` when sufficient. */
  headText(outline: BlockOutline, head?: string): string;
  /** Sorted, deduplicated block indices intersecting `visibleRanges` (defaults to `doc.look.visible`) expanded by `±margin`. */
  visibleBlocks(
    outline: BlockOutline,
    visibleRanges?: readonly LineRange[],
    margin?: number,
  ): number[];
  /** Lazy, deduplicated, per-version `BlockOutline` run on the shared `SliceScheduler`. Caller `signal` only cancels this await. */
  outline(
    format: BlockFormat,
    signal?: AbortSignal,
    priority?: SlicePriority,
  ): Promise<BlockOutline | undefined>;
  /** Reads block `idx` on the shared `SliceScheduler`. Default priority follows `look.active || look.shown`. */
  readBlock(
    outline: BlockOutline,
    idx: number,
    options?: { signal?: AbortSignal; checkAnyway?: boolean; priority?: SlicePriority },
  ): Promise<BlockReading | undefined>;
}

export interface OpenDocumentsOptions<V extends DocumentView> {
  /** One line to the output channel. */
  log(line: string): void;
  /** Builds a line-range `TextSource` for `view`. */
  source(view: V): TextSource;
  /** Optional shared slice scheduler; when omitted, `OpenDocuments` creates and owns one. */
  scheduler?: SliceScheduler;
}

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

const formatKey = (format: BlockFormat): string =>
  format.kind === "whole" ? `whole:${format.extractor.id}:${format.limit}` : format.kind;

function awaitWithAbort<T>(
  promise: Promise<T | undefined>,
  signal: AbortSignal,
): Promise<T | undefined> {
  if (signal.aborted) return Promise.resolve(undefined);
  return new Promise<T | undefined>((resolve, reject) => {
    const onAbort = () => resolve(undefined);
    signal.addEventListener("abort", onAbort, { once: true });
    void promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(signal.aborted ? undefined : value);
      },
      (err) => {
        signal.removeEventListener("abort", onAbort);
        if (signal.aborted) resolve(undefined);
        else reject(err);
      },
    );
  });
}

class Entry<V extends DocumentView> implements Doc<V> {
  log: (line: string) => void = () => {};
  readonly #makeSource: (view: V) => TextSource;
  readonly #scheduler: SliceScheduler;
  readonly view: V;
  version: number;
  lineCount: number;
  readonly key: string;
  look: Look = { shown: false, active: false };
  controller = new AbortController();
  #outlineAbort = new AbortController();
  #outlineEpoch = 0;
  #outlines = new Map<string, BlockOutline>();
  /** The last outline of an earlier text, for the next scan to search only around the edit. */
  #previous = new Map<string, BlockOutline>();
  #scanning = new Map<string, SliceTask<BlockOutline>>();
  #source: TextSource | undefined;
  #sourceVersion = -1;
  alive = true;

  constructor(view: V, makeSource: (view: V) => TextSource, scheduler: SliceScheduler) {
    this.view = view;
    this.#makeSource = makeSource;
    this.#scheduler = scheduler;
    this.key = view.uri.toString();
    this.version = view.version;
    this.lineCount = view.lineCount;
  }

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  scope(extra?: AbortSignal | CancellationLike): AbortScope {
    return scopeSignal(this.signal, extra);
  }

  isCurrent(version: number): boolean {
    return this.alive && this.version === version && this.view.version === version;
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

  source(): TextSource {
    if (!this.#source || this.#sourceVersion !== this.view.version) {
      this.#source = this.#makeSource(this.view);
      this.#sourceVersion = this.view.version;
    }
    return this.#source;
  }

  headText(outline: BlockOutline, head?: string): string {
    return headTextFor(this.source(), outline, head);
  }

  visibleBlocks(
    outline: BlockOutline,
    visibleRanges?: readonly LineRange[],
    margin = VISIBLE_MARGIN_LINES,
  ): number[] {
    const ranges = visibleRanges ?? this.look.visible ?? [];
    if (ranges.length === 0) return [];
    return intersectingBlockIndices(
      outline,
      visibleLineOffsetRanges(this.source(), ranges, margin),
    );
  }

  #defaultPriority(): SlicePriority {
    return this.look.active || this.look.shown ? "interactive" : "background";
  }

  outline(
    format: BlockFormat,
    signal?: AbortSignal,
    priority?: SlicePriority,
  ): Promise<BlockOutline | undefined> {
    if (!this.alive || signal?.aborted) return Promise.resolve(undefined);
    if (this.view.version !== this.version) return Promise.resolve(undefined);
    const key = formatKey(format);
    const cached = this.#outlines.get(key);
    if (cached) return Promise.resolve(cached);
    const wantedPriority = priority ?? this.#defaultPriority();
    let shared = this.#scanning.get(key);
    if (shared) {
      if (wantedPriority === "interactive") shared.promote("interactive");
    } else {
      const version = this.version;
      const epoch = this.#outlineEpoch;
      const scanSignal = AbortSignal.any([this.signal, this.#outlineAbort.signal]);
      const previous = this.#previous.get(key);
      const task = this.#scheduler.schedule(
        scanBlocks(this.source(), format, { signal: scanSignal, previous }),
        { signal: scanSignal, priority: wantedPriority },
      );
      const promise = task.promise.then(
        (result) => {
          if (this.#scanning.get(key) === shared) this.#scanning.delete(key);
          if (
            result &&
            !scanSignal.aborted &&
            this.alive &&
            this.version === version &&
            this.view.version === version &&
            this.#outlineEpoch === epoch
          ) {
            this.#outlines.set(key, result);
            return result;
          }
          return undefined;
        },
        (e) => {
          if (this.#scanning.get(key) === shared) this.#scanning.delete(key);
          if (!scanSignal.aborted) this.log(`Vern: scanning ${this.key} failed: ${errorText(e)}`);
          return undefined;
        },
      );
      shared = { promise, promote: task.promote };
      this.#scanning.set(key, shared);
    }
    return signal ? awaitWithAbort(shared.promise, signal) : shared.promise;
  }

  readBlock(
    outline: BlockOutline,
    idx: number,
    options: { signal?: AbortSignal; checkAnyway?: boolean; priority?: SlicePriority } = {},
  ): Promise<BlockReading | undefined> {
    if (!this.alive || options.signal?.aborted) return Promise.resolve(undefined);
    if (this.view.version !== this.version) return Promise.resolve(undefined);
    const readSignal = options.signal
      ? AbortSignal.any([this.signal, options.signal])
      : this.signal;
    return drive(
      readBlockSteps(this.source(), outline, idx, {
        signal: readSignal,
        ...(options.checkAnyway !== undefined ? { checkAnyway: options.checkAnyway } : {}),
      }),
      {
        signal: readSignal,
        scheduler: this.#scheduler,
        priority: options.priority ?? this.#defaultPriority(),
      },
    );
  }

  clearOutlines(): void {
    this.#outlineEpoch++;
    this.#outlineAbort.abort();
    this.#outlineAbort = new AbortController();
    this.#outlines.clear();
    this.#scanning.clear();
  }

  applyChange(version: number, lineCount: number): void {
    this.controller.abort();
    this.controller = new AbortController();
    this.version = version;
    this.lineCount = lineCount;
    this.#source = undefined;
    this.#sourceVersion = -1;
    for (const [key, outline] of this.#outlines) this.#previous.set(key, outline);
    this.clearOutlines();
  }

  drop(): void {
    this.alive = false;
    this.controller.abort();
    this.#outlineEpoch++;
    this.#outlineAbort.abort();
    this.#outlines.clear();
    this.#previous.clear();
    this.#scanning.clear();
    this.#source = undefined;
  }
}

export class OpenDocuments<V extends DocumentView> {
  readonly #opts: OpenDocumentsOptions<V>;
  readonly #ownsScheduler: boolean;
  readonly scheduler: SliceScheduler;
  readonly #records = new Map<string, Entry<V>>();
  readonly #closers = new Set<(doc: Doc<V>) => void>();
  readonly #changers = new Set<(doc: Doc<V>, changes: readonly TextChange[]) => void>();
  readonly #invalidators = new Set<() => void>();
  #disposed = false;

  constructor(opts: OpenDocumentsOptions<V>) {
    this.#opts = opts;
    this.#ownsScheduler = opts.scheduler === undefined;
    this.scheduler = opts.scheduler ?? new SliceScheduler();
  }

  // ---- events in (the adapter) ----

  /** A document opened. A record that is still there (no close was seen) is replaced. */
  open(view: V): void {
    if (this.#disposed) return;
    const key = view.uri.toString();
    const had = this.#records.get(key);
    if (had) this.#drop(had);
    const rec = new Entry<V>(view, this.#opts.source, this.scheduler);
    rec.log = this.#opts.log;
    this.#records.set(key, rec);
  }

  /**
   * Returns the record for `view`, opening it if no record exists for its URI.
   * Returns `undefined` if disposed, `view` is closed, or a newer open of the same URI owns the record.
   */
  ensure(view: V): Doc<V> | undefined {
    if (this.#disposed || view.isClosed) return undefined;
    const key = view.uri.toString();
    const existing = this.#records.get(key);
    if (existing) return existing.view === view ? existing : undefined;
    const rec = new Entry<V>(view, this.#opts.source, this.scheduler);
    rec.log = this.#opts.log;
    this.#records.set(key, rec);
    return rec;
  }

  /**
   * A document changed (a document with no record is opened). Aborts `doc.signal` and any in-flight
   * outline scans, clears cached outlines and `TextSource`, and notifies `onChange`.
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
    rec.applyChange(view.version, view.lineCount);
    for (const fn of this.#changers) {
      this.#guard(`a change handler of ${rec.key}`, () => fn(rec, changes));
    }
  }

  /** A document closed: aborts its signals, clears cached outlines, and removes its record. */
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

  /** Runs when a record is disposed (close), after its signal was aborted. */
  onClose(fn: (doc: Doc<V>) => void): { dispose(): void } {
    this.#closers.add(fn);
    return { dispose: () => void this.#closers.delete(fn) };
  }

  /** Runs after each edit, once the record has moved on to the new version. */
  onChange(fn: (doc: Doc<V>, changes: readonly TextChange[]) => void): { dispose(): void } {
    this.#changers.add(fn);
    return { dispose: () => void this.#changers.delete(fn) };
  }

  /** Runs on `invalidate`, after cached outlines were cleared. */
  onInvalidate(fn: () => void): { dispose(): void } {
    this.#invalidators.add(fn);
    return { dispose: () => void this.#invalidators.delete(fn) };
  }

  /** Clears cached outlines and aborts in-flight outline scans across all open documents. */
  invalidate(): void {
    for (const rec of this.#records.values()) rec.clearOutlines();
    for (const fn of this.#invalidators) this.#guard("an invalidate handler", fn);
  }

  /** Drops all open document records and notifies `onClose`, keeping the instance reusable (project close/reopen). */
  clear(): void {
    for (const rec of [...this.#records.values()]) this.#drop(rec);
  }

  /** Aborts everything and forgets every document. */
  dispose(): void {
    this.#disposed = true;
    this.clear();
    if (this.#ownsScheduler) this.scheduler.dispose();
    this.#invalidators.clear();
    this.#closers.clear();
    this.#changers.clear();
  }

  // ---- inside ----

  #guard(what: string, fn: () => void): void {
    try {
      fn();
    } catch (e) {
      this.#opts.log(`Vern: ${what} failed: ${errorText(e)}`);
    }
  }

  #drop(rec: Entry<V>): void {
    this.#records.delete(rec.key);
    rec.drop();
    for (const fn of this.#closers) this.#guard(`a close handler of ${rec.key}`, () => fn(rec));
  }
}
