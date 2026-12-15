// OpenDocuments (#454, epic #453): the one owner of an open document's reads. See docs/design/open-documents.md.
// vscode-free: an adapter feeds it open, change and close; features call `read` and publish through `publish`.

/** What the module needs of an editor document. `V` below is the adapter's own type (a `vscode.TextDocument`). */
export interface DocumentView {
  readonly uri: { toString(): string };
  readonly version: number;
  readonly lineCount: number;
  getText(): string;
}

/** A read, with the document version it was made for (a read started on the maximum wait can be older than the document). */
export interface Read<R> {
  readonly value: R;
  readonly version: number;
}

/** What a feature's read looks like to the module: how long to leave the document alone first, and the work itself. */
export interface DocumentReader<R> {
  /** Quiet time before a read starts (0: at once). Larger documents wait. */
  settleMs(lineCount: number): number;
  /** Typing that never pauses still gets a read this often (Infinity: never). A read started this way survives edits. */
  maxWaitMs(lineCount: number): number;
  /** The read of `text`; undefined when `signal` aborted it or it failed (the reader reports its own failures). */
  read(
    input: { key: string; text: string; lineCount: number },
    signal: AbortSignal,
  ): Promise<R | undefined>;
}

/** The module's view of one open document. A reopen is a different record. */
export interface OpenDocument<V extends DocumentView, R, S> {
  readonly key: string;
  /** The editor document of this open (a reopened file has a new one). */
  readonly view: V;
  readonly version: number;
  readonly lineCount: number;
  /** The feature's per-document data; it goes with the record when the document closes. */
  readonly state: S;
  /** Aborted on the next edit and on close: pass it to engine calls. */
  readonly signal: AbortSignal;
  /** The newest finished read, whatever version it was made for. */
  latest(): Read<R> | undefined;
  /** Open, and still at `version`. */
  isCurrent(version: number): boolean;
  /** Runs `fn` only if the document is still open at `version`; the one gate every publish passes. Returns whether it ran. */
  publish(version: number, fn: () => void): boolean;
}

export interface OpenDocumentsOptions<V extends DocumentView, R, S> {
  reader: DocumentReader<R>;
  /** The feature's per-document data, made at open. */
  newState(view: V): S;
  /** One line to the output channel. */
  log(line: string): void;
}

/** The quiet period after an edit before consumers run: TypeScript's formula, 300 ms for an ordinary file up to 800 ms. */
export const quietMs = (lineCount: number): number =>
  Math.min(Math.max(Math.ceil(lineCount / 20), 300), 800);

interface Job<R> {
  version: number;
  controller: AbortController;
  /** Started on the maximum wait: edits do not abort it. */
  forced: boolean;
  promise: Promise<Read<R> | undefined>;
}

interface Wanted<R> {
  version: number;
  promise: Promise<Read<R> | undefined>;
  resolve(r: Read<R> | undefined): void;
}

class Entry<V extends DocumentView, R, S> implements OpenDocument<V, R, S> {
  /** Where a throw from a publish is reported. */
  log: (line: string) => void = () => {};
  view: V;
  version: number;
  lineCount: number;
  readonly state: S;
  readonly key: string;
  controller = new AbortController();
  done: Read<R> | undefined;
  wanted: Wanted<R> | undefined;
  running: Job<R> | undefined;
  /** When the document last changed; -Infinity until it does, so a first read starts at once. */
  changedAt = Number.NEGATIVE_INFINITY;
  /** When it first changed after the last read started. */
  dirtySince: number | undefined;
  /** Bumped by `invalidate`: a read begun under an older one is thrown away. */
  epoch = 0;
  alive = true;

  constructor(view: V, state: S) {
    this.view = view;
    this.key = view.uri.toString();
    this.version = view.version;
    this.lineCount = view.lineCount;
    this.state = state;
  }

  get signal(): AbortSignal {
    return this.controller.signal;
  }
  latest(): Read<R> | undefined {
    return this.done;
  }
  isCurrent(version: number): boolean {
    return this.alive && this.version === version;
  }
  publish(version: number, fn: () => void): boolean {
    if (!this.isCurrent(version)) return false;
    try {
      fn();
    } catch (e) {
      this.log(
        `Vern: publishing ${this.key} failed: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
    return true;
  }
}

export class OpenDocuments<V extends DocumentView, R, S> {
  readonly #opts: OpenDocumentsOptions<V, R, S>;
  readonly #records = new Map<string, Entry<V, R, S>>();
  readonly #timers = new Map<string, ReturnType<typeof setTimeout>>();
  readonly #consumers = new Set<(doc: OpenDocument<V, R, S>) => void>();
  readonly #closers = new Set<(doc: OpenDocument<V, R, S>) => void>();

  constructor(opts: OpenDocumentsOptions<V, R, S>) {
    this.#opts = opts;
  }

  // ---- events in (the adapter) ----

  /** A document opened. Consumers run at once. A record that is still there (no close was seen) is replaced. */
  open(view: V): void {
    const key = view.uri.toString();
    if (this.#records.has(key)) this.close(key);
    const rec = new Entry<V, R, S>(view, this.#opts.newState(view));
    rec.log = this.#opts.log;
    this.#records.set(key, rec);
    this.#run(rec);
  }

  /** A document changed (a document with no record is opened). Aborts the run, drops what was queued, restarts the quiet period. */
  change(view: V): void {
    const rec = this.#records.get(view.uri.toString());
    if (!rec) {
      this.open(view);
      return;
    }
    // A late event from the document of an earlier open of this file is not this record's.
    if (rec.view !== view) return;
    rec.controller.abort();
    rec.controller = new AbortController();
    rec.view = view;
    rec.version = view.version;
    rec.lineCount = view.lineCount;
    const now = Date.now();
    rec.changedAt = now;
    rec.dirtySince ??= now;
    if (rec.running && !rec.running.forced) rec.running.controller.abort();
    // A read asked for an older version is answered undefined; the next ask for this version starts the wait again.
    rec.wanted?.resolve(undefined);
    rec.wanted = undefined;
    this.#cancel(`read:${rec.key}`);
    this.defer(`doc:${rec.key}`, () => this.#run(rec), quietMs(rec.lineCount));
  }

  /** A document closed: its run aborts, its timers stop, its reads answer undefined, its record is gone. */
  close(key: string): void {
    const rec = this.#records.get(key);
    if (!rec) return;
    this.#records.delete(key);
    rec.alive = false;
    rec.controller.abort();
    rec.running?.controller.abort();
    rec.wanted?.resolve(undefined);
    rec.wanted = undefined;
    this.#cancel(`doc:${key}`);
    this.#cancel(`read:${key}`);
    for (const fn of this.#closers) fn(rec);
  }

  // ---- what features call ----

  get(key: string): OpenDocument<V, R, S> | undefined {
    return this.#records.get(key);
  }

  all(): OpenDocument<V, R, S>[] {
    return [...this.#records.values()];
  }

  /**
   * The read of this version. Undefined when the document is gone, has moved on, or the read was aborted. The result's
   * `version` can be older than the document's when a read started on the maximum wait finished after more typing:
   * check it before publishing anything tied to positions (`publish` does).
   */
  read(key: string, version: number): Promise<Read<R> | undefined> {
    const rec = this.#records.get(key);
    if (!rec || rec.version !== version) return Promise.resolve(undefined);
    if (rec.done?.version === version) return Promise.resolve(rec.done);
    if (rec.running?.version === version) return rec.running.promise;
    if (rec.wanted?.version === version) return rec.wanted.promise;
    let resolve!: (r: Read<R> | undefined) => void;
    const promise = new Promise<Read<R> | undefined>((r) => {
      resolve = r;
    });
    rec.wanted = { version, promise, resolve };
    this.#pump(rec);
    return promise;
  }

  /** Runs on open and once a document has been quiet for `quietMs`. A consumer reads and publishes through the record. */
  onQuiet(fn: (doc: OpenDocument<V, R, S>) => void): { dispose(): void } {
    this.#consumers.add(fn);
    return { dispose: () => void this.#consumers.delete(fn) };
  }

  /** Runs when a record is disposed (close), after its run was aborted. */
  onClose(fn: (doc: OpenDocument<V, R, S>) => void): { dispose(): void } {
    this.#closers.add(fn);
    return { dispose: () => void this.#closers.delete(fn) };
  }

  /** The one timer for work that follows the user but is not a document's (a workspace change): restarts on every call. */
  defer(name: string, fn: () => void, ms = quietMs(0)): void {
    this.#cancel(name);
    this.#timers.set(
      name,
      setTimeout(() => {
        this.#timers.delete(name);
        fn();
      }, ms),
    );
  }

  /** The reads were made under something that changed (the project): forget them. Reads in flight are thrown away. */
  invalidate(): void {
    for (const rec of this.#records.values()) {
      rec.epoch++;
      rec.done = undefined;
    }
  }

  /** Aborts everything and forgets every document. */
  dispose(): void {
    for (const key of [...this.#records.keys()]) this.close(key);
    for (const name of [...this.#timers.keys()]) this.#cancel(name);
  }

  // ---- inside ----

  #cancel(name: string): void {
    const t = this.#timers.get(name);
    if (t !== undefined) clearTimeout(t);
    this.#timers.delete(name);
  }

  #run(rec: Entry<V, R, S>): void {
    if (!rec.alive) return;
    // One consumer's throw is logged and does not stop the others (or the timer or the event that ran them).
    for (const fn of this.#consumers) {
      try {
        fn(rec);
      } catch (e) {
        this.#opts.log(
          `Vern: a reader of ${rec.key} failed: ${e instanceof Error ? e.message : String(e)}`,
        );
      }
    }
  }

  /** Starts the wanted read when the document is quiet (or has waited the maximum), else sets a timer for when it will be. */
  #pump(rec: Entry<V, R, S>): void {
    const timer = `read:${rec.key}`;
    this.#cancel(timer);
    if (!rec.alive || rec.running || !rec.wanted) return;
    const now = Date.now();
    const quietAt = rec.changedAt + this.#opts.reader.settleMs(rec.lineCount);
    const dueAt =
      (rec.dirtySince ?? Number.POSITIVE_INFINITY) + this.#opts.reader.maxWaitMs(rec.lineCount);
    if (quietAt > now && dueAt > now) {
      const wait = Math.min(quietAt, dueAt) - now;
      this.#timers.set(
        timer,
        setTimeout(() => {
          this.#timers.delete(timer);
          this.#pump(rec);
        }, wait),
      );
      return;
    }
    this.#start(rec, quietAt > now);
  }

  #start(rec: Entry<V, R, S>, forced: boolean): void {
    const wanted = rec.wanted;
    if (!wanted) return;
    rec.wanted = undefined;
    rec.dirtySince = undefined;
    const version = rec.version;
    const epoch = rec.epoch;
    const controller = new AbortController();
    const text = rec.view.getText();
    const run = (async (): Promise<Read<R> | undefined> => {
      try {
        const value = await this.#opts.reader.read(
          { key: rec.key, text, lineCount: rec.lineCount },
          controller.signal,
        );
        if (value === undefined || controller.signal.aborted || !rec.alive || rec.epoch !== epoch)
          return undefined;
        const read = { value, version };
        rec.done = read;
        return read;
      } catch (e) {
        this.#opts.log(
          `Vern: reading ${rec.key} failed: ${e instanceof Error ? e.message : String(e)}`,
        );
        return undefined;
      }
    })();
    // A caller asking again for the version being read gets the wanted promise, not a second read.
    const job: Job<R> = { version, controller, forced, promise: wanted.promise };
    rec.running = job;
    void run.then((r) => {
      if (rec.running === job) rec.running = undefined;
      wanted.resolve(r);
      this.#pump(rec);
    });
  }
}
