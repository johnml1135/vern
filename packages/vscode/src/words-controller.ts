import {
  compileWordPattern,
  type EngineError,
  type Result,
  type WordClass,
  type WordformOccurrences,
  type WordPattern,
  type WorkspaceWords,
} from "@vern/engine";

/** The groups the Words view shows, in order; `undecided` only appears when a word is in it. */
export const WORD_GROUPS = [
  "unknown",
  "accepted",
  "other-language",
  "ignored",
  "undecided",
] as const;
export type WordGroupKey = (typeof WORD_GROUPS)[number];

/** Words classified per `classify` call: results stream into the view and a cancel lands between chunks. */
export const CLASSIFY_CHUNK = 500;

/** What the host gives the controller; no `vscode` in it. */
export interface WordsDeps {
  /**
   * Reads the workspace and finds its wordforms per project. `fresh` asks for a new read (Refresh); otherwise a
   * scan another view already made may be reused (`SharedScan`).
   */
  scan(signal: AbortSignal, fresh: boolean): Promise<Result<WorkspaceWords>>;
  /** The shared scan's generation; a scan of an older one is stale and is read again at the next use. */
  generation?(): number;
  /**
   * The words of a project's own spans, classified (verdicts, other languages, script, ignore list). Project
   * undefined: spans no grammar covers, which are another language unless ignored.
   */
  classify(
    project: string | undefined,
    words: string[],
    signal: AbortSignal,
  ): Promise<Result<Map<string, WordClass>>>;
  /** A language group's label: the project's name. */
  labelOf(project: string | undefined): string;
  /** The view must redraw. */
  changed(): void;
  log(line: string): void;
}

export type WordsStatus = "idle" | "scanning" | "checking" | "done" | "error";

export interface WordRow {
  word: string;
  /** Tokens in the workspace. */
  count: number;
}

export interface GroupView {
  key: WordGroupKey;
  /** Words shown (after the filter). */
  words: WordRow[];
  /** Tokens in the shown words. */
  tokens: number;
}

export interface LanguageView {
  project: string | undefined;
  label: string;
  groups: GroupView[];
}

export interface WordsView {
  status: WordsStatus;
  /** Why the filter or the run failed, shown in the view; never thrown. */
  error?: string;
  /** The failing call's code (`unsupported_op` when PanGloss lacks `check`), with `error`. */
  errorCode?: string;
  filter: WordPattern;
  languages: LanguageView[];
  /** Distinct wordforms the cap left out. */
  truncated: number;
  /** Words classified so far of those the filter keeps, for a progress line. */
  checked: number;
  toCheck: number;
}

/**
 * One workspace scan shared by the views that count words (the Words tree and the Root finder): the first caller
 * reads, the others wait for and reuse it. A caller's own abort only stops its wait; the read goes on for the rest.
 * `fresh` (Refresh) and `reset` (project changed) drop it.
 */
export class SharedScan {
  #current:
    | {
        promise: Promise<Result<WorkspaceWords>>;
        ctl: AbortController;
        /** `reset` dropped this read: a waiter that did not cancel itself goes on to the new one. */
        dropped: boolean;
      }
    | undefined;
  #generation = 0;
  #at: Date | undefined;
  readonly #now: () => Date;

  constructor(now: () => Date = () => new Date()) {
    this.#now = now;
  }

  /** Bumped by every `reset`: a view holding a scan of an older generation must read again. */
  get generation(): number {
    return this.#generation;
  }

  /** When the scan in hand finished reading; undefined while none is. */
  get scannedAt(): Date | undefined {
    return this.#at;
  }

  reset(): void {
    if (this.#current) {
      this.#current.dropped = true;
      this.#current.ctl.abort();
    }
    this.#current = undefined;
    this.#at = undefined;
    this.#generation++;
  }

  async get(
    read: (signal: AbortSignal) => Promise<Result<WorkspaceWords>>,
    signal: AbortSignal,
    fresh: boolean,
  ): Promise<Result<WorkspaceWords>> {
    if (fresh) this.reset();
    if (!this.#current) {
      const ctl = new AbortController();
      const entry = {
        promise: undefined as unknown as Promise<Result<WorkspaceWords>>,
        ctl,
        dropped: false,
      };
      entry.promise = read(ctl.signal).then((r) => {
        // A failed or cancelled read is not kept.
        if (!r.ok && this.#current === entry) this.#current = undefined;
        if (r.ok && this.#current === entry) this.#at = this.#now();
        return r;
      });
      this.#current = entry;
    }
    const gone = (): Result<WorkspaceWords> => ({
      ok: false,
      error: { code: "cancelled", message: "cancelled" },
    });
    if (signal.aborted) return gone();
    const entry = this.#current;
    let off = () => {};
    const aborted = new Promise<Result<WorkspaceWords>>((resolve) => {
      const f = () => resolve(gone());
      signal.addEventListener("abort", f, { once: true });
      off = () => signal.removeEventListener("abort", f);
    });
    let r: Result<WorkspaceWords>;
    try {
      r = await Promise.race([entry.promise, aborted]);
    } finally {
      off();
    }
    // A Refresh or an edit dropped the read this caller waited on: its wait goes on to the new scan, it is not a user cancel.
    if (!r.ok && cancelled(r.error) && entry.dropped && !signal.aborted)
      return this.get(read, signal, false);
    return r;
  }
}

/**
 * Drops the shared scan when a file the last scan read is saved, renamed or deleted (or a file appears), after a
 * quiet period so a burst of saves is one rescan. The host feeds it the paths its events name.
 */
export class ScanInvalidator {
  readonly #opts: {
    known(): Iterable<string>;
    invalidate(): void;
    delayMs: number;
  };
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor(opts: { known(): Iterable<string>; invalidate(): void; delayMs?: number }) {
    this.#opts = { delayMs: 1000, ...opts };
  }

  /** `touched`: files saved, or renamed or deleted (a folder stands for what lies under it). */
  touch(touched: Iterable<string>): void {
    const known = [...this.#opts.known()];
    for (const t of touched) {
      const under = `${t}${t.includes("\\") ? "\\" : "/"}`;
      if (known.some((k) => k === t || k.startsWith(under))) {
        this.#arm();
        return;
      }
    }
  }

  /** A file appeared: the last scan cannot know it. */
  created(): void {
    this.#arm();
  }

  #arm(): void {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      this.#opts.invalidate();
    }, this.#opts.delayMs);
  }

  dispose(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
  }
}

type WordformOccurrencesMap = Map<string, WordformOccurrences>;

const cancelled = (e: EngineError) => e.code === "cancelled";
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * The Words view's model. A scan finds the workspace's wordforms per project once; classifying (`check`,
 * other languages) runs only over the words the regex keeps, so a narrow filter is cheap, and a new filter
 * cancels the run in flight and goes on from the verdicts already known. The regex is read with
 * `compileWordPattern`: a bad one is shown as `error`, never thrown.
 */
export class WordsController {
  readonly #deps: WordsDeps;
  #scan: WorkspaceWords | undefined;
  #scanGeneration = 0;
  /** Per group (project or `""` for no project), the class of every word classified so far. */
  readonly #classes = new Map<string, Map<string, WordClass>>();
  #filter: WordPattern = { pattern: "" };
  #status: WordsStatus = "idle";
  #error: string | undefined;
  #errorCode: string | undefined;
  #run: AbortController | undefined;
  #checked = 0;
  #toCheck = 0;

  constructor(deps: WordsDeps) {
    this.#deps = deps;
  }

  get filter(): WordPattern {
    return this.#filter;
  }

  /** What the last scan found beyond the words: skipped files and read errors, for the word report. */
  get scanned(): WorkspaceWords | undefined {
    return this.#scan;
  }

  #index:
    | { scan: WorkspaceWords; groups: Map<string | undefined, WordformOccurrencesMap> }
    | undefined;

  #group(project: string | undefined): WordformOccurrencesMap | undefined {
    const scan = this.#scan;
    if (!scan) return undefined;
    if (this.#index?.scan !== scan)
      this.#index = { scan, groups: new Map(scan.groups.map((g) => [g.project, g.wordforms])) };
    return this.#index.groups.get(project);
  }

  /** The occurrences kept for a word of a group, or undefined. */
  wordform(project: string | undefined, word: string): WordformOccurrences | undefined {
    return this.#group(project)?.get(word);
  }

  /** Every word of a project classified so far (the words the filter kept), with its tokens. */
  classified(project: string | undefined): { word: string; count: number; class: WordClass }[] {
    const g = this.#group(project);
    const known = this.#classes.get(project ?? "");
    const out: { word: string; count: number; class: WordClass }[] = [];
    for (const [word, occ] of g ?? []) {
      const c = known?.get(word);
      if (c) out.push({ word, count: occ.count, class: c });
    }
    return out;
  }

  /** Reads the workspace again and classifies the words the filter keeps. */
  refresh(): Promise<void> {
    this.#classes.clear();
    this.#scan = undefined;
    return this.#start(true, true);
  }

  /** Classifies the words of the scan another view already made, or reads once when there is none (the word report). */
  load(): Promise<void> {
    this.#classes.clear();
    this.#scan = undefined;
    return this.#start(true, false);
  }

  /** A new filter: re-reads nothing, classifies what is new, replaces the run in flight. */
  setFilter(filter: WordPattern): Promise<void> {
    this.#filter = filter;
    const stale =
      this.#scan !== undefined && (this.#deps.generation?.() ?? 0) !== this.#scanGeneration;
    return this.#start(this.#scan === undefined || stale, false);
  }

  /** A word was added to an ignore list: only its class is read again (verdicts are cached), nothing is rescanned. */
  reclassify(word: string): Promise<void> {
    const w = word.normalize("NFC");
    for (const known of this.#classes.values())
      for (const k of known.keys()) if (k.normalize("NFC") === w) known.delete(k);
    return this.#start(false, false);
  }

  /** The project or its settings changed: the verdicts are stale. */
  invalidate(): void {
    this.#run?.abort();
    this.#run = undefined;
    this.#scan = undefined;
    this.#classes.clear();
    this.#status = "idle";
    this.#error = undefined;
    this.#deps.changed();
  }

  dispose(): void {
    this.#run?.abort();
  }

  #start(rescan: boolean, fresh: boolean): Promise<void> {
    this.#run?.abort();
    const mine = new AbortController();
    this.#run = mine;
    this.#error = undefined;
    this.#status = rescan ? "scanning" : "checking";
    this.#deps.changed();
    return this.#go(mine, rescan, fresh);
  }

  async #go(mine: AbortController, rescan: boolean, fresh: boolean): Promise<void> {
    const signal = mine.signal;
    try {
      // A bad pattern is shown at once, before any file is read.
      const test = compileWordPattern(this.#filter);
      if (!test.ok) return this.#fail(mine, test.error);
      if (rescan) {
        const r = await this.#deps.scan(signal, fresh);
        if (signal.aborted) return;
        if (!r.ok) return this.#fail(mine, r.error);
        this.#scan = r.value;
        this.#scanGeneration = this.#deps.generation?.() ?? 0;
        this.#status = "checking";
        this.#deps.changed();
      }
      const groups = this.#scan?.groups ?? [];
      const pending = (g: (typeof groups)[number]) => {
        const known = this.#classes.get(g.project ?? "");
        return [...g.wordforms.keys()].filter((w) => !known?.has(w) && test.value(w));
      };
      this.#checked = 0;
      this.#toCheck = groups.reduce((n, g) => n + pending(g).length, 0);
      for (const g of groups) {
        const key = g.project ?? "";
        const known = this.#classes.get(key) ?? new Map<string, WordClass>();
        this.#classes.set(key, known);
        const todo = pending(g);
        if (todo.length === 0) continue;
        for (let i = 0; i < todo.length; i += CLASSIFY_CHUNK) {
          if (signal.aborted) return;
          const r = await this.#deps.classify(g.project, todo.slice(i, i + CLASSIFY_CHUNK), signal);
          if (signal.aborted) return;
          if (!r.ok) return this.#fail(mine, r.error);
          for (const [w, c] of r.value) known.set(w, c);
          this.#checked += r.value.size;
          this.#deps.changed();
        }
      }
      this.#status = "done";
    } catch (e) {
      return this.#fail(mine, { code: "words_failed", message: message(e) });
    }
    if (this.#run === mine) this.#run = undefined;
    this.#deps.changed();
  }

  #fail(mine: AbortController, error: EngineError): void {
    // A cancelled or replaced run leaves the newer state alone.
    if (cancelled(error) || this.#run !== mine) return;
    this.#run = undefined;
    this.#status = "error";
    this.#error = error.message;
    this.#errorCode = error.code;
    this.#deps.log(`Vern words: ${error.message}`);
    this.#deps.changed();
  }

  view(): WordsView {
    const test = compileWordPattern(this.#filter);
    const languages: LanguageView[] = [];
    for (const g of this.#scan?.groups ?? []) {
      const known = this.#classes.get(g.project ?? "");
      const by = new Map<WordGroupKey, GroupView>();
      for (const key of WORD_GROUPS) by.set(key, { key, words: [], tokens: 0 });
      for (const [word, occ] of g.wordforms) {
        const c = known?.get(word);
        if (!c || (test.ok && !test.value(word))) continue;
        const group = by.get(c) as GroupView;
        group.words.push({ word, count: occ.count });
        group.tokens += occ.count;
      }
      for (const grp of by.values())
        grp.words.sort((a, b) => b.count - a.count || (a.word < b.word ? -1 : 1));
      languages.push({
        project: g.project,
        label: this.#deps.labelOf(g.project),
        groups: [...by.values()].filter((x) => x.key !== "undecided" || x.words.length > 0),
      });
    }
    const error = this.#error ?? (test.ok ? undefined : test.error.message);
    return {
      status: this.#status,
      ...(error ? { error } : {}),
      ...(this.#error && this.#errorCode ? { errorCode: this.#errorCode } : {}),
      filter: this.#filter,
      languages,
      truncated: this.#scan?.truncated ?? 0,
      checked: this.#checked,
      toCheck: this.#toCheck,
    };
  }
}
