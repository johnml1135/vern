import {
  type AcceptedCount,
  type AcceptItem,
  type ClassChoice,
  type ClassInfo,
  type ClassSignature,
  classPickerFromCatalog,
  classText,
  passesPrescreen,
  type Result,
  type RoutedWord,
  type SpellEngine,
  type SpellSource,
  type StemChoice,
  type StemClassEntry,
  type SuggestLookup,
  scriptsOfTags,
  UNCHECKED_NOTE,
  wordCharacters,
} from "@vern/engine";
import { LatestOnly } from "./latest-only.ts";
import {
  findMisspellings,
  type QuickFix,
  quickFixes,
  type SeveritySettings,
  type SpellFinding,
  scriptQuickFix,
} from "./spell-checker.ts";
import {
  applyEditToItems,
  applyEditToSpans,
  mergeSpans,
  type Span,
  sequential,
  subtractSpans,
  type TextEdit,
} from "./spell-ranges.ts";
import { addStemTitle } from "./spell-wording.ts";

/** The most Fix to... entries the menu shows (owner order, 2026-12-09 R4 Q4). */
export const MAX_FIXES = 5;
/** Why the Other... form cannot add a stem: the grammar's `inventory` answers no `stemClasses`. */
export const CANNOT_ADD_STEMS =
  "This grammar cannot hold added stems (PanGloss lists no stem classes for it).";

/** The most Add stem... entries (PanGloss is asked for 3 too). */
export const MAX_STEMS = 3;

/** What the Added stem entries need from the host: the roots file's classes, writing, opening. */
export interface AddedStemsPort {
  /** The classes the "Other..." form picks from (the project's), none checked against the grammar. */
  classes(project: string): ClassChoice[];
  /**
   * Writes one Added stem to the grammar's roots file, hands PanGloss the new lexicon and rechecks the open
   * documents. An error is shown to the person by the caller, and so is the `notice`: the stem is saved but PanGloss
   * cannot use it, or did not take the roots, and why.
   */
  add(project: string, item: AcceptItem): Promise<Result<{ added: boolean; notice?: string }>>;
  /** Opens the roots file; false when there is none yet. */
  edit(project: string): Promise<boolean>;
}

/** One "Add stem..." entry: PanGloss's proposal with the gloss it would be saved with. */
export interface StemOption {
  title: string;
  stem: string;
  class: ClassSignature;
  gloss: string;
}

/** What the preview of the "Other..." form says about a typed stem. */
export type StemNote =
  | { kind: "parses"; message: string }
  | { kind: "unchecked"; message: string }
  /** The preview ran out of time: not a "parses", so the save is refused until a retry answers. */
  | { kind: "stopped"; message: string }
  | { kind: "refused"; message: string };

/** The prompts of the "Other..." form; the host draws them. */
export interface StemFormUi {
  pickClass(choices: readonly ClassChoice[]): Promise<ClassChoice | undefined>;
  /** `validate` is the live preview: called as the person types, `undefined` when it was superseded. */
  askStem(opts: {
    value: string;
    validate(stem: string): Promise<StemNote | undefined>;
  }): Promise<string | undefined>;
  askGloss(opts: { value: string }): Promise<string | undefined>;
  /** The preview stopped at its deadline: offer Retry. False: give up, nothing is saved. */
  retry(message: string): Promise<boolean>;
}

/** The gloss an Added stem is saved with: blank unless typed, and a name's (PanGloss's `properNoun` flag) is the name. */
export const glossOf = (stem: string, properNoun: boolean, typed = ""): string =>
  typed !== "" ? typed : properNoun ? stem : "";

/** A stem's class as the add-word menu words it: PanGloss's name for it and up to three of its roots, never an id. */
const classLabel = (c: ClassSignature, info: Record<string, ClassInfo>): string => {
  const [pick] = classPickerFromCatalog([c], info);
  return pick ? classText(pick) : c.id;
};

/** The accepted words of one finished run, and whether the run covered the whole document. */
export interface AcceptedShare {
  readonly counts: readonly AcceptedCount[];
  /** Word occurrences the check judged not known (a finding of any category, ignored words left out), for the status bar (#230). */
  readonly unknown?: number;
  readonly complete: boolean;
}

/** A document as the controller sees it: a stable key and a version that changes with every edit. */
export interface SpellDoc {
  readonly key: string;
  readonly version: number;
}

export interface SpellSettings {
  enabled: boolean;
  /** Per category: a severity, or `off` for no finding. */
  severity: SeveritySettings;
  debounceMs: number;
}

export interface SpellControllerDeps<D extends SpellDoc> {
  settings(): SpellSettings;
  /** The document is one Vern reads as vernacular, there is a project, and the scheme is checkable. */
  eligible(doc: D): boolean;
  /**
   * The vernacular words of the document with their project (quiet): of `range` only when given (whole lines, so no
   * word is cut), else of the whole document.
   */
  words(doc: D, signal: AbortSignal, range?: Span): Promise<RoutedWord[]>;
  /**
   * The offset ranges to check first: what the person can see, with some margin. Every document is checked in full:
   * these ranges first, then the rest in batches. Absent: the whole document is checked as one batch every time
   * (nothing is kept between runs). A document no editor shows reports its whole length.
   */
  visible?(doc: D): readonly Span[];
  /** The document's length in offsets: needed to know when the checked ranges cover all of it. Absent: no run is complete. */
  length?(doc: D): number;
  /**
   * `edit` (in the document as it is now) changes language markup whose effect can reach other lines: a span's
   * `lang=`/`.v`/`.a` mark, a `:::` div or front matter. The whole document is then read again; no earlier verdict stays.
   */
  markup?(doc: D, edit: TextEdit): boolean;
  /** The text holds language markup (asked after each read): any later deletion then rereads the whole document. */
  hasMarkup?(doc: D): boolean;
  /** `range` widened to whole lines, so a word at its edge is read whole. Absent: as given. */
  align?(doc: D, range: Span): Span;
  /** A project's spell engine; may load the project. Undefined when its engine is not available. */
  spellOf(project: string): Promise<SpellEngine | undefined>;
  /** The ignore list of a document's workspace folder for a language (absent: the session language). Empty when none. */
  ignored(doc: D, lang: string | undefined): Promise<ReadonlySet<string>>;
  /**
   * The spelling source of a project's language (vern.spell.sources, else the grammar, else an installed
   * dictionary, else none). Absent: every language is the project's grammar.
   */
  sourceOf?(project: string, lang: string | undefined, hasGrammar: boolean): SpellSource;
  /**
   * A language with no grammar and no installed dictionary was met (first need): offer its pinned dictionary (licence
   * first; one prompt per language, a decline remembered). False when there is nothing to offer, so the language
   * stays unchecked with the quiet line.
   */
  offerDictionary?(lang: string): boolean;
  /** The PanGloss serve takes dictionary packs (`--describe` lists the flag), known before any pack is loaded. */
  dictionaryFlag?(): boolean | Promise<boolean>;
  /** The project guesses roots (`vern.pangloss.guess`), so a "not recognized" verdict is relative to guessing (L7). */
  guessing?(): boolean;
  /** Shown to the person once per guessing state (the host makes it a visible banner). */
  banner?(message: string): void;
  /**
   * Shown to the person once per distinct message when PanGloss refuses a `suggest` request as `bad_request`
   * (vern sent something it does not accept), so a refused cost table cannot silently leave the lightbulb empty (#301).
   * The line is also logged.
   */
  suggestRefused?(message: string): void;
  /** The Added stem entries; absent: none are offered. */
  addedStems?: AddedStemsPort;
  /** Milliseconds a typed stem waits before its preview is asked (default 200). */
  previewDebounceMs?: number;
  /** Whether the document is in the active editor: its batches go before those of the documents in the background. */
  isActive?(doc: D): boolean;
  /** Show the findings of the latest finished run for the document. */
  publish(doc: D, findings: readonly SpellFinding[]): void;
  clear(doc: D): void;
  /**
   * The accepted words of the latest finished run, in word characters per deciding language (the data of the
   * language share, O30), or `undefined` when the run gave none (spell checking off, document skipped). A
   * subscriber to check results: it never changes what is checked or when.
   */
  accepted?(doc: D, share: AcceptedShare | undefined): void;
  /**
   * Whether a run checks the whole document. Absent: it does. A run that checks only ranges (#103) reports
   * `complete: false`, so its counts never replace the document's share.
   */
  covers?(doc: D): boolean;
  /** The outcome of `key` changed (or was forgotten): ask `outcomeOf`. For the per-document status item. */
  outcomeChanged?(key: string): void;
  /** A run of `doc` ended without being aborted, with or without a result: `doc.version` may be newer than its findings. */
  settled?(doc: D): void;
  /** A line for the output channel (never a popup). */
  log(line: string): void;
}

/**
 * Why a document is or is not being spell checked, as the latest batch settled it (#225): `on`; `no-words` (no span
 * goes to a grammar: no language declared, or none that a project covers); `engine-unavailable` (a project's
 * engine did not load); `no-check` (its PanGloss lacks `check`). While batches run, `progressOf` says how far.
 */
export type SpellOutcome = "on" | "no-words" | "engine-unavailable" | "no-check";

/** A background document re-checks whether the active one is still running this often (ms). */
export const BACKGROUND_WAIT_MS = 25;

/** Findings of later batches reach the host at most this often (ms); the first batch and the last always do. */
export const PUBLISH_EVERY_MS = 750;

/** A batch of the document (whole lines) is about this many characters; a long document is checked batch by batch. */
export const WHOLE_READ_CHUNK = 20_000;
/** The most characters of the edited and visible lines sent in the interactive lane (about 500 words); more goes in the background (#437). */
export const INTERACTIVE_VIEW_CHARS = 4_000;

const overlaps = (spans: readonly Span[], x: { start: number; end: number }): boolean =>
  spans.some(([a, b]) => x.start < b && x.end > a);

/** What an earlier run settled for a document: which offsets it covers and what it found there. */
interface Checked {
  /** Offsets whose words were all checked. */
  covered: Span[];
  /** Offsets edited since, to be checked whatever is on screen. */
  dirty: Span[];
  /** The ranges of the words read in the covered text (kept for the count and for dropping an edited line's). */
  words: { start: number; end: number }[];
  findings: SpellFinding[];
  /** Accepted words of the covered text with their deciding language and word characters. */
  accepted: { start: number; end: number; language: string; chars: number }[];
  /** Words the check judged not known, kept like `accepted` so an edit moves them (#230). */
  unknown: { start: number; end: number; word: string; lang?: string }[];
  /** Some run answered (a PanGloss with `check` decided words), so an empty share is a real one. */
  answered: boolean;
  /** Everything must be read again (markup changed): coverage is dropped at the next run. */
  all: boolean;
  /** The text held language markup when it was last read: a deletion may then have removed some. */
  hasMarkup: boolean;
  /** An edit moved or dropped verdicts since they were last shown. */
  changed: boolean;
}

/**
 * The languages a span's checks and suggestions are asked for: its declared languages in priority order (O24),
 * leaving out one nothing can answer for. The word's own language (its grammar) always stays; any other needs an
 * installed dictionary and a PanGloss that takes dictionaries. When fewer than two remain, the word's own language
 * alone. `check` and `suggest` both go through this, so they cannot disagree about the set.
 */
export function orderedLanguages(
  project: string,
  lang: string,
  languages: readonly string[],
  sourceOf: (project: string, lang: string | undefined, hasGrammar: boolean) => SpellSource,
  capable: boolean,
): string[] {
  const kept = languages.filter(
    (l) => l === lang || (capable && sourceOf(project, l, false) === "dictionary"),
  );
  return kept.length > 1 ? kept : [lang];
}

/** Whether `word` is on a list (NFC, as written or lower-cased: ignoring "kitabu" covers "Kitabu"): one rule for the check and for `dropWords`. */
const onList = (list: ReadonlySet<string>, word: string): boolean => {
  const w = word.normalize("NFC");
  return list.has(w) || list.has(w.toLowerCase());
};

/**
 * Everything about spell checking that does not need `vscode`: one `LatestOnly` per document (debounce, a new
 * edit aborts the run in flight), the off switch, the "PanGloss lacks check" state kept per project, and the
 * lazy `suggest` for a quick fix. Refreshes go through the same runners, so they cannot race an edit.
 */
export class SpellController<D extends SpellDoc> {
  readonly #deps: SpellControllerDeps<D>;
  readonly #runners = new Map<string, LatestOnly>();
  readonly #found = new Map<string, SpellFinding[]>();
  // Per document with a `visible` dep: what is already checked (#103), moved along with each edit.
  readonly #checked = new Map<string, Checked>();
  // Per project: true when its loaded PanGloss lacks `check`. Decided only by an engine's answer.
  readonly #lacksCheck = new Map<string, boolean>();
  // Lines already written, so a persistent condition is logged once, not per keystroke. Cleared by a clean run.
  readonly #logged = new Set<string>();
  // Per document while batches run: words checked and an estimate of all of them.
  readonly #progresses = new Map<string, { done: number; total: number }>();
  readonly #outcomes = new Map<string, SpellOutcome>();

  /** How the latest finished run of a document went; undefined before any run, or for a document not checked. */
  outcomeOf(key: string): SpellOutcome | undefined {
    return this.#outcomes.get(key);
  }

  /** While a document's batches run: the words checked and an estimate of all its words; undefined when idle or done. */
  progressOf(key: string): { done: number; total: number } | undefined {
    return this.#progresses.get(key);
  }

  #setOutcome(key: string, o: SpellOutcome | undefined): void {
    if (this.#outcomes.get(key) === o) return;
    if (o) this.#outcomes.set(key, o);
    else this.#outcomes.delete(key);
    this.#deps.outcomeChanged?.(key);
  }

  constructor(deps: SpellControllerDeps<D>) {
    this.#deps = deps;
  }

  // Source notes (no source, dictionary support missing) are said once per session, not again after a clean run.
  readonly #sourceNotes = new Set<string>();

  #sourceNote(line: string): void {
    if (this.#sourceNotes.has(line)) return;
    this.#sourceNotes.add(line);
    this.#deps.log(line);
  }

  // Whether the guess banner was shown for the current guessing state.
  #bannerShown = false;

  #guessBanner(): void {
    const guessing = this.#deps.guessing?.() === true;
    if (!guessing) {
      this.#bannerShown = false;
      return;
    }
    if (this.#bannerShown) return;
    this.#bannerShown = true;
    this.#deps.banner?.(
      "Vern spell: this project guesses roots (vern.pangloss.guess is on), so a word PanGloss can guess a root for is accepted and spelling findings are fewer than with guessing off.",
    );
  }

  #logOnce(line: string): void {
    if (this.#logged.has(line)) return;
    this.#logged.add(line);
    this.#deps.log(line);
  }

  findings(key: string): readonly SpellFinding[] {
    return this.#found.get(key) ?? [];
  }

  /**
   * Check `doc` after the debounce (or `delayMs`). A document that is not eligible is cleared and gets no runner.
   * `edits` are the changes since the last call: the verdicts and checked ranges move with them, and only the
   * changed text and what is newly visible is read again.
   */
  schedule(doc: D, delayMs?: number, edits?: readonly TextEdit[]): void {
    if (!this.#deps.settings().enabled || !this.#deps.eligible(doc)) {
      this.close(doc);
      this.#deps.clear(doc);
      this.#deps.accepted?.(doc, undefined);
      return;
    }
    // An edit ends the suggests asked for the old text: serve cancels them (#447). A scroll or an open (no edits)
    // leaves them running; a refresh cancels them itself.
    if (edits?.length) this.#cancelSuggests(doc.key);
    if (edits?.length) this.#applyEdits(doc, edits);
    const r = this.#runners.get(doc.key) ?? new LatestOnly(this.#deps.settings().debounceMs);
    this.#runners.set(doc.key, r);
    // The active editor's document counts as running from the moment it is asked, so a background tab asked
    // a moment earlier still waits for it.
    if (this.#deps.isActive?.(doc) === true) this.#activeRuns.add(doc.key);
    r.run((signal) => this.#check(doc, signal), delayMs);
  }

  /** Recheck every document now, through the runners (an edit during it replaces it). */
  refresh(docs: readonly D[]): void {
    for (const d of docs) {
      // Whatever changed (engine, grammar, lists, settings) can change any earlier verdict.
      this.#checked.delete(d.key);
      this.#cancelSuggests(d.key);
      this.schedule(d, 0);
    }
  }

  /**
   * Words were put on an ignore or word list: a list only removes findings, so drop the findings (and the not-known
   * count) of those words in `lang` that are already held and publish, with no new `check`. A document whose run is in
   * flight may hold an older list in that run, so it is rechecked instead.
   */
  dropWords(docs: readonly D[], lang: string | undefined, words: readonly string[]): void {
    const set = new Set(words.map((w) => w.normalize("NFC")));
    const listed = (f: { word: string; lang?: string | undefined }) => {
      if ((f.lang ?? "") !== (lang ?? "")) return false;
      return onList(set, f.word);
    };
    for (const d of docs) {
      const c = this.#checked.get(d.key);
      if (this.#inRun.has(d.key) || !c) {
        this.refresh([d]);
        continue;
      }
      const findings = c.findings.filter((f) => !listed(f));
      const unknown = c.unknown.filter((u) => !listed(u));
      const changed = findings.length !== c.findings.length || unknown.length !== c.unknown.length;
      c.findings = findings;
      c.unknown = unknown;
      if (!changed) continue;
      this.#publish(d, findings);
      this.#deps.accepted?.(d, this.#shareOf(d, c));
    }
  }

  /** Keys of the documents whose check run is in progress (a run holds the lists it read at its start). */
  readonly #inRun = new Set<string>();

  /** Forget a closed document. */
  close(doc: D): void {
    this.forget(doc.key);
  }

  // Per document, the suggest requests a quick-fix menu has in flight.
  readonly #suggesting = new Map<string, Set<AbortController>>();

  #cancelSuggests(key: string): void {
    for (const k of this.#finished) if (k.startsWith(`${key}\0`)) this.#finished.delete(k);
    const open = this.#suggesting.get(key);
    if (!open) return;
    this.#suggesting.delete(key);
    for (const c of open) c.abort();
  }

  /** Forget a document by key (closed, deleted or renamed away): its pending run is cancelled and a late result is dropped. */
  forget(key: string): void {
    this.#cancelSuggests(key);
    this.#runners.get(key)?.cancel();
    this.#runners.delete(key);
    this.#activeRuns.delete(key);
    this.#inRun.delete(key);
    this.#found.delete(key);
    this.#checked.delete(key);
    this.#progresses.delete(key);
    this.#setOutcome(key, undefined);
  }

  #applyEdits(doc: D, edits: readonly TextEdit[]): void {
    const c = this.#checked.get(doc.key);
    if (!c) return;
    for (const e of sequential(edits)) {
      // A deletion may have removed markup the new text no longer shows: with markup in the text, reread all.
      if (this.#deps.markup?.(doc, e) || (c.hasMarkup && e.oldLength > 0)) c.all = true;
      c.changed = true;
      c.accepted = applyEditToItems(c.accepted, e);
      c.unknown = applyEditToItems(c.unknown, e);
      c.covered = applyEditToSpans(c.covered, e);
      c.dirty = applyEditToSpans(c.dirty, e);
      c.words = applyEditToItems(c.words, e);
      c.findings = applyEditToItems(c.findings, e);
      // A deletion leaves no new text, but the words around it are joined or cut: one character stands for it.
      c.dirty = mergeSpans([...c.dirty, [e.start, e.start + Math.max(1, e.newLength)]]);
    }
  }

  /** The debounce setting changed: runners keep their delay, so drop them (in-flight runs are aborted). */
  resetRunners(): void {
    for (const r of this.#runners.values()) r.cancel();
    this.#runners.clear();
  }

  dispose(): void {
    this.resetRunners();
  }

  /**
   * The next batch to check, or undefined when the whole document is covered: the edited lines and what is in view
   * first (so squiggles appear at once), then the rest of the document in order. A batch is whole lines, about
   * `WHOLE_READ_CHUNK` characters.
   */
  #nextBatch(doc: D, c: Checked, length: number): { spans: Span[]; inView: boolean } | undefined {
    const align = (r: Span): Span => this.#deps.align?.(doc, r) ?? r;
    const dirty = mergeSpans(c.dirty.map(align));
    // The edited lines are read again whole: what was found there is stale, and so is the coverage.
    if (dirty.length > 0) {
      c.covered = subtractSpans(c.covered, dirty);
      c.words = c.words.filter((w) => !overlaps(dirty, w));
      c.findings = c.findings.filter((f) => !overlaps(dirty, f));
      c.accepted = c.accepted.filter((a) => !overlaps(dirty, a));
      c.unknown = c.unknown.filter((a) => !overlaps(dirty, a));
    }
    c.dirty = dirty;
    const visible = (this.#deps.visible?.(doc) ?? []).map(align);
    const first = mergeSpans([...dirty, ...subtractSpans(visible, c.covered)]);
    const spans = first.length > 0 ? first : subtractSpans([[0, length]], c.covered);
    const batch: Span[] = [];
    let room = WHOLE_READ_CHUNK;
    for (const r of spans) {
      for (const piece of this.#chunks(doc, r)) {
        if (batch.length > 0 && piece[1] - piece[0] > room)
          return { spans: batch, inView: first.length > 0 };
        batch.push(piece);
        room -= piece[1] - piece[0];
        if (room <= 0) return { spans: batch, inView: first.length > 0 };
      }
    }
    return batch.length > 0 ? { spans: batch, inView: first.length > 0 } : undefined;
  }

  /** Words checked so far and an estimate of all of them (words per covered character times the document's length). */
  #progress(doc: D, c: Checked, length: number): { done: number; total: number } {
    const done = c.words.length;
    const coveredChars = c.covered.reduce((n, [a, b]) => n + (b - a), 0);
    const rest = Math.max(0, length - coveredChars);
    const total = coveredChars > 0 ? done + Math.round((done / coveredChars) * rest) : done;
    return { done, total: Math.max(done, total) };
  }

  #setProgress(doc: D, p: { done: number; total: number } | undefined): void {
    const had = this.#progresses.get(doc.key);
    if (!p && !had) return;
    if (p) this.#progresses.set(doc.key, p);
    else this.#progresses.delete(doc.key);
    this.#deps.outcomeChanged?.(doc.key);
  }

  /** Between batches the event loop gets a turn, so hover, typing and other documents are not starved. */
  async #yield(doc: D, signal: AbortSignal): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await this.#waitForActive(doc, signal);
  }

  /**
   * A document in the background waits while the active editor's document is being checked: its batches go first,
   * so what the person is reading is never queued behind other tabs.
   */
  async #waitForActive(doc: D, signal: AbortSignal): Promise<void> {
    while (
      this.#activeRuns.size > 0 &&
      !this.#activeRuns.has(doc.key) &&
      !signal.aborted &&
      this.#runners.has(doc.key)
    )
      await new Promise((resolve) => setTimeout(resolve, BACKGROUND_WAIT_MS));
  }

  /** Keys of the documents in the active editor whose run is in progress. */
  readonly #activeRuns = new Set<string>();

  /** `r` in pieces of whole lines of about `WHOLE_READ_CHUNK` characters; each piece starts where the last ended. */
  #chunks(doc: D, r: Span): Span[] {
    const out: Span[] = [];
    let at = r[0];
    while (at < r[1]) {
      const to = Math.min(r[1], at + WHOLE_READ_CHUNK);
      const end = Math.min(r[1], this.#deps.align?.(doc, [at, to])[1] ?? to);
      const next = end > at ? end : to;
      out.push([at, next]);
      at = next;
    }
    return out;
  }

  /** The accepted share of what `c` holds, or undefined while nothing was decided. */
  #shareOf(doc: D, c: Checked): AcceptedShare | undefined {
    if (!c.answered || c.words.length === 0) return undefined;
    const length = this.#deps.length?.(doc);
    const whole =
      length !== undefined &&
      (length === 0 ||
        (c.covered.length === 1 && c.covered[0]?.[0] === 0 && c.covered[0]?.[1] === length));
    const per = new Map<string, { chars: number; words: number }>();
    for (const a of c.accepted) {
      const e = per.get(a.language) ?? { chars: 0, words: 0 };
      e.chars += a.chars;
      e.words += 1;
      per.set(a.language, e);
    }
    return {
      counts: [...per].map(([language, e]) => ({ language, ...e })),
      unknown: c.unknown.length,
      complete: whole && (this.#deps.covers?.(doc) ?? true),
    };
  }

  async #check(doc: D, signal: AbortSignal): Promise<void> {
    this.#inRun.add(doc.key);
    try {
      await this.#checkRun(doc, signal);
    } finally {
      // An aborted run is followed by the run that aborted it, which asks again.
      if (!signal.aborted) {
        this.#inRun.delete(doc.key);
        this.#activeRuns.delete(doc.key);
        this.#deps.settled?.(doc);
      }
    }
  }

  async #checkRun(doc: D, signal: AbortSignal): Promise<void> {
    const version = doc.version;
    this.#guessBanner();
    if (this.#deps.visible === undefined) {
      // No ranges: the whole document is read and checked as one batch, every time.
      const r = await this.#batch(doc, undefined, undefined, signal, version);
      if (r) this.#setOutcome(doc.key, r.issue ?? (r.words === 0 ? "no-words" : "on"));
      return;
    }
    let c = this.#checked.get(doc.key);
    if (!c) {
      c = {
        covered: [],
        dirty: [],
        words: [],
        findings: [],
        accepted: [],
        unknown: [],
        answered: false,
        all: false,
        hasMarkup: false,
        changed: false,
      };
      this.#checked.set(doc.key, c);
    }
    const length = this.#deps.length?.(doc);
    if (length === undefined) return;
    if (c.all) {
      // Markup changed: no earlier verdict stays. What is in view is checked first, then the rest; an edit meanwhile
      // continues from what is covered by then.
      c.covered = [];
      c.dirty = [];
      c.words = [];
      c.findings = [];
      c.accepted = [];
      c.unknown = [];
      c.answered = false;
      c.all = false;
    }
    await this.#waitForActive(doc, signal);
    if (signal.aborted) return;
    let issue: SpellOutcome | undefined;
    let ran = false;
    let lastShown = 0;
    for (;;) {
      const next = this.#nextBatch(doc, c, length);
      if (!next) break;
      const { spans: batch, inView } = next;
      // The edited and visible lines of the active editor are what the person is looking at: they go in the
      // interactive lane, unless a paste or a huge window makes the batch large (#437).
      const interactive =
        inView &&
        this.#activeRuns.has(doc.key) &&
        batch.reduce((n, [a, b]) => n + (b - a), 0) <= INTERACTIVE_VIEW_CHARS;
      const r = await this.#batch(doc, c, batch, signal, version, interactive);
      if (!r) return;
      issue ??= r.issue;
      const more = c.covered.reduce((n, [a, b]) => n + (b - a), 0) < length;
      // The first batch (what is in view) is shown at once, later ones at most every `PUBLISH_EVERY_MS` and at the end:
      // every publish hands the host all the findings, so a long document would cost batches times findings.
      if (!ran || !more || Date.now() - lastShown >= PUBLISH_EVERY_MS) {
        c.changed = false;
        lastShown = Date.now();
        this.#publish(doc, c.findings);
        this.#deps.accepted?.(doc, this.#shareOf(doc, c));
      }
      ran = true;
      this.#setProgress(doc, more ? this.#progress(doc, c, length) : undefined);
      this.#setOutcome(doc.key, issue ?? (c.words.length === 0 ? "no-words" : "on"));
      if (!more) break;
      await this.#yield(doc, signal);
      if (signal.aborted || !this.#runners.has(doc.key)) return;
    }
    this.#setProgress(doc, undefined);
    if (!ran && c.changed) {
      // Everything was settled by an earlier run; what an edit dropped is shown again.
      c.changed = false;
      this.#publish(doc, c.findings);
      this.#deps.accepted?.(doc, this.#shareOf(doc, c));
    }
  }

  /**
   * Read and check the words of `need` (the whole document when absent) and fold the answer into `c`. Undefined when
   * a newer edit, a cancel or a close superseded the batch (nothing is kept); else how many words it read and the
   * first problem with the engine, if any.
   */
  async #batch(
    doc: D,
    c: Checked | undefined,
    need: Span[] | undefined,
    signal: AbortSignal,
    version: number,
    interactive = false,
  ): Promise<{ words: number; issue?: SpellOutcome } | undefined> {
    const words: RoutedWord[] = [];
    // The shared pre-screen (#234): a token with no letter in its language's script (English or code in a Tamil
    // document, numbers, punctuation) is not asked of PanGloss, so it costs no screen time and is no finding.
    const scripts = new Map<string, string[]>();
    const vernacular = (w: RoutedWord): boolean => {
      const tags = w.languages ?? (w.lang ? [w.lang] : []);
      const key = tags.join("\u0001");
      let of = scripts.get(key);
      if (!of) {
        of = scriptsOfTags(tags);
        scripts.set(key, of);
      }
      return passesPrescreen(w.text, of);
    };
    if (need) {
      for (const r of need) {
        const got = await this.#deps.words(doc, signal, r);
        if (signal.aborted) return undefined;
        // A word cut by the range's edge belongs to the range that holds its start.
        for (const w of got) if (w.start >= r[0] && vernacular(w)) words.push(w);
      }
    } else words.push(...(await this.#deps.words(doc, signal)).filter(vernacular));
    if (signal.aborted || !this.#runners.has(doc.key)) return undefined;
    const engines = new Map<string, SpellEngine>();
    for (const p of new Set(words.map((w) => w.project))) {
      const s = await this.#deps.spellOf(p);
      if (s) engines.set(p, s);
    }
    let issue: SpellOutcome | undefined = [...new Set(words.map((w) => w.project))].some(
      (p) => !engines.has(p),
    )
      ? "engine-unavailable"
      : undefined;
    const flag = words.some((w) => w.dictionary) ? await this.#deps.dictionaryFlag?.() : false;
    if (signal.aborted) return undefined;
    const sourceOf = this.#deps.sourceOf;
    // The same filtered ordered set `suggest` is asked for (#180): a language with no usable source is not sent.
    const checkable = this.#bySource(words, engines, flag === true).map((w) => {
      if (!sourceOf || !w.lang || !w.languages || w.languages.length < 2) return w;
      const capable = engines.get(w.project)?.dictionariesAvailable === true || flag === true;
      const { languages: _all, ...rest } = w;
      const kept = orderedLanguages(w.project, w.lang, w.languages, sourceOf, capable);
      return kept && kept.length > 1 ? { ...rest, languages: kept } : rest;
    });
    const seen = new Map<string, boolean>();
    const accepted = new Map<string, { chars: number; words: number }>();
    const acceptedWords: Checked["accepted"] = [];
    const unknownWords: Checked["unknown"] = [];
    // The ignore list is applied after the verdict, so the same verdicts serve a changed list.
    const lists = new Map<string, ReadonlySet<string>>();
    for (const lang of new Set(checkable.map((w) => w.lang ?? ""))) {
      lists.set(lang, await this.#deps.ignored(doc, lang === "" ? undefined : lang));
      if (signal.aborted) return undefined;
    }
    const result = await findMisspellings(checkable, (p) => engines.get(p), {
      signal,
      lane: interactive ? "interactive" : "background",
      severity: this.#deps.settings().severity,
      // Follows the check's casePolicy (written-then-lower): ignoring "kitabu" covers "Kitabu".
      ignored: (lang, word) => {
        const l = lists.get(lang ?? "");
        return l !== undefined && onList(l, word);
      },
      log: (line) => this.#logOnce(line),
      onAccepted: (w, v) => {
        const language = v.language ?? w.lang ?? w.languages?.[0];
        if (!language) return;
        const e = accepted.get(language) ?? { chars: 0, words: 0 };
        e.chars += wordCharacters(w.text);
        e.words += 1;
        accepted.set(language, e);
        acceptedWords.push({ start: w.start, end: w.end, language, chars: wordCharacters(w.text) });
      },
      onUnknown: (w) =>
        unknownWords.push({
          start: w.start,
          end: w.end,
          word: w.text,
          ...(w.lang !== undefined ? { lang: w.lang } : {}),
        }),
      onUnavailable: (p) => seen.set(p, true),
      // One language group lacking `check` outweighs another that answered: unavailable wins.
      onAvailable: (p) => {
        if (!seen.has(p)) seen.set(p, false);
      },
    });
    // A cancelled run, or a document that changed meanwhile, leaves things for the newer run to settle.
    if (!result || signal.aborted || doc.version !== version || !this.#runners.has(doc.key))
      return undefined;
    for (const [p, lacks] of seen) {
      // The note is written when a project turns unavailable, once, and again only after it was available.
      if (lacks && this.#lacksCheck.get(p) !== true)
        this.#deps.log(
          `Vern spell: not available for ${p}: this PanGloss's serve lacks the check op (needs a newer pin).`,
        );
      this.#lacksCheck.set(p, lacks);
    }
    if (seen.size > 0 && ![...seen.values()].includes(true)) this.#logged.clear();
    if ([...seen.values()].includes(true)) issue = "no-check";
    // A PanGloss without `check` accepted nothing because it answered nothing: no share, not an empty one.
    // A document with no words has no share either, so nothing is assumed for it.
    const decided = checkable.length > 0 && [...seen.values()].includes(false);
    if (c && need) {
      c.covered = mergeSpans([...c.covered, ...need]);
      c.words = [...c.words, ...words.map((w) => ({ start: w.start, end: w.end }))];
      c.findings = [...c.findings, ...result].sort((p, q) => p.start - q.start);
      c.accepted = [...c.accepted, ...acceptedWords];
      c.unknown = [...c.unknown, ...unknownWords];
      if (decided) c.answered = true;
      c.dirty = subtractSpans(c.dirty, need);
      // Shown by the caller, which throttles the background batches.
      c.changed = true;
      c.hasMarkup = this.#deps.hasMarkup?.(doc) ?? false;
      return { words: words.length, ...(issue ? { issue } : {}) };
    }
    this.#publish(doc, result);
    this.#deps.accepted?.(
      doc,
      decided
        ? {
            counts: [...accepted].map(([language, e]) => ({ language, ...e })),
            unknown: unknownWords.length,
            complete: this.#deps.covers?.(doc) ?? true,
          }
        : undefined,
    );
    return { words: words.length, ...(issue ? { issue } : {}) };
  }

  #publish(doc: D, findings: readonly SpellFinding[]): void {
    this.#found.set(doc.key, [...findings]);
    this.#deps.publish(doc, findings);
  }

  /**
   * One source per language: grammar words go on; `off` and sourceless languages are dropped, and so are dictionary
   * languages while the loaded PanGloss cannot take dictionaries (#914). A word with `dictionary` set has no grammar
   * (owner 2026-12-09 Q4): an installed dictionary checks it, a pinned one not yet installed is offered once. Each
   * drop is one quiet line.
   */
  #bySource(
    words: readonly RoutedWord[],
    engines: ReadonlyMap<string, SpellEngine>,
    flag: boolean,
  ): RoutedWord[] {
    const sourceOf = this.#deps.sourceOf;
    if (!sourceOf) return [...words];
    return words.filter((w) => {
      const src = sourceOf(w.project, w.lang, w.dictionary !== true);
      const lang = w.lang ?? "the session language";
      if (src === "grammar") return true;
      if (src === "off") return false;
      const capable = engines.get(w.project)?.dictionariesAvailable === true || flag;
      if (w.dictionary && !capable) {
        // Dormant until PanGloss takes dictionaries: nothing is checked and nothing is offered for download.
        this.#sourceNote(
          `Vern spell: ${lang} uses a dictionary, but this PanGloss does not advertise dictionary support (needs PanGloss #914); not checked.`,
        );
        return false;
      }
      if (src === "unchecked") {
        if (w.dictionary && w.lang && this.#deps.offerDictionary?.(w.lang)) return false;
        this.#sourceNote(
          `Vern spell: ${lang} has no spelling source (no grammar, no dictionary installed); not checked.`,
        );
        return false;
      }
      if (engines.get(w.project)?.dictionariesAvailable === true) return true;
      this.#sourceNote(
        `Vern spell: ${lang} uses a dictionary, but this PanGloss does not advertise dictionary support (needs PanGloss #914); not checked.`,
      );
      return false;
    });
  }

  /**
   * The finding that fills `[start, end)` exactly, whatever the text there reads (#472). A word with markup inside it
   * (an entity, an emphasis, a character marker) reads differently in the file than as the word, so `fixesFor` does not
   * match it; the menu still offers what changes no text.
   */
  findingAt(doc: D, start: number, end: number): SpellFinding | undefined {
    return this.#found.get(doc.key)?.find((x) => x.start === start && x.end === end);
  }

  /**
   * The finding at `start` (the text is `word`) with its menu: Fix to... (at most 5), Add stem... (at most 3),
   * `other` (the form), `edit` (the roots file). This is the only place `suggest` and `stems` are asked, together
   * under one deadline, and not for a wrong-script word, whose fix came with the verdict. The Added stem entries
   * are only for a word the grammar rejects (`notRecognized`), never a dictionary's or an incomplete one; a
   * PanGloss without `stems` gives none, quietly. Matches on position and text, so a diagnostic left over from
   * before an edit cannot reach another word's project.
   */
  async fixesFor(
    doc: D,
    start: number,
    word: string,
    signal?: AbortSignal,
  ): Promise<
    | {
        finding: SpellFinding;
        fixes: QuickFix[];
        stems: StemOption[];
        other: boolean;
        edit: boolean;
        /** PanGloss sent a first answer and is still looking; `answered` says when the rest is in (#447). */
        stillLooking?: true;
      }
    | undefined
  > {
    const f = this.#found.get(doc.key)?.find((x) => x.start === start && x.word === word);
    if (!f) return undefined;
    const none = { stems: [], other: false, edit: false };
    if (f.category === "wrongScript") {
      const fix = scriptQuickFix(f);
      return { finding: f, fixes: fix ? [fix] : [], ...none };
    }
    // Registered before the first await, so an edit during it also cancels this ask.
    const own = new AbortController();
    const open = this.#suggesting.get(doc.key) ?? new Set<AbortController>();
    this.#suggesting.set(doc.key, open);
    open.add(own);
    const onOuter = () => own.abort();
    if (signal?.aborted) own.abort();
    else signal?.addEventListener("abort", onOuter, { once: true });
    // The menu's own token ends with the menu; a request still looking after the menu answered goes on until it
    // finishes or an edit cancels it, so `own` is released only then.
    let rest: Promise<unknown> | undefined;
    const release = () => {
      open.delete(own);
      if (open.size === 0 && this.#suggesting.get(doc.key) === open)
        this.#suggesting.delete(doc.key);
    };
    try {
      const spell = await this.#deps.spellOf(f.project);
      if (!spell) return { finding: f, fixes: [], ...none };
      const key = this.#askKey(doc, start, word);
      const r = await this.#fixesOf(
        doc,
        f,
        word,
        spell,
        own.signal,
        none,
        !this.#finished.has(key),
        (p) => {
          rest = p;
          void p.then(() => {
            if (!own.signal.aborted) this.#finished.add(key);
          });
          this.#answering.set(this.#askKey(doc, start, word), p);
          void p.finally(() => {
            if (this.#answering.get(this.#askKey(doc, start, word)) === p)
              this.#answering.delete(this.#askKey(doc, start, word));
          });
        },
      );
      return r;
    } finally {
      signal?.removeEventListener("abort", onOuter);
      if (rest) void rest.finally(release);
      else release();
    }
  }

  // The final answers still on their way after a first answer was shown, by document, place and word.
  readonly #answering = new Map<string, Promise<unknown>>();
  // Words whose final answer came after a first answer was shown: asked again without a first answer, so the entry
  // does not come back for a word PanGloss gave up on (the final of a stopped search is not kept by PanGloss).
  readonly #finished = new Set<string>();

  #askKey(doc: D, start: number, word: string): string {
    return `${doc.key}\0${start}\0${word}`;
  }

  /**
   * Resolves when PanGloss's final answer for this word is in (or the ask was cancelled), at once when none is
   * on its way. The "Still looking..." entry waits on it, then opens the menu again: PanGloss may keep a finished
   * answer (it does not for one that stopped at its deadline); the second ask is made without a first answer, so it ends in
   * the final one and the entry is not shown again.
   */
  answered(doc: D, start: number, word: string): Promise<void> {
    return (this.#answering.get(this.#askKey(doc, start, word)) ?? Promise.resolve()).then(
      () => undefined,
      () => undefined,
    );
  }

  async #fixesOf(
    doc: D,
    f: SpellFinding,
    word: string,
    spell: SpellEngine,
    signal: AbortSignal,
    none: { stems: StemOption[]; other: boolean; edit: boolean },
    staged: boolean,
    keep: (rest: Promise<unknown>) => void,
  ) {
    const port = f.category === "notRecognized" ? this.#deps.addedStems : undefined;
    // The stems are asked first: the serve answers in order, and a slow suggest ahead of them (10 to 19 s on a Tamil
    // word while the workspace is scanned) outlasts the 20 s VS Code gives a menu, whose cancel drops the stems too.
    const stemsAsk = port ? spell.stemChoices(word, signal) : Promise.resolve(undefined);
    // PanGloss may send a first answer before the final one (#447): the menu cannot be updated once it is open, so it
    // is shown with the first answer and a "Still looking..." entry, and the final answer is waited for in the background.
    let firstIn: (l: SuggestLookup) => void = () => {};
    const first = new Promise<SuggestLookup>((r) => {
      firstIn = r;
    });
    const final = spell.suggestions(
      word,
      signal,
      await this.#suggestLanguages(f, spell),
      staged
        ? (partial) => {
            if (!signal.aborted) firstIn(partial);
          }
        : undefined,
    );
    const raced = await Promise.race([final, first]);
    // An ask ended meanwhile (an edit, a cancel, a close) shows nothing, whichever answer won the race.
    const lookup: SuggestLookup = signal.aborted ? { kind: "stopped" } : raced;
    const stems = await stemsAsk;
    const stillLooking = lookup.kind === "ok" && lookup.stillLooking === true;
    if (stillLooking) keep(final);
    // An ask the person ended (a keystroke, a closed document) is not a failure and is not logged.
    if (lookup.kind === "stopped") return { finding: f, fixes: [], ...none };
    const fixes = quickFixes(lookup, word, (line) => this.#logOnce(line)).slice(0, MAX_FIXES);
    if (lookup.kind === "error" && lookup.error.code === "bad_request") {
      const line = `Vern spell: PanGloss refused the suggest request: ${lookup.error.message}`;
      // One warning per distinct message; the log keeps each distinct line once.
      if (!this.#logged.has(line)) this.#deps.suggestRefused?.(line);
      this.#logOnce(line);
    }
    const more = stillLooking ? { stillLooking: true as const } : {};
    if (!port) return { finding: f, fixes, ...none, ...more };
    if (stems?.kind === "error")
      this.#logOnce(`Vern spell: stem proposals failed: ${stems.error.message}`);
    if (stems?.kind === "ok") this.#remember(f.project, stems.choices);
    const options =
      stems?.kind === "ok"
        ? stems.choices
            .flatMap((c) => c.classes.map((k) => this.#stemOption(c, k, word)))
            .slice(0, MAX_STEMS)
        : [];
    return {
      finding: f,
      fixes,
      stems: options,
      other: true,
      edit: true,
      ...more,
    };
  }

  /**
   * The languages `suggest` is asked for: the span's declared languages in priority order (O24), so the groups of
   * suggestions come in that order. A language is left out when nothing can answer for it: its grammar is the
   * word's own language, any other needs an installed dictionary and a PanGloss that takes dictionaries.
   */
  async #suggestLanguages(f: SpellFinding, spell: SpellEngine): Promise<string[] | undefined> {
    const sourceOf = this.#deps.sourceOf;
    if (!f.lang || !f.languages || f.languages.length < 2 || !sourceOf)
      return f.lang ? [f.lang] : undefined;
    const capable = spell.dictionariesAvailable || (await this.#deps.dictionaryFlag?.()) === true;
    return orderedLanguages(f.project, f.lang, f.languages, sourceOf, capable);
  }

  // Per project, the classes (and which are names') PanGloss has proposed: the grammar's own, for the Other... picker.
  readonly #seen = new Map<
    string,
    { classes: Map<string, ClassSignature>; info: Record<string, ClassInfo>; proper: Set<string> }
  >();

  #remember(project: string, choices: readonly StemChoice[]): void {
    const seen = this.#seen.get(project) ?? { classes: new Map(), info: {}, proper: new Set() };
    this.#seen.set(project, seen);
    for (const c of choices) {
      for (const k of c.classes) seen.classes.set(k.id, k);
      Object.assign(seen.info, c.info);
      for (const id of c.properNoun ?? []) seen.proper.add(id);
    }
  }

  /**
   * The classes the Other... form offers: the grammar's (from the stems choices seen, checked) first, then the
   * project's parts of speech the grammar did not show (not yet checked against the grammar).
   */
  #classChoices(project: string, port: AddedStemsPort): ClassChoice[] {
    const seen = this.#seen.get(project);
    const grammar = classPickerFromCatalog([...(seen?.classes.values() ?? [])], seen?.info);
    const have = new Set(grammar.map((g) => g.signature.pos?.id));
    return [...grammar, ...port.classes(project).filter((c) => !have.has(c.signature.pos?.id))];
  }

  /**
   * The picker from the grammar's `inventory` `stemClasses`: ranked by `entryCount` (most entries first, then by
   * label), labelled from pos and features, never an id. The project's parts of speech are left out. The names among
   * them are remembered for the gloss.
   */
  #rankedClasses(project: string, classes: readonly StemClassEntry[]): ClassChoice[] {
    const seen = this.#seen.get(project) ?? {
      classes: new Map(),
      info: {} as Record<string, ClassInfo>,
      proper: new Set<string>(),
    };
    this.#seen.set(project, seen);
    for (const c of classes) {
      if (c.properNoun) seen.proper.add(c.id);
      seen.info[c.id] = c.info;
    }
    // An explicit pick: `properNoun` is not part of the signature and must not reach the saved roots file.
    const signatures = classes.map(
      ({ id, pos, features, mpr, canonicalEncoding, entryCount }): ClassSignature => ({
        id,
        pos,
        features,
        mpr,
        canonicalEncoding,
        entryCount,
      }),
    );
    return classPickerFromCatalog(signatures, seen.info).sort(
      (a, b) =>
        b.entryCount - a.entryCount ||
        a.label.localeCompare(b.label) ||
        (a.signature.id < b.signature.id ? -1 : 1),
    );
  }

  /** One menu option for a stem in one of its ranked classes. */
  #stemOption(c: StemChoice, cls: ClassSignature, word: string): StemOption {
    return {
      title: addStemTitle(c.stem, classLabel(cls, c.info), word),
      stem: c.stem,
      class: cls,
      gloss: glossOf(c.stem, c.properNoun?.includes(cls.id) === true),
    };
  }

  /** Saves a proposed Added stem for a finding. The host rechecks the documents once it is written. */
  addStem(project: string, o: StemOption): Promise<Result<{ added: boolean; notice?: string }>> {
    const port = this.#deps.addedStems;
    if (!port)
      return Promise.resolve({
        ok: false,
        error: { code: "no_roots", message: "this host keeps no Added stems" },
      });
    return port.add(project, { stem: o.stem, gloss: o.gloss, class: o.class });
  }

  /** Opens the grammar's roots file (Edit added words...). */
  editAdded(project: string): Promise<boolean> {
    return this.#deps.addedStems?.edit(project) ?? Promise.resolve(false);
  }

  #previewRun: AbortController | undefined;

  /**
   * The live preview of the "Other..." form: does the word parse with this stem in this class? A newer call
   * supersedes the one in flight (undefined). Where PanGloss lacks `stems` the answer is `unchecked`, which may
   * be saved; where it answers "no", or stops at its deadline, the save is refused.
   */
  async previewStem(
    project: string,
    word: string,
    stem: string,
    cls: ClassSignature,
    debounce = true,
  ): Promise<StemNote | undefined> {
    this.#previewRun?.abort();
    const mine = new AbortController();
    this.#previewRun = mine;
    if (stem.trim() === "") return { kind: "refused", message: "A stem is needed." };
    const wait = debounce ? (this.#deps.previewDebounceMs ?? 200) : 0;
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    if (mine.signal.aborted) return undefined;
    const spell = await this.#deps.spellOf(project);
    const unchecked = (why: string): StemNote => ({
      kind: "unchecked",
      message: `${why}: ${UNCHECKED_NOTE}.`,
    });
    if (!spell) return unchecked("No engine");
    const r = await spell.stemPreview(word, stem.trim().normalize("NFC"), cls, mine.signal);
    if (mine.signal.aborted) return undefined;
    if (!r.ok) {
      if (r.error.code === "cancelled") return undefined;
      if (r.error.code === "stopped")
        return { kind: "stopped", message: `Could not check "${word}" in time; try again.` };
      return unchecked(
        r.error.code === "unsupported_op" ? "This PanGloss cannot preview" : r.error.message,
      );
    }
    if (!r.value.parses)
      return { kind: "refused", message: `"${word}" does not parse with the stem "${stem}".` };
    const text = r.value.parse?.morphemes.join("+");
    return { kind: "parses", message: `"${word}" parses${text ? `: ${text}` : ""}.` };
  }

  /**
   * The "Other..." form: class, stem (prefilled with the word, live preview, refused when it does not parse),
   * optional gloss; then saves. Undefined when the person cancelled.
   */
  async addOther(
    project: string,
    word: string,
    ui: StemFormUi,
  ): Promise<Result<{ added: boolean; notice?: string }> | undefined> {
    const port = this.#deps.addedStems;
    if (!port) return undefined;
    const spell = await this.#deps.spellOf(project);
    const lookup = await spell?.stemClasses();
    let choices: ClassChoice[];
    if (lookup === undefined || lookup.kind === "unavailable")
      choices = this.#classChoices(project, port);
    else if (lookup.kind === "cannotAdd")
      return { ok: false, error: { code: "cannot_add_stems", message: CANNOT_ADD_STEMS } };
    else if (lookup.kind === "stopped")
      return {
        ok: false,
        error: {
          code: "stopped",
          message: "Could not list the grammar's stem classes in time; try again.",
        },
      };
    else if (lookup.kind === "error") return { ok: false, error: lookup.error };
    else if (lookup.classes.length === 0)
      return {
        ok: false,
        error: { code: "no_classes", message: "PanGloss lists no stem classes for this grammar." },
      };
    else choices = this.#rankedClasses(project, lookup.classes);
    const picked = await ui.pickClass(choices);
    if (!picked) return undefined;
    const cls = picked.signature;
    const stem = await ui.askStem({
      value: word,
      validate: (s) => this.previewStem(project, word, s, cls),
    });
    if (stem === undefined || stem.trim() === "") return undefined;
    // The form's own check is not trusted alone: a stem the grammar does not accept for this word is never saved.
    // A preview that stopped is not a "parses": retry, or save nothing.
    let last = await this.previewStem(project, word, stem, cls, false);
    while (last?.kind === "stopped") {
      if (!(await ui.retry(last.message))) return undefined;
      last = await this.previewStem(project, word, stem, cls, false);
    }
    if (last === undefined) return undefined;
    if (last.kind === "refused")
      return { ok: false, error: { code: "no_parse", message: last.message } };
    const proper = this.#seen.get(project)?.proper.has(cls.id) === true;
    const gloss = await ui.askGloss({ value: glossOf(stem, proper) });
    if (gloss === undefined) return undefined;
    const clean = stem.trim().normalize("NFC");
    return port.add(project, {
      stem: clean,
      gloss: glossOf(clean, proper, gloss.trim()),
      class: cls,
    });
  }

  /** Every wrong-script word of the last run with its corrected text: "Fix all wrong-script letters". */
  scriptFixes(doc: D): { start: number; end: number; word: string; replacement: string }[] {
    return this.findings(doc.key).flatMap((f) =>
      f.category === "wrongScript" && f.fix
        ? [{ start: f.start, end: f.end, word: f.word, replacement: f.fix.word }]
        : [],
    );
  }
}
