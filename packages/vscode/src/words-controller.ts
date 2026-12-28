import {
  type CoverageShare,
  compileWordPattern,
  coverageComplete,
  coverageText,
  type EngineError,
  type Occurrence,
  type Result,
  scanCoverage,
  type WordClass,
  type WordformOccurrences,
  type WordPattern,
  type WordVerdict,
  type WorkspaceWords,
} from "@vern/engine";
import { knownPercent, plural } from "./format.ts";
import { bucketName, bucketText } from "./words-why.ts";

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

/** How often one run starts again after PanGloss was stopped under it, before the view says so. */
export const MAX_ENGINE_RESTARTS = 5;

/** What the host gives the controller; no `vscode` in it. */
export interface WordsDeps {
  /**
   * Reads the workspace and finds its wordforms per project. `fresh` asks for a new read (Refresh); otherwise a
   * scan another view already made may be reused (`SharedScan`).
   */
  scan(signal: AbortSignal, fresh: boolean): Promise<Result<WorkspaceWords>>;
  /** PanGloss's restarts: `epoch` moves at each one, `settled` resolves when none is under way. */
  engine?: { epoch(): number; settled(): Promise<void> };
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
  ): Promise<Result<Map<string, WordVerdict>>>;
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
  /** Files the word is in (exact, from the scan's per-file counts). */
  files: number;
  /** PanGloss's bucket, rule and evidence for the word: why it is in its group. */
  verdict: WordVerdict;
}

/** One file a word is in: its tokens there and, when the scan kept one, the first place (line, 0-based). */
export interface PlaceRow {
  path: string;
  count: number;
  line?: number;
  occurrence?: Occurrence;
}

/** A word's places, one row per file (exact), most tokens first; the line is that of the first kept occurrence. */
export function placesOf(found: WordformOccurrences): PlaceRow[] {
  const first = new Map<string, Occurrence>();
  for (const o of found.occurrences) if (!first.has(o.path)) first.set(o.path, o);
  return [...found.perFile]
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .map(([path, count]) => {
      const occurrence = first.get(path);
      return {
        path,
        count,
        ...(occurrence ? { line: occurrence.line, occurrence } : {}),
      };
    });
}

/** Words of one PanGloss bucket, named as the row names it (`bucketText`). */
export interface BucketCount {
  label: string;
  words: number;
  /** Tokens in those words (vern#544). */
  tokens: number;
}

export interface GroupView {
  key: WordGroupKey;
  /** Words shown (after the text filter and the bucket filter). */
  words: WordRow[];
  /** Tokens in the shown words. */
  tokens: number;
  /** Words per bucket after the text filter, whatever the bucket filter (so the picker can show what a choice would show). */
  buckets: BucketCount[];
}

/** Adds a word to a bucket tally. */
function tally(into: Map<string, BucketCount>, label: string, tokens: number): void {
  const b = into.get(label) ?? { label, words: 0, tokens: 0 };
  b.words += 1;
  b.tokens += tokens;
  into.set(label, b);
}

/** "12 words, 40 tokens": the words and the tokens of a reason. */
const countText = (b: BucketCount): string =>
  `${plural(b.words, "word")}, ${plural(b.tokens, "token")}`;

/** The bucket counts as the group tooltip shows them: "Another script: 5 words; Characters the grammar lacks: 3 words", biggest first. */
export function bucketSummary(buckets: readonly BucketCount[]): string {
  return [...buckets]
    .sort((a, b) => b.words - a.words || (a.label < b.label ? -1 : 1))
    .map((b) => `${bucketName(b.label)}: ${countText(b)}`)
    .join("; ");
}

/** The reason picker's items: "Every reason", then each bucket as the headings are written, with its word count. The pick is the stored lowercase label. */
export function bucketChoices(
  totals: readonly BucketCount[],
  current: string | undefined,
  stillChecking: boolean,
): { label: string; description?: string; bucket: string | null }[] {
  const mark = (on: boolean) => (on ? "$(check) " : "");
  return [
    { label: `${mark(current === undefined)}Every reason`, bucket: null },
    ...totals.map((b) => ({
      label: `${mark(current === b.label)}${bucketName(b.label)}`,
      description: `${countText(b)}${stillChecking ? " (counts so far: still checking)" : ""}`,
      bucket: b.label,
    })),
  ];
}

/** The buckets of every group of the shown languages, summed, for the bucket picker. */
export function bucketTotals(languages: readonly LanguageView[]): BucketCount[] {
  const into = new Map<string, BucketCount>();
  for (const l of languages)
    for (const g of l.groups)
      for (const b of g.buckets) {
        const t = into.get(b.label) ?? { label: b.label, words: 0, tokens: 0 };
        t.words += b.words;
        t.tokens += b.tokens;
        into.set(b.label, t);
      }
  return [...into.values()].sort((a, b) => b.words - a.words || (a.label < b.label ? -1 : 1));
}

export interface LanguageView {
  project: string | undefined;
  label: string;
  groups: GroupView[];
}

/** The codicon (`$(name)`) of each group row. */
export const GROUP_ICON: Record<WordGroupKey, string> = {
  unknown: "warning",
  accepted: "check",
  "other-language": "globe",
  ignored: "circle-slash",
  undecided: "circle-outline",
};

const PLAIN_GROUP_BUCKET: Partial<Record<WordGroupKey, string>> = {
  unknown: "unknown",
  accepted: "accepted",
  ignored: "ignored",
};

/**
 * A group row's count: its words and their tokens, followed by concise per-reason counts when
 * there is no active reason filter and the buckets add information beyond the group heading (#557).
 */
export function groupDescription(
  g: {
    key?: WordGroupKey;
    words: { length: number };
    tokens: number;
    buckets?: readonly BucketCount[];
  },
  opts?: { reasonFiltered?: boolean },
): string {
  const base = `${plural(g.words.length, "word")}, ${plural(g.tokens, "token")}`;
  const buckets = g.buckets;
  if (!buckets || buckets.length === 0 || opts?.reasonFiltered) return base;
  if (buckets.length === 1 && g.key && buckets[0]?.label === PLAIN_GROUP_BUCKET[g.key]) {
    return base;
  }
  const sorted = [...buckets].sort(
    (a, b) => b.words - a.words || (a.label < b.label ? -1 : a.label > b.label ? 1 : 0),
  );
  const MAX_SHOWN = 2;
  const shown = sorted.slice(0, MAX_SHOWN).map((b) => `${bucketName(b.label)} ${b.words}`);
  const rest = sorted.length - shown.length;
  if (rest > 0) shown.push(`+${rest} more`);
  return `${base} \u00b7 ${shown.join(", ")}`;
}

/** The filter as the user set it in the filter box: the text and its two toggles. */
export interface WordsFilter {
  text: string;
  /** On: `text` is a regular expression. Off: it is matched literally. */
  regex: boolean;
  matchCase: boolean;
}

export const NO_FILTER: WordsFilter = { text: "", regex: true, matchCase: false };

/** The engine's pattern for a filter; a literal text is escaped. */
export function filterPattern(f: WordsFilter): WordPattern {
  return {
    pattern: f.regex ? f.text : f.text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&"),
    caseInsensitive: !f.matchCase,
  };
}

/** What the view's description shows of the active filter; undefined when there is none. */
export function filterLabel(f: WordsFilter): string | undefined {
  if (f.text === "") return undefined;
  const text = f.regex ? `/${f.text}/` : `"${f.text}"`;
  return f.matchCase ? text : `${text} (ignore case)`;
}

/** The widest the lead of the message line may be at the side bar's default width (#378); a long filter may pass it. */
export const MESSAGE_LEAD_WIDTH = 60;

/**
 * What the message line says before the scan's coverage (#378): the known share, the chosen language and the
 * active filter, in that order, once each; undefined when there is none. The title and its buttons fill the
 * header at the side bar's default width, so the view has no description.
 */
export function messageLead(
  share: string | undefined,
  language: string | undefined,
  filter: string | undefined,
): string | undefined {
  return [share, language, filter].filter(Boolean).join(" \u00b7 ") || undefined;
}

/** The picker's value for "every language". */
export const ALL_LANGUAGES = "*all*";
/** A language's picker value; the spans no grammar covers have none and use "". */
export const languageKey = (project: string | undefined): string => project ?? "";

export interface LanguageChoice {
  label: string;
  description: string;
  key: string;
  picked: boolean;
}

/** The language picker's rows: all languages, then each language of the view; the current one is picked. */
export function languageChoices(
  languages: readonly LanguageView[],
  current: string,
): LanguageChoice[] {
  const words = (l: LanguageView) => l.groups.reduce((a, g) => a + g.words.length, 0);
  const valid =
    current === ALL_LANGUAGES || languages.some((l) => languageKey(l.project) === current);
  const now = valid ? current : ALL_LANGUAGES;
  return [
    {
      label: "All languages",
      description: plural(
        languages.reduce((a, l) => a + words(l), 0),
        "word",
      ),
      key: ALL_LANGUAGES,
      picked: now === ALL_LANGUAGES,
    },
    ...languages.map((l) => ({
      label: l.label,
      description: plural(words(l), "word"),
      key: languageKey(l.project),
      picked: now === languageKey(l.project),
    })),
  ];
}

/** The languages to show: the chosen one alone, or all when none is chosen or the chosen one is gone. */
export function visibleLanguages(
  languages: readonly LanguageView[],
  current: string,
): LanguageView[] {
  const one = languages.filter((l) => languageKey(l.project) === current);
  return current === ALL_LANGUAGES || one.length === 0 ? [...languages] : one;
}

/** The view's message line: what the scan covered, with the setting to raise for each limit that cut it (#220). */
export function coverageMessage(
  c: NonNullable<WordsView["coverage"]>,
  truncated: number,
  unreadable = 0,
): string {
  const raise = [
    ...(truncated > 0 ? ["raise vern.words.maxWordforms to check more words"] : []),
    ...(c.files.searched + unreadable < c.files.total
      ? ["raise vern.search.maxFiles or vern.search.maxFileSizeMB to read more files"]
      : []),
  ];
  const text = `${coverageText(c)}${raise.length > 0 ? `; ${raise.join("; ")}` : ""}.`;
  return unreadable > 0 ? `${text} ${unreadableText(unreadable)}` : text;
}

/** Files the scan could not read (or whose words PanGloss could not segment): said plainly, with the number. */
export const unreadableText = (n: number): string =>
  `${plural(n, "file")} could not be read. Click Refresh to try again.`;

/** Tokens of the whole folder the grammar knew and did not know, whatever the filter (#354). */
export interface KnownShare {
  known: number;
  unknown: number;
}

/**
 * The Words message line's known share, the same rules as the language item (#230): occurrences, rounded down, no
 * percent before the words are checked or when spell check is off, words in another script left out. A cut scan
 * says the share is partial and how many of the words it covers (N of M).
 */
export function shareLabel(
  v: Pick<WordsView, "status" | "share" | "coverage">,
  spellOff: boolean,
): string | undefined {
  if (spellOff) return "spell check is off";
  if (v.status !== "done" || !v.share) return undefined;
  const total = v.share.known + v.share.unknown;
  if (total === 0) return undefined;
  const text = `${knownPercent(v.share.known, v.share.unknown)}% known`;
  const c = v.coverage;
  if (!c || coverageComplete(c)) return text;
  const n = (x: number) => x.toLocaleString("en-US");
  return `Partial: ${text}, ${n(c.words.searched)} of ${n(c.words.total)} words`;
}

export interface WordsView {
  status: WordsStatus;
  /** Why the filter or the run failed, shown in the view; never thrown. */
  error?: string;
  /** The failing call's code (`unsupported_op` when PanGloss lacks `check`), with `error`. */
  errorCode?: string;
  filter: WordPattern;
  /** The bucket the view is narrowed to, as the rows name it; absent when every bucket shows. */
  bucket?: string;
  languages: LanguageView[];
  /** Distinct wordforms the cap left out. */
  truncated: number;
  /** Known and unknown tokens of every language; absent before a scan. */
  share?: KnownShare;
  /** The scan's coverage, the denominator of every count in the view and the report (#220); absent before a scan. */
  coverage?: { words: CoverageShare; files: CoverageShare };
  /** Files of the scan that could not be read; they are not counted as searched, so the scan is never complete. */
  unreadable: number;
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
        /** Aborts this read and every patch it was stacked on: a read dropped by a newer one must not finish its work. */
        abort(): void;
        /** `reset` dropped this read: a waiter that did not cancel itself goes on to the new one. */
        dropped: boolean;
        settled: boolean;
      }
    | undefined;
  #generation = 0;
  readonly #times = new WeakMap<WorkspaceWords, Date>();
  readonly #now: () => Date;
  readonly #onSettled: ((ok: boolean) => void) | undefined;

  constructor(now: () => Date = () => new Date(), onSettled?: (ok: boolean) => void) {
    this.#now = now;
    this.#onSettled = onSettled;
  }

  /** Bumped by every `reset`: a view holding a scan of an older generation must read again. */
  get generation(): number {
    return this.#generation;
  }

  /** True while a read or patch has started and has not yet settled its file list. */
  get inFlight(): boolean {
    return this.#current !== undefined && !this.#current.settled;
  }

  /** When this scan finished reading (a scan this object handed out); undefined for any other. */
  timeOf(scan: WorkspaceWords): Date | undefined {
    return this.#times.get(scan);
  }

  reset(): void {
    const wasInFlight = this.inFlight;
    if (this.#current) {
      this.#current.dropped = true;
      this.#current.abort();
    }
    this.#current = undefined;
    this.#generation++;
    if (wasInFlight) this.#onSettled?.(false);
  }

  /**
   * Brings the scan in hand up to date after some files changed: `update` gets it and returns the new one (reading
   * only the changed files). Views and the report holding the old scan are stale (the generation moves) and wait
   * for the new one; if `update` fails, `full` reads everything instead. False when there is
   * no scan to patch (the next use reads everything anyway).
   */
  patch(
    update: (base: WorkspaceWords, signal: AbortSignal) => Promise<Result<WorkspaceWords>>,
    /** Reads everything, when the patch cannot be made. */
    full: (signal: AbortSignal) => Promise<Result<WorkspaceWords>>,
  ): boolean {
    const old = this.#current;
    if (!old) return false;
    old.dropped = true;
    this.#generation++;
    const ctl = new AbortController();
    const entry = this.#entry(
      ctl,
      () => {
        ctl.abort();
        old.abort();
      },
      old.promise.then(async (base) => {
        if (!base.ok) return base;
        const patched = await update(base.value, ctl.signal);
        return patched.ok || ctl.signal.aborted ? patched : full(ctl.signal);
      }),
    );
    this.#current = entry;
    return true;
  }

  #entry(ctl: AbortController, abort: () => void, read: Promise<Result<WorkspaceWords>>) {
    const entry = {
      ctl,
      abort,
      dropped: false,
      settled: false,
      promise: read.then(
        (r) => {
          entry.settled = true;
          const active = this.#current === entry;
          // A failed or cancelled read is not kept.
          if (!r.ok && active) this.#current = undefined;
          if (r.ok) this.#times.set(r.value, this.#now());
          if (active) this.#onSettled?.(r.ok);
          return r;
        },
        (e) => {
          entry.settled = true;
          const active = this.#current === entry;
          if (active) this.#current = undefined;
          if (active) this.#onSettled?.(false);
          throw e;
        },
      ),
    };
    return entry;
  }

  async get(
    read: (signal: AbortSignal) => Promise<Result<WorkspaceWords>>,
    signal: AbortSignal,
    fresh: boolean,
  ): Promise<Result<WorkspaceWords>> {
    if (fresh) this.reset();
    if (!this.#current) {
      const ctl = new AbortController();
      this.#current = this.#entry(ctl, () => ctl.abort(), read(ctl.signal));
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
    // A read that finished after being dropped (even ok) is a stale scan: the new one is what this caller wants.
    if (entry.dropped && !signal.aborted) return this.get(read, signal, false);
    return r;
  }
}

/**
 * Collects the files saved, renamed, deleted or created since the last quiet period and hands them over once,
 * after it, so a burst of saves is one update. The host feeds it the paths its events name: `touch` for files the
 * last scan read (a folder stands for those under it), `created` for new files the scan would read.
 */
export class ScanInvalidator {
  readonly #opts: {
    known(): Iterable<string>;
    invalidate(paths: ReadonlySet<string>, all: boolean, verdicts: boolean): void;
    delayMs: number;
  };
  readonly #paths = new Set<string>();
  #all = false;
  #verdicts = false;
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor(opts: {
    known(): Iterable<string>;
    invalidate(paths: ReadonlySet<string>, all: boolean, verdicts: boolean): void;
    delayMs?: number;
  }) {
    this.#opts = { delayMs: 1000, ...opts };
  }

  /** Files saved, renamed away or deleted: those among the last scan's, and the ones under a folder named. */
  touch(touched: Iterable<string>): void {
    const known = [...this.#opts.known()];
    let any = false;
    for (const t of touched) {
      const under = `${t}${t.includes("\\") ? "\\" : "/"}`;
      for (const k of known)
        if (k === t || k.startsWith(under)) {
          this.#paths.add(k);
          any = true;
        }
    }
    if (any) this.#arm();
  }

  /** A file appeared that the scan would read (the caller has checked); the last scan cannot know it. */
  created(path: string): void {
    this.#paths.add(path);
    this.#arm();
  }

  /** A folder appeared or moved: which files it holds is not known here, so the next update reads everything. */
  everything(): void {
    this.#all = true;
    this.#arm();
  }

  /** What PanGloss answers changed (new roots): the words are classified again; alone, no file is read. */
  verdicts(): void {
    this.#verdicts = true;
    this.#arm();
  }

  #arm(): void {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      const paths = new Set(this.#paths);
      const all = this.#all;
      this.#paths.clear();
      this.#all = false;
      const verdicts = this.#verdicts;
      this.#verdicts = false;
      this.#opts.invalidate(paths, all, verdicts);
    }, this.#opts.delayMs);
  }

  /** Events are gathered and not yet handed over. */
  get pending(): boolean {
    return this.#timer !== undefined;
  }

  dispose(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#paths.clear();
    this.#all = false;
    this.#verdicts = false;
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
  readonly #classes = new Map<string, Map<string, WordVerdict>>();
  #filter: WordPattern = { pattern: "" };
  /** Show only words whose bucket reads this (`bucketText`); undefined shows every bucket. */
  #bucket: string | undefined;
  #status: WordsStatus = "idle";
  #error: string | undefined;
  #errorCode: string | undefined;
  #run: AbortController | undefined;
  /** The newest run, which every run's caller waits for. */
  #latest: Promise<void> = Promise.resolve();
  #checked = 0;
  #toCheck = 0;

  constructor(deps: WordsDeps) {
    this.#deps = deps;
  }

  get filter(): WordPattern {
    return this.#filter;
  }

  get bucket(): string | undefined {
    return this.#bucket;
  }

  /** Shows only the words of one bucket, or all with undefined. Reads and classifies nothing: it narrows what is known. */
  setBucket(label: string | undefined): void {
    this.#bucket = label;
    this.#deps.changed();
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

  /** PanGloss's verdict for a word classified so far, or undefined. */
  verdictOf(project: string | undefined, word: string): WordVerdict | undefined {
    return this.#classes.get(project ?? "")?.get(word);
  }

  /** Every word of a project classified so far (the words the filter kept), with its tokens. */
  classified(project: string | undefined): { word: string; count: number; class: WordClass }[] {
    const g = this.#group(project);
    const known = this.#classes.get(project ?? "");
    const out: { word: string; count: number; class: WordClass }[] = [];
    for (const [word, occ] of g ?? []) {
      const c = known?.get(word);
      if (c) out.push({ word, count: occ.count, class: c.class });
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

  /** Words were added to or changed on a word list: only their classes are read again (verdicts are cached), nothing is rescanned. */
  reclassify(word: string | readonly string[]): Promise<void> {
    if (!this.#scan) return Promise.resolve();
    const list = typeof word === "string" ? [word] : word;
    const wanted = new Set(list.map((w) => w.normalize("NFC")));
    for (const known of this.#classes.values())
      for (const k of known.keys()) if (wanted.has(k.normalize("NFC"))) known.delete(k);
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
    this.#latest = this.#go(mine, rescan, fresh);
    return this.#settled();
  }

  /** Resolves when the newest run is over: a run replaced by another has nothing to show yet (vern#772). */
  async #settled(): Promise<void> {
    let run: Promise<void>;
    do {
      run = this.#latest;
      await run;
    } while (run !== this.#latest);
  }

  async #go(mine: AbortController, rescan: boolean, fresh: boolean, restarts = 0): Promise<void> {
    const signal = mine.signal;
    const epoch = this.#deps.engine?.epoch();
    try {
      // A bad pattern is shown at once, before any file is read.
      const test = compileWordPattern(this.#filter);
      if (!test.ok) return this.#fail(mine, test.error);
      if (rescan) {
        // Stamped when asked: a scan that was in flight at an invalidation is stale on arrival.
        const asked = this.#deps.generation?.() ?? 0;
        const r = await this.#deps.scan(signal, fresh);
        if (signal.aborted) return;
        if (!r.ok) return this.#again(mine, r.error, true, epoch, restarts);
        this.#scan = r.value;
        this.#scanGeneration = asked;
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
        const known = this.#classes.get(key) ?? new Map<string, WordVerdict>();
        this.#classes.set(key, known);
        const todo = pending(g);
        if (todo.length === 0) continue;
        for (let i = 0; i < todo.length; i += CLASSIFY_CHUNK) {
          if (signal.aborted) return;
          const r = await this.#deps.classify(g.project, todo.slice(i, i + CLASSIFY_CHUNK), signal);
          if (signal.aborted) return;
          if (!r.ok) return this.#again(mine, r.error, false, epoch, restarts);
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

  /**
   * A call of a run that is still wanted came back `cancelled` or `disposed`: PanGloss was stopped under it (a changed
   * setting), and no newer run will follow, so this one goes on once PanGloss has settled. Classes read before a
   * restart are dropped: the new PanGloss may judge them differently.
   */
  async #again(
    mine: AbortController,
    error: EngineError,
    rescan: boolean,
    epoch: number | undefined,
    restarts: number,
  ): Promise<void> {
    if (!cancelled(error) && error.code !== "disposed") return this.#fail(mine, error);
    const wanted = () => !mine.signal.aborted && this.#run === mine;
    if (!wanted()) return;
    if (restarts >= MAX_ENGINE_RESTARTS)
      return this.#fail(mine, {
        code: "engine_restarting",
        message: "PanGloss kept stopping while the words were checked. Click Refresh.",
      });
    await this.#deps.engine?.settled();
    if (!wanted()) return;
    if (this.#deps.engine?.epoch() !== epoch) {
      this.#classes.clear();
      this.#deps.changed();
    }
    return this.#go(mine, rescan, false, restarts + 1);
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
    const share: KnownShare = { known: 0, unknown: 0 };
    for (const g of this.#scan?.groups ?? []) {
      const known = this.#classes.get(g.project ?? "");
      const by = new Map<WordGroupKey, GroupView>();
      const tallies = new Map<WordGroupKey, Map<string, BucketCount>>();
      for (const key of WORD_GROUPS) {
        by.set(key, { key, words: [], tokens: 0, buckets: [] });
        tallies.set(key, new Map());
      }
      for (const [word, occ] of g.wordforms) {
        const verdict = known?.get(word);
        const c = verdict?.class;
        if (c === "accepted") share.known += occ.count;
        else if (c === "unknown") share.unknown += occ.count;
        if (!verdict || !c || (test.ok && !test.value(word))) continue;
        const group = by.get(c) as GroupView;
        const label = bucketText(verdict);
        tally(tallies.get(c) as Map<string, BucketCount>, label, occ.count);
        if (this.#bucket !== undefined && label !== this.#bucket) continue;
        group.words.push({ word, count: occ.count, files: occ.perFile.size, verdict });
        group.tokens += occ.count;
      }
      for (const grp of by.values()) {
        grp.buckets = [...(tallies.get(grp.key) as Map<string, BucketCount>).values()];
        grp.words.sort((a, b) => b.count - a.count || (a.word < b.word ? -1 : 1));
      }
      languages.push({
        project: g.project,
        label: this.#deps.labelOf(g.project),
        // A reason filter hides groups it leaves empty; the message line names the filter.
        groups: [...by.values()].filter((x) =>
          this.#bucket !== undefined
            ? x.words.length > 0
            : x.key !== "undecided" || x.words.length > 0,
        ),
      });
    }
    const unreadable = new Set((this.#scan?.readErrors ?? []).map((e) => e.path)).size;
    const error = this.#error ?? (test.ok ? undefined : test.error.message);
    return {
      status: this.#status,
      ...(error ? { error } : {}),
      ...(this.#error && this.#errorCode ? { errorCode: this.#errorCode } : {}),
      filter: this.#filter,
      ...(this.#bucket !== undefined ? { bucket: this.#bucket } : {}),
      languages,
      truncated: this.#scan?.truncated ?? 0,
      ...(this.#scan ? { share } : {}),
      unreadable,
      ...(this.#scan ? { coverage: scanCoverage(this.#scan, unreadable) } : {}),
      checked: this.#checked,
      toCheck: this.#toCheck,
    };
  }
}
