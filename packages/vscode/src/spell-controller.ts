import {
  type AcceptedCount,
  type AcceptItem,
  type CheckVerdict,
  type ClassChoice,
  type ClassInfo,
  type ClassSignature,
  classPickerFromCatalog,
  classText,
  formatStemParse,
  type Result,
  type RoutedWord,
  type SpellEngine,
  type SpellSource,
  type StemChoice,
  type StemClassEntry,
  type SuggestLookup,
  UNCHECKED_NOTE,
  wordCharacters,
} from "@vern/engine";
import type {
  Block,
  BlockOutline,
  Oversize,
  SlicePriority,
  SliceScheduler,
  TextSource,
} from "@vern/extract";
import { LatestOnly } from "./latest-only.ts";
import {
  type QuickFix,
  quickFixes,
  type SeveritySettings,
  type SpellFinding,
  scriptQuickFix,
  shiftFinding,
  verdictToRawFinding,
} from "./spell-checker.ts";
import { addStemTitle } from "./spell-wording.ts";

/** The most Fix to... entries the menu shows (owner order, 2026-12-09 R4 Q4). */
export const MAX_FIXES = 5;
/** Why the Other... form cannot add a stem: the grammar's `inventory` answers no `stemClasses`. */
export const CANNOT_ADD_STEMS =
  "This grammar cannot hold added stems (PanGloss lists no stem classes for it).";

/** The most Add stem... entries (PanGloss is asked for 3 too). */
export const MAX_STEMS = 3;

/** Large-file degradation thresholds (ADR 0005 §1): above either, only visible blocks are checked by default. */
export const LARGE_FILE_CHARS = 20 * 1024 * 1024;
export const LARGE_FILE_LINES = 300_000;

/** What the Added stem entries need from the host: writing and opening the roots file. */
export interface AddedStemsPort {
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

/** Per-block unrouted metadata returned by routed word reading. */
export interface BlockUnrouted {
  readonly unrouted: number;
  readonly unroutedLanguages: readonly string[];
  readonly noLanguageWords: number;
  readonly dictionaryTags: readonly string[];
}

/** An oversize-block info diagnostic surfaced when `readBlock` skips an oversize block (`checkAnyway: false`). */
export interface OversizeDiagnostic {
  readonly code: string;
  readonly message: string;
  readonly start: number;
  readonly end: number;
}

export type BlockWordsResult =
  | {
      readonly skipped: Oversize;
      readonly diagnostic: OversizeDiagnostic;
    }
  | {
      readonly words: readonly RoutedWord[];
      readonly unrouted: BlockUnrouted;
    };

/** Prepared document outline and block reader for one spell-check run. */
export interface PreparedSpellDoc {
  readonly source: TextSource;
  readonly outline: BlockOutline;
  readonly headText: string;
  /** Signature of routing inputs (catalog, sources, dictionaryFlag); a change drops the document's memo. */
  readonly routingKey: string;
  readonly caretBlocks: readonly number[];
  readonly visibleBlocks: readonly number[];
  readonly hasEditors: boolean;
  readonly isActive: boolean;
  readBlockWords(
    idx: number,
    checkAnyway: boolean,
    signal: AbortSignal,
    priority?: SlicePriority,
  ): Promise<Result<BlockWordsResult> | undefined>;
}

export interface SpellControllerDeps<D extends SpellDoc> {
  settings(): SpellSettings;
  /** Shared extension-host slice scheduler (ADR 0005 §1); falls back to `setTimeout(0)` when omitted in isolated tests. */
  scheduler?: SliceScheduler;
  /** The document is one Vern reads as vernacular, there is a project, and the scheme is checkable. */
  eligible(doc: D): boolean;
  /**
   * Resolves the document's `TextSource`, `BlockOutline`, `headText`, ordered visible/caret blocks, and block reader.
   * Return `{ failed: true }` when language settings or routing failed so `readFailed` surfaces on the status item.
   */
  prepare(doc: D, signal: AbortSignal): Promise<PreparedSpellDoc | { failed: true } | undefined>;
  /** A project's spell engine; may load the project. Undefined when its engine is not available. */
  spellOf(project: string): Promise<SpellEngine | undefined>;
  /** Optional lazy hook run before `suggest` to sync open-document stats; returns a `documentId` or undefined. */
  syncDocument?(project: string, doc: D, signal: AbortSignal): Promise<string | undefined>;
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
  /** The key of the document in the active editor: the files not on screen wait for its check. */
  activeKey?(): string | undefined;
  /** Whether an editor shows the document: what is on screen never waits. */
  isVisible?(doc: D): boolean;
  /** Show the filtered findings (and any oversize info diagnostics) of the latest finished batch/run for the document. */
  publish(
    doc: D,
    findings: readonly SpellFinding[],
    oversize?: readonly OversizeDiagnostic[],
  ): void;
  clear(doc: D): void;
  /**
   * The accepted words of the latest finished run, in word characters per deciding language (the data of the
   * language share, O30), or `undefined` when the run gave none (spell checking off, document skipped).
   */
  accepted?(doc: D, share: AcceptedShare | undefined): void;
  /** The outcome of `key` changed (or was forgotten): ask `outcomeOf`. For the per-document status item. */
  outcomeChanged?(key: string): void;
  /** A run of `doc` ended without being aborted, with or without a result: `doc.version` may be newer than its findings. */
  settled?(doc: D): void;
  /** Called once per open document when it exceeds 20 MB / 300,000 lines and enters visible-only mode. */
  onLargeFile?(doc: D): void;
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

/** Time-slice budget (ms) before yielding to the event loop between reading/checking blocks (ADR 0005 §1). */
export const SLICE_MS = 4;

/** Maximum distinct uncached words batched per background flush, and max blocks per background flush. */
const BACKGROUND_WORD_BATCH = 25;
const BACKGROUND_BLOCK_BATCH = 64;

/**
 * Per-block result stored in the render memo and current document snapshot.
 * All offsets in `rawFindings` and `oversize` are BLOCK-RELATIVE (`offset - block.start`),
 * shifted by `+ block.start` on read without mutating cached objects.
 */
interface BlockResult {
  readonly stamps: Readonly<Record<string, string>>;
  readonly acceptedByLang: readonly AcceptedCount[];
  readonly rawFindings: readonly SpellFinding[];
  readonly unrouted: BlockUnrouted;
  readonly oversize?: OversizeDiagnostic;
  readonly finished: boolean;
  readonly decided: boolean;
  readonly stampable: boolean;
  readonly wordCount: number;
}

interface DocMemo {
  headText: string;
  routingKey: string;
  readonly blocks: Map<string, BlockResult>;
}

interface DocSnapshot<D extends SpellDoc> {
  doc: D;
  /** The document version `outline` was made of. */
  readonly version: number;
  readonly outline: BlockOutline;
  readonly visibleOnly: boolean;
  readonly blocks: (BlockResult | undefined)[];
}

interface PendingBlock {
  readonly idx: number;
  readonly block: Block;
  readonly checkable: RoutedWord[];
  readonly unrouted: BlockUnrouted;
  readonly wordCount: number;
  readonly missingEngine: boolean;
}

const EMPTY_UNROUTED: BlockUnrouted = {
  unrouted: 0,
  unroutedLanguages: [],
  noLanguageWords: 0,
  dictionaryTags: [],
};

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

const dedupeKey = (project: string, languages: readonly string[], word: string): string =>
  `${project}\0${languages.join("\u0001")}\0${word}`;

/** A place in a document's text as it is now: `edited` moves it in place, so whoever holds it stays right. */
export interface Place {
  start: number;
  end: number;
}

const overlaps = (a: Readonly<Place>, b: Readonly<Place>): boolean =>
  a.start < b.end && a.end > b.start;

const shiftOversize = (d: OversizeDiagnostic, block: Block): OversizeDiagnostic => ({
  code: d.code,
  message: d.message,
  start: d.start + block.start,
  end: d.end + block.start,
});

/**
 * Everything about spell checking that does not need `vscode`: block-based reading & render memo
 * (bounded by ADR 0002 & `inputsStamp`), single-run word deduplication, draw-time severity
 * filtering, degradation flags, `LatestOnly` scheduling, and lazy `suggest`/stems for quick fixes. A person's word
 * lists are PanGloss's to apply (an `ignored` verdict is no finding, an `accepted` one counts as known): a change to
 * them arrives as a new `inputsStamp`.
 */
export class SpellController<D extends SpellDoc> {
  readonly #deps: SpellControllerDeps<D>;
  readonly #runners = new Map<string, LatestOnly>();
  readonly #docs = new Map<string, D>();
  readonly #found = new Map<string, SpellFinding[]>();
  /** Per open document render memo, keyed by `Block.key` (never persisted, cleared on close/invalidation/stamp change). */
  readonly #memos = new Map<string, DocMemo>();
  /** Latest run's per-block snapshot for draw-time filtering, `AcceptedShare`, and `unroutedOf`. */
  readonly #snapshots = new Map<string, DocSnapshot<D>>();
  /** Per document read failures and large-file degradation state. */
  readonly #readFailed = new Set<string>();
  readonly #visibleOnlyDocs = new Set<string>();
  readonly #largeFileNoticed = new Set<string>();
  readonly #checkWholeAnyway = new Set<string>();
  /** Per open document, the places (offsets, moved by edits) the person chose to have checked although too long. */
  readonly #checkOversizeAnyway = new Map<string, Place[]>();
  /** Per open document, its too-long parts as the latest run read them, moved by the edits since. */
  readonly #longParts = new Map<string, Place[]>();
  /** Per project: true when its loaded PanGloss lacks `check`. Decided only by an engine's answer. */
  readonly #lacksCheck = new Map<string, boolean>();
  /** Latest known `SpellEngine` per project, plus `onStateChange` unsubscribers. */
  readonly #engines = new Map<string, SpellEngine>();
  readonly #engineUnsubs = new Map<SpellEngine, () => void>();
  /** Lines already written, so a persistent condition is logged once, not per keystroke. Cleared by a clean run. */
  readonly #logged = new Set<string>();
  /** Per document while blocks run: words checked and an estimate of all of them. */
  readonly #progresses = new Map<string, { done: number; total: number }>();
  readonly #outcomes = new Map<string, SpellOutcome>();
  readonly #inRun = new Set<string>();
  /** The documents with a check scheduled or running. */
  readonly #pending = new Set<string>();

  constructor(deps: SpellControllerDeps<D>) {
    this.#deps = deps;
  }

  /** How the latest finished run of a document went; undefined before any run, or for a document not checked. */
  outcomeOf(key: string): SpellOutcome | undefined {
    return this.#outcomes.get(key);
  }

  /** While a document's blocks run: the words checked and an estimate of all its words; undefined when idle or done. */
  progressOf(key: string): { done: number; total: number } | undefined {
    return this.#progresses.get(key);
  }

  /** Whether the document is currently in large-file visible-only mode. */
  isVisibleOnly(key: string): boolean {
    return this.#visibleOnlyDocs.has(key);
  }

  /** Whether the document's latest block read failed. */
  readFailed(key: string): boolean {
    return this.#readFailed.has(key);
  }

  /** Languages and unmarked-word counts left unrouted across the document's checked/memoized blocks. */
  unroutedOf(key: string): { languages: readonly string[]; noLanguageWords: number } | undefined {
    const snap = this.#snapshots.get(key);
    if (!snap) return undefined;
    let totalUnrouted = 0;
    const languages = new Set<string>();
    let noLanguageWords = 0;
    for (const b of snap.blocks) {
      if (!b || b.unrouted.unrouted <= 0) continue;
      totalUnrouted += b.unrouted.unrouted;
      for (const l of b.unrouted.unroutedLanguages) languages.add(l);
      noLanguageWords += b.unrouted.noLanguageWords;
    }
    return totalUnrouted > 0 ? { languages: [...languages], noLanguageWords } : undefined;
  }

  /** Whether this document already has a completed or in-progress snapshot. */
  hasSnapshot(key: string): boolean {
    return this.#snapshots.has(key);
  }

  /** Whether a check run is currently in flight for `key`. */
  isInRun(key: string): boolean {
    return this.#inRun.has(key);
  }

  /** Filtered findings (after `severity`, before draw-time typing hold-back). */
  findings(key: string): readonly SpellFinding[] {
    return this.#found.get(key) ?? [];
  }

  #setOutcome(key: string, o: SpellOutcome | undefined): void {
    if (this.#outcomes.get(key) === o) return;
    if (o) this.#outcomes.set(key, o);
    else this.#outcomes.delete(key);
    this.#deps.outcomeChanged?.(key);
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

  /** Tracks `spell`'s `inputsStamp` and drops stale memo entries whenever its engine state changes. */
  #trackEngine(project: string, spell: SpellEngine): void {
    const prev = this.#engines.get(project);
    if (prev === spell) {
      if (this.#engineUnsubs.has(spell)) return;
    } else if (prev !== undefined) {
      let stillReferenced = false;
      for (const [otherProj, otherSpell] of this.#engines) {
        if (otherProj !== project && otherSpell === prev) {
          stillReferenced = true;
          break;
        }
      }
      if (!stillReferenced) {
        this.#engineUnsubs.get(prev)?.();
        this.#engineUnsubs.delete(prev);
      }
    }
    this.#engines.set(project, spell);
    if (this.#engineUnsubs.has(spell)) return;
    const unsub = spell.onStateChange((st) => {
      const nextStamp = st.kind === "ready" ? st.inputsStamp : undefined;
      this.#onProjectStampChange(project, nextStamp);
    });
    this.#engineUnsubs.set(spell, unsub);
  }

  #currentStamp(project: string): string | undefined {
    return this.#engines.get(project)?.inputsStamp;
  }

  #onProjectStampChange(project: string, nextStamp: string | undefined): void {
    const affected: D[] = [];
    for (const [docKey, memo] of this.#memos) {
      let dropped = false;
      for (const [blockKey, entry] of memo.blocks) {
        const recorded = entry.stamps[project];
        if (recorded !== undefined && recorded !== nextStamp) {
          memo.blocks.delete(blockKey);
          dropped = true;
        }
      }
      if (dropped) {
        const doc = this.#docs.get(docKey);
        if (doc) affected.push(doc);
      }
    }
    // An unfinished block (an `incomplete` word) is drawn but never memoized, so the marks on screen name the
    // documents to recheck too. Only a new stamp does: with none (the engine is loading, gone or failed), the
    // recheck would load it, and each failed load would ask for the next one.
    for (const [docKey, snapshot] of nextStamp === undefined ? [] : this.#snapshots) {
      const doc = this.#docs.get(docKey);
      const stale = snapshot.blocks.some(
        (b) => b?.stamps[project] !== undefined && b.stamps[project] !== nextStamp,
      );
      if (doc && stale && !affected.includes(doc)) affected.push(doc);
    }
    for (const d of affected) {
      // Old marks stay on screen until new answers arrive.
      this.schedule(d, 0);
    }
  }

  /**
   * Check `doc` after the debounce (or `delayMs`). A document that is not eligible is cleared and gets no runner.
   */
  schedule(doc: D, delayMs?: number, isEdit = false): void {
    if (!this.#deps.settings().enabled || !this.#deps.eligible(doc)) {
      this.close(doc);
      this.#deps.clear(doc);
      this.#deps.accepted?.(doc, undefined);
      return;
    }
    this.#docs.set(doc.key, doc);
    // An edit ends the suggests asked for the old text: serve cancels them (#447). A scroll or an open leaves them running.
    if (isEdit) this.#cancelSuggests(doc.key);
    const r = this.#runners.get(doc.key) ?? new LatestOnly(this.#deps.settings().debounceMs);
    this.#runners.set(doc.key, r);
    this.#pending.add(doc.key);
    r.run((signal) => this.#check(doc, signal), delayMs);
  }

  /** Recheck every document now, through the runners (keeping valid `inputsStamp`-matched memo entries). */
  refresh(docs: readonly D[]): void {
    for (const d of docs) {
      this.#cancelSuggests(d.key);
      this.schedule(d, 0);
    }
  }

  /** Clears all per-block render memos and tracked engine listeners (for project close, language/config change, source change, or invalidate). */
  clearMemos(): void {
    this.#memos.clear();
    for (const unsub of this.#engineUnsubs.values()) unsub();
    this.#engineUnsubs.clear();
    this.#engines.clear();
  }

  /** Clears render memo entries belonging to `project` (for Added stem saves or project reloads). */
  invalidateProject(project: string): void {
    for (const memo of this.#memos.values()) {
      for (const [blockKey, entry] of memo.blocks) {
        if (
          entry.stamps[project] !== undefined ||
          entry.rawFindings.some((f) => f.project === project)
        ) {
          memo.blocks.delete(blockKey);
        }
      }
    }
  }

  /** Opts `doc` into checking all blocks even if it exceeds 20 MB / 300,000 lines, and runs immediately. */
  setCheckWholeAnyway(doc: D): void {
    this.#checkWholeAnyway.add(doc.key);
    this.#visibleOnlyDocs.delete(doc.key);
    this.schedule(doc, 0);
  }

  /** Opts `doc` (or the part of it at `range`) into reading oversize blocks with `checkAnyway: true`, and runs immediately. */
  setCheckOversizeAnyway(doc: D, range = { start: 0, end: Number.POSITIVE_INFINITY }): void {
    const chosen = this.#checkOversizeAnyway.get(doc.key) ?? [];
    this.#checkOversizeAnyway.set(doc.key, [...chosen, { ...range }]);
    this.schedule(doc, 0);
  }

  /** Moves the chosen places and the too-long parts with an edit. Text typed inside one, or replacing part of it, belongs to it. */
  edited(
    key: string,
    changes: readonly { rangeOffset: number; rangeLength: number; text: string }[],
  ): void {
    const held = [
      ...(this.#checkOversizeAnyway.get(key) ?? []),
      ...(this.#longParts.get(key) ?? []),
    ];
    if (held.length === 0) return;
    // From the end of the text backwards, so each change's offsets still hold.
    for (const c of [...changes].sort((a, b) => b.rangeOffset - a.rangeOffset)) {
      const to = c.rangeOffset + c.rangeLength;
      const delta = c.text.length - c.rangeLength;
      for (const span of held) {
        const { start, end } = span;
        span.start = start >= to ? start + delta : Math.min(start, c.rangeOffset);
        span.end =
          end <= c.rangeOffset ? end : end >= to ? end + delta : c.rangeOffset + c.text.length;
      }
    }
  }

  /** Keeps the object of a part that has not moved against the last run: a menu made before it may hold one. */
  #holdLongParts(key: string, blocks: readonly Block[]): void {
    const before = this.#longParts.get(key) ?? [];
    const parts = blocks
      .filter((b) => b.oversize !== undefined)
      .map(
        ({ start, end }) =>
          before.find((p) => p.start === start && p.end === end) ?? { start, end },
      );
    if (parts.length > 0) this.#longParts.set(key, parts);
    else this.#longParts.delete(key);
  }

  /** The too-long part at [start, end], to hand to `setCheckOversizeAnyway` later: edits in between move it. */
  longPartAt(key: string, start: number, end: number): Place | undefined {
    return this.#longParts.get(key)?.find((p) => overlaps(p, { start, end }));
  }

  #isOversizeOptedIn(docKey: string, block: Block): boolean {
    if (block.oversize === undefined) return false;
    const chosen = this.#checkOversizeAnyway.get(docKey) ?? [];
    return chosen.some((r) => overlaps(block, r));
  }

  /**
   * The choices behind the checked part at [start, end], none where nothing there is checked only because it was
   * chosen. A part split or joined since it was chosen goes as one piece: every choice and too-long part that
   * overlaps, directly or through another.
   */
  choicesAt(key: string, start: number, end: number): readonly Place[] {
    const chosen = this.#checkOversizeAnyway.get(key);
    if (!chosen) return [];
    const parts = (this.#longParts.get(key) ?? []).filter((p) =>
      chosen.some((r) => overlaps(p, r)),
    );
    const all = [...chosen, ...parts];
    const piece = all.filter((p) => p.start <= end && p.end >= start);
    // The loop also visits what it adds.
    for (const p of piece) {
      for (const q of all) if (!piece.includes(q) && overlaps(p, q)) piece.push(q);
    }
    if (!parts.some((p) => piece.includes(p))) return [];
    return chosen.filter((r) => piece.includes(r));
  }

  /** Whether any part of the document was chosen to be checked although too long. */
  hasChosenParts(key: string): boolean {
    return this.#checkOversizeAnyway.has(key);
  }

  /** Takes back what `choicesAt` gave; the new run aborts one still reading it. */
  stopCheckingAnyway(doc: D, choices: readonly Place[]): void {
    const chosen = this.#checkOversizeAnyway.get(doc.key) ?? [];
    const left = chosen.filter((r) => !choices.includes(r));
    if (left.length === chosen.length) return;
    if (left.length > 0) this.#checkOversizeAnyway.set(doc.key, left);
    else this.#checkOversizeAnyway.delete(doc.key);
    this.schedule(doc, 0);
  }

  /**
   * Draws `docs` (or all tracked snapshots) again from the held `rawFindings` with zero PanGloss `check` requests:
   * for a change of severity setting. A changed word list is not drawn here; it changes PanGloss's `inputsStamp`,
   * which drops the memo and checks again.
   */
  async redraw(docs?: readonly D[]): Promise<void> {
    const targets = docs ?? [...this.#snapshots.values()].map((s) => s.doc);
    for (const d of targets) {
      if (!this.#deps.settings().enabled || !this.#deps.eligible(d)) continue;
      const snap = this.#snapshots.get(d.key);
      if (snap) {
        this.#publishSnapshot(snap);
        this.#deps.accepted?.(d, this.#shareOf(snap));
        this.#deps.outcomeChanged?.(d.key);
      }
    }
  }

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

  /** Forget a document by key (closed, deleted, or renamed away): cancels runs and drops all per-doc state. */
  forget(key: string): void {
    this.#cancelSuggests(key);
    this.#runners.get(key)?.cancel();
    this.#runners.delete(key);
    this.#docs.delete(key);
    this.#pending.delete(key);
    this.#inRun.delete(key);
    this.#found.delete(key);
    this.#memos.delete(key);
    this.#snapshots.delete(key);
    this.#readFailed.delete(key);
    this.#visibleOnlyDocs.delete(key);
    this.#largeFileNoticed.delete(key);
    this.#checkWholeAnyway.delete(key);
    this.#checkOversizeAnyway.delete(key);
    this.#longParts.delete(key);
    this.#progresses.delete(key);
    this.#setOutcome(key, undefined);
  }

  /** The debounce setting changed: runners keep their delay, so drop them (in-flight runs are aborted). */
  resetRunners(): void {
    for (const r of this.#runners.values()) r.cancel();
    this.#runners.clear();
    // A run cancelled here never takes itself off, and the files not on screen would wait for it for good.
    this.#pending.clear();
  }

  dispose(): void {
    this.resetRunners();
    for (const unsub of this.#engineUnsubs.values()) unsub();
    this.#engineUnsubs.clear();
    this.#engines.clear();
    this.clearMemos();
    this.#snapshots.clear();
    this.#docs.clear();
  }

  #setProgress(doc: D, p: { done: number; total: number } | undefined): void {
    const had = this.#progresses.get(doc.key);
    if (!p && !had) return;
    if (p) this.#progresses.set(doc.key, p);
    else this.#progresses.delete(doc.key);
    this.#deps.outcomeChanged?.(doc.key);
  }

  /** Between slices yield through the shared scheduler (ADR 0005 §1) so interactive work preempts background scanning. */
  async #yield(doc: D, lane: SlicePriority, signal: AbortSignal): Promise<void> {
    if (this.#deps.scheduler) {
      const admitted = await this.#deps.scheduler.nextTurn(lane, signal);
      if (!admitted) return;
    } else {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    await this.#waitForActive(doc, signal);
  }

  async #waitForActive(doc: D, signal: AbortSignal): Promise<void> {
    while (!signal.aborted && this.#runners.has(doc.key) && this.#behindActive(doc))
      await new Promise((resolve) => setTimeout(resolve, BACKGROUND_WAIT_MS));
  }

  /** Asked at every turn, so that a switch of editors counts at once. */
  #behindActive(doc: D): boolean {
    const active = this.#deps.activeKey?.();
    return (
      active !== undefined &&
      active !== doc.key &&
      this.#pending.has(active) &&
      this.#deps.isVisible?.(doc) !== true
    );
  }

  #docMemo(docKey: string, headText: string, routingKey: string, outline: BlockOutline): DocMemo {
    let memo = this.#memos.get(docKey);
    if (!memo || memo.headText !== headText || memo.routingKey !== routingKey) {
      memo = { headText, routingKey, blocks: new Map() };
      this.#memos.set(docKey, memo);
      return memo;
    }
    if (memo.blocks.size > 0) {
      const keep = new Set<string>();
      for (const b of outline.blocks) {
        if (memo.blocks.has(b.key)) keep.add(b.key);
      }
      for (const k of memo.blocks.keys()) {
        if (!keep.has(k)) memo.blocks.delete(k);
      }
    }
    return memo;
  }

  #validMemoEntry(block: Block, memo: DocMemo): BlockResult | undefined {
    const entry = memo.blocks.get(block.key);
    if (!entry) return undefined;
    for (const [project, stamp] of Object.entries(entry.stamps)) {
      if (this.#currentStamp(project) !== stamp) {
        memo.blocks.delete(block.key);
        return undefined;
      }
    }
    return entry;
  }

  #publishSnapshot(snap: DocSnapshot<D>): void {
    const severity = this.#deps.settings().severity;
    const filtered: SpellFinding[] = [];
    const oversize: OversizeDiagnostic[] = [];
    for (let i = 0; i < snap.outline.blocks.length; i++) {
      const b = snap.blocks[i];
      if (!b) continue;
      const block = snap.outline.blocks[i] as Block;
      if (b.oversize) oversize.push(shiftOversize(b.oversize, block));
      for (const f of b.rawFindings) {
        if (severity[f.category] === "off") continue;
        filtered.push(shiftFinding(f, block.start));
      }
    }
    filtered.sort((a, b) => a.start - b.start);
    this.#found.set(snap.doc.key, filtered);
    this.#deps.publish(snap.doc, filtered, oversize);
  }

  #shareOf(snap: DocSnapshot<D>): AcceptedShare | undefined {
    if (snap.outline.blocks.length === 0) {
      return { counts: [], unknown: 0, complete: true };
    }
    const anyDecided = snap.blocks.some((b) => b?.decided === true);
    if (!anyDecided) return undefined;
    const allFinished = !snap.visibleOnly && snap.blocks.every((b) => b?.finished);
    const per = new Map<string, { chars: number; words: number }>();
    let unknown = 0;
    for (const b of snap.blocks) {
      if (!b) continue;
      for (const c of b.acceptedByLang) {
        const e = per.get(c.language) ?? { chars: 0, words: 0 };
        e.chars += c.chars;
        e.words += c.words;
        per.set(c.language, e);
      }
      unknown += b.rawFindings.length;
    }
    return {
      counts: [...per].map(([language, e]) => ({ language, ...e })),
      unknown,
      complete: allFinished,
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
        this.#pending.delete(doc.key);
        this.#deps.settled?.(doc);
      }
    }
  }

  async #checkRun(doc: D, signal: AbortSignal): Promise<void> {
    const version = doc.version;
    this.#guessBanner();
    const prepared = await this.#deps.prepare(doc, signal);
    if (signal.aborted || doc.version !== version || !this.#runners.has(doc.key)) return;
    if (!prepared) return;
    if ("failed" in prepared) {
      this.#readFailed.add(doc.key);
      this.#setOutcome(doc.key, "no-words");
      return;
    }
    this.#readFailed.delete(doc.key);

    const {
      source,
      outline,
      headText,
      routingKey,
      caretBlocks,
      visibleBlocks,
      hasEditors,
      isActive,
    } = prepared;
    // Here, while the outline is of the text as it is: a run can take long to publish.
    this.#holdLongParts(doc.key, outline.blocks);
    if (outline.blocks.length === 0) {
      this.#memos.delete(doc.key);
      this.#snapshots.delete(doc.key);
      this.#visibleOnlyDocs.delete(doc.key);
      this.#found.delete(doc.key);
      this.#deps.clear(doc);
      this.#deps.accepted?.(doc, { counts: [], unknown: 0, complete: true });
      this.#setProgress(doc, undefined);
      this.#setOutcome(doc.key, "no-words");
      return;
    }

    const isLarge = source.length > LARGE_FILE_CHARS || source.lineCount > LARGE_FILE_LINES;
    const visibleOnly = isLarge && !this.#checkWholeAnyway.has(doc.key);
    if (visibleOnly) {
      this.#visibleOnlyDocs.add(doc.key);
      if (!this.#largeFileNoticed.has(doc.key)) {
        this.#largeFileNoticed.add(doc.key);
        this.#deps.onLargeFile?.(doc);
      }
    } else {
      this.#visibleOnlyDocs.delete(doc.key);
    }

    const memo = this.#docMemo(doc.key, headText, routingKey, outline);
    const snapshot: DocSnapshot<D> = {
      doc,
      version,
      outline,
      visibleOnly,
      // Filled, not sparse: `every` skips holes, and called a document complete after its first block.
      blocks: new Array<BlockResult | undefined>(outline.blocks.length).fill(undefined),
    };

    // Order blocks: (1) caret block(s), (2) visible blocks (±40 lines), (3) remaining blocks (omitted in visibleOnly mode).
    const seenIdx = new Set<number>();
    const queue: { idx: number; interactive: boolean }[] = [];
    if (hasEditors) {
      for (const idx of caretBlocks) {
        if (idx >= 0 && idx < outline.blocks.length && !seenIdx.has(idx)) {
          seenIdx.add(idx);
          queue.push({ idx, interactive: isActive });
        }
      }
      for (const idx of visibleBlocks) {
        if (idx >= 0 && idx < outline.blocks.length && !seenIdx.has(idx)) {
          seenIdx.add(idx);
          queue.push({ idx, interactive: isActive });
        }
      }
    }
    if (!visibleOnly) {
      for (let idx = 0; idx < outline.blocks.length; idx++) {
        if (!seenIdx.has(idx)) {
          seenIdx.add(idx);
          queue.push({ idx, interactive: false });
        }
      }
    }

    // Apply memo hits up front so only uncached/stale/unfinished blocks are read & checked.
    const todo: { idx: number; interactive: boolean }[] = [];
    let wordsDone = 0;
    let blocksDone = 0;
    for (const item of queue) {
      const block = outline.blocks[item.idx] as Block;
      // What a chosen part found is not for one with the same text that is not chosen.
      const skip = block.oversize !== undefined && !this.#isOversizeOptedIn(doc.key, block);
      const hit = skip ? undefined : this.#validMemoEntry(block, memo);
      if (hit) {
        snapshot.blocks[item.idx] = hit;
        wordsDone += hit.wordCount;
        blocksDone += 1;
      } else {
        todo.push(item);
      }
    }

    if (todo.length === 0) {
      if (doc.version !== version || !this.#runners.has(doc.key)) return;
      this.#snapshots.set(doc.key, snapshot);
      this.#publishSnapshot(snapshot);
      this.#deps.accepted?.(doc, this.#shareOf(snapshot));
      this.#setProgress(doc, undefined);
      const anyWords = snapshot.blocks.some((b) => (b?.wordCount ?? 0) > 0);
      this.#setOutcome(doc.key, anyWords ? "on" : "no-words");
      return;
    }

    await this.#waitForActive(doc, signal);
    if (signal.aborted || doc.version !== version || !this.#runners.has(doc.key)) return;

    // Transient per-run caches (dropped when this run finishes or aborts).
    const runVerdicts = new Map<string, Promise<CheckVerdict | undefined> | CheckVerdict>();
    const runStamps = new Map<string, string | undefined>();
    const seenStamps = new Map<string, string | undefined>();
    const runBlocks = new Map<string, BlockResult>();
    const engines = new Map<string, SpellEngine>();
    const missingEngines = new Set<string>();
    const seenCheckCap = new Map<string, boolean>();
    let flag: boolean | undefined;

    const getEngine = async (project: string): Promise<SpellEngine | undefined> => {
      if (engines.has(project)) return engines.get(project);
      if (missingEngines.has(project)) return undefined;
      const s = await this.#deps.spellOf(project);
      if (s) {
        this.#trackEngine(project, s);
        engines.set(project, s);
      } else {
        missingEngines.add(project);
      }
      return s;
    };

    const rawSourceOf = this.#deps.sourceOf;
    const sources = new Map<string, SpellSource>();
    const sourceOf = rawSourceOf
      ? (project: string, lang: string | undefined, hasGrammar: boolean): SpellSource => {
          const key = `${project}\u0001${lang === undefined ? "\u0002" : lang}\u0001${hasGrammar ? "1" : "0"}`;
          let src = sources.get(key);
          if (src === undefined) {
            src = rawSourceOf(project, lang, hasGrammar);
            sources.set(key, src);
          }
          return src;
        }
      : undefined;
    let ranPublish = false;
    let dirty = false;
    let lastShown = 0;
    let hasUnavailableEngine = false;
    let hasNoCheck = false;
    let totalWordsCount = wordsDone;

    const rejectStamp = (project: string, nextStamp: string | undefined): false => {
      this.#onProjectStampChange(project, nextStamp);
      if (!signal.aborted && this.#runners.has(doc.key)) {
        // When memo.blocks was already empty (e.g. first run or prior wipe), #onProjectStampChange finds nothing to drop; reschedule explicitly.
        this.schedule(doc, 0);
      }
      return false;
    };

    const driftedProject = (): string | undefined => {
      for (const [proj, seen] of seenStamps) {
        const cur = (engines.get(proj) ?? this.#engines.get(proj))?.inputsStamp;
        if (seen !== cur) return proj;
      }
      return undefined;
    };

    const flushBatch = async (
      batch: {
        readonly idx: number;
        readonly block: Block;
        readonly interactive: boolean;
        readonly pending?: PendingBlock;
      }[],
    ): Promise<boolean> => {
      if (batch.length === 0) return true;
      const lane = batch[0]?.interactive ? ("interactive" as const) : ("background" as const);

      // 1. Collect unique uncached (project, orderedLanguages, word) queries across this batch.
      const queries = new Map<
        string,
        { project: string; languages: string[]; words: string[]; keys: string[] }
      >();
      const resolvers = new Map<string, (v: CheckVerdict | undefined) => void>();

      for (const entry of batch) {
        const p = entry.pending;
        if (!p) continue;
        for (const w of p.checkable) {
          const langs = w.languages ?? (w.lang ? [w.lang] : []);
          const dk = dedupeKey(w.project, langs, w.text);
          if (runVerdicts.has(dk)) continue;
          let resolveWord!: (v: CheckVerdict | undefined) => void;
          const promise = new Promise<CheckVerdict | undefined>((res) => {
            resolveWord = res;
          });
          runVerdicts.set(dk, promise);
          resolvers.set(dk, resolveWord);
          const gk = `${w.project}\0${langs.join("\u0001")}`;
          const g = queries.get(gk) ?? {
            project: w.project,
            languages: langs,
            words: [],
            keys: [],
          };
          g.words.push(w.text);
          g.keys.push(dk);
          queries.set(gk, g);
        }
      }

      // Check for cross-batch stamp drift before issuing new queries (or when queries is empty).
      const preDrifted = driftedProject();
      if (preDrifted !== undefined) {
        for (const resolve of resolvers.values()) resolve(undefined);
        return rejectStamp(
          preDrifted,
          (engines.get(preDrifted) ?? this.#engines.get(preDrifted))?.inputsStamp,
        );
      }

      // 2. Dispatch each (project, languages) batch via verdictsStamped and validate inputsStamp.
      for (const g of queries.values()) {
        const spell = engines.get(g.project);
        if (!spell) {
          for (const dk of g.keys) {
            runVerdicts.delete(dk);
            resolvers.get(dk)?.(undefined);
          }
          continue;
        }
        const stampBefore = spell.inputsStamp;
        if (seenStamps.has(g.project) && seenStamps.get(g.project) !== stampBefore) {
          for (const dk of g.keys) {
            runVerdicts.delete(dk);
            resolvers.get(dk)?.(undefined);
          }
          return rejectStamp(g.project, stampBefore);
        }
        const r = await spell.verdictsStamped(
          g.words,
          signal,
          g.languages.length > 0 ? g.languages : undefined,
          lane,
        );
        if (signal.aborted || doc.version !== version || !this.#runners.has(doc.key)) {
          for (const dk of g.keys) resolvers.get(dk)?.(undefined);
          return false;
        }
        if (!r.ok) {
          for (const dk of g.keys) {
            runVerdicts.delete(dk);
            resolvers.get(dk)?.(undefined);
          }
          if (r.error.code === "unsupported_op") {
            seenCheckCap.set(g.project, true);
            continue;
          }
          if (r.error.code === "cancelled") return false;
          this.#logOnce(`Vern spell: ${r.error.message}`);
          continue;
        }
        const replyStamp = r.value.inputsStamp;
        const currentStamp = spell.inputsStamp;
        const settledStamp =
          replyStamp !== undefined && currentStamp === replyStamp ? replyStamp : undefined;
        const seenStamp = replyStamp !== undefined ? settledStamp : currentStamp;
        // Reject in-flight batch if reply stamp disagrees with current engine state or prior batch's stamp.
        if (
          (replyStamp !== undefined && currentStamp !== undefined && replyStamp !== currentStamp) ||
          (stampBefore !== undefined && currentStamp !== stampBefore) ||
          (seenStamps.has(g.project) && seenStamps.get(g.project) !== seenStamp)
        ) {
          for (const dk of g.keys) {
            runVerdicts.delete(dk);
            resolvers.get(dk)?.(undefined);
          }
          return rejectStamp(g.project, currentStamp);
        }
        if (!seenCheckCap.has(g.project)) seenCheckCap.set(g.project, false);
        runStamps.set(g.project, settledStamp);
        seenStamps.set(g.project, seenStamp);
        for (let j = 0; j < g.keys.length; j++) {
          const dk = g.keys[j] as string;
          const word = g.words[j] as string;
          const v = r.value.verdicts.get(word);
          if (v) runVerdicts.set(dk, v);
          else runVerdicts.delete(dk);
          resolvers.get(dk)?.(v);
        }
      }

      // 3. Finalize each block in this batch (building block-relative BlockResult).
      for (const entry of batch) {
        if (!entry.pending) {
          // Identical Block.key already resolved earlier in this batch or run.
          const hit = runBlocks.get(entry.block.key);
          if (hit) {
            snapshot.blocks[entry.idx] = hit;
            dirty = true;
            wordsDone += hit.wordCount;
            blocksDone += 1;
            totalWordsCount += hit.wordCount;
          }
          continue;
        }
        const p = entry.pending;
        const rawFindings: SpellFinding[] = [];
        const acceptedPer = new Map<string, { chars: number; words: number }>();
        const stampsUsed: Record<string, string> = {};
        let finished = !p.missingEngine;
        let decided = false;
        let stampable = !p.missingEngine;

        for (const w of p.checkable) {
          const langs = w.languages ?? (w.lang ? [w.lang] : []);
          const dk = dedupeKey(w.project, langs, w.text);
          const got = runVerdicts.get(dk);
          const v = got && "then" in got ? await got : got;
          if (signal.aborted || doc.version !== version || !this.#runners.has(doc.key))
            return false;
          if (!v) {
            finished = false;
            stampable = false;
            continue;
          }
          decided = true;
          const projStamp = runStamps.get(w.project);
          if (projStamp === undefined) stampable = false;
          else stampsUsed[w.project] = projStamp;

          if (v.status === "incomplete" || v.status === "skipped") {
            finished = false;
          }
          if (v.status === "accepted") {
            const language = v.language ?? w.lang ?? w.languages?.[0];
            if (language) {
              const e = acceptedPer.get(language) ?? { chars: 0, words: 0 };
              e.chars += wordCharacters(w.text);
              e.words += 1;
              acceptedPer.set(language, e);
            }
          }
          const raw = verdictToRawFinding(w, v, (line) => this.#logOnce(line));
          if (raw) {
            rawFindings.push(shiftFinding(raw, -entry.block.start));
          }
        }

        const result: BlockResult = {
          stamps: stampsUsed,
          acceptedByLang: [...acceptedPer].map(([language, e]) => ({ language, ...e })),
          rawFindings,
          unrouted: p.unrouted,
          finished,
          decided,
          stampable,
          wordCount: p.wordCount,
        };
        snapshot.blocks[entry.idx] = result;
        dirty = true;
        runBlocks.set(entry.block.key, result);
        if (finished && stampable) memo.blocks.set(entry.block.key, result);
        wordsDone += result.wordCount;
        blocksDone += 1;
      }

      if (signal.aborted || doc.version !== version || !this.#runners.has(doc.key)) return false;

      const postDrifted = driftedProject();
      if (postDrifted !== undefined) {
        return rejectStamp(
          postDrifted,
          (engines.get(postDrifted) ?? this.#engines.get(postDrifted))?.inputsStamp,
        );
      }

      for (const [p, lacks] of seenCheckCap) {
        if (lacks && this.#lacksCheck.get(p) !== true) {
          this.#deps.log(
            `Vern spell: not available for ${p}: this PanGloss's serve lacks the check op (needs a newer pin).`,
          );
        }
        this.#lacksCheck.set(p, lacks);
        if (lacks) hasNoCheck = true;
      }
      if (seenCheckCap.size > 0 && ![...seenCheckCap.values()].includes(true)) {
        this.#logged.clear();
      }

      this.#snapshots.set(doc.key, snapshot);
      const more = blocksDone < queue.length;
      if (
        !ranPublish ||
        !more ||
        lane === "interactive" ||
        Date.now() - lastShown >= PUBLISH_EVERY_MS
      ) {
        lastShown = Date.now();
        this.#publishSnapshot(snapshot);
        this.#deps.accepted?.(doc, this.#shareOf(snapshot));
        dirty = false;
      }
      ranPublish = true;

      const avgPerBlock = blocksDone > 0 ? wordsDone / blocksDone : 0;
      const estimatedTotal = Math.max(
        wordsDone,
        totalWordsCount,
        Math.round(avgPerBlock * queue.length),
      );
      this.#setProgress(doc, more ? { done: wordsDone, total: estimatedTotal } : undefined);
      const outcome: SpellOutcome = hasNoCheck
        ? "no-check"
        : hasUnavailableEngine
          ? "engine-unavailable"
          : totalWordsCount === 0
            ? "no-words"
            : "on";
      this.#setOutcome(doc.key, outcome);
      return true;
    };

    let currentBatch: {
      readonly idx: number;
      readonly block: Block;
      readonly interactive: boolean;
      readonly pending?: PendingBlock;
    }[] = [];
    let batchNewWords = 0;
    let sliceStart = performance.now();
    const pendingKeys = new Set<string>();
    const knownBatchWords = new Set<string>();

    for (let i = 0; i < todo.length; i++) {
      const item = todo[i] as { idx: number; interactive: boolean };
      const block = outline.blocks[item.idx] as Block;

      // Flush if transitioning from interactive to background blocks.
      if (currentBatch.length > 0 && currentBatch[0]?.interactive !== item.interactive) {
        const batchLane: SlicePriority = currentBatch[0]?.interactive
          ? "interactive"
          : "background";
        const ok = await flushBatch(currentBatch);
        currentBatch = [];
        batchNewWords = 0;
        pendingKeys.clear();
        knownBatchWords.clear();
        if (!ok) return;
        await this.#yield(doc, batchLane, signal);
        if (signal.aborted || doc.version !== version || !this.#runners.has(doc.key)) return;
        sliceStart = performance.now();
      }

      // Reuse already-resolved identical Block.key within this run.
      const runHit = runBlocks.get(block.key);
      const anyway = this.#isOversizeOptedIn(doc.key, block);
      // Of two too-long parts with the same text, only the chosen one is checked.
      const unchosen = block.oversize !== undefined && !anyway;
      const itemLane: SlicePriority = item.interactive ? "interactive" : "background";
      if (runHit && (block.oversize === undefined || (runHit.oversize === undefined) === anyway)) {
        snapshot.blocks[item.idx] = runHit;
        dirty = true;
        wordsDone += runHit.wordCount;
        blocksDone += 1;
        totalWordsCount += runHit.wordCount;
        const preempt =
          !item.interactive && this.#deps.scheduler?.hasPending("interactive") === true;
        if (preempt || performance.now() - sliceStart >= SLICE_MS) {
          if (currentBatch.length > 0) {
            const ok = await flushBatch(currentBatch);
            currentBatch = [];
            batchNewWords = 0;
            pendingKeys.clear();
            knownBatchWords.clear();
            if (!ok) return;
          }
          await this.#yield(doc, itemLane, signal);
          if (signal.aborted || doc.version !== version || !this.#runners.has(doc.key)) return;
          sliceStart = performance.now();
        }
        continue;
      }

      // If another block with the exact same Block.key is already queued in currentBatch, wait for it in flushBatch.
      if (pendingKeys.has(block.key) && !unchosen) {
        currentBatch.push({ idx: item.idx, block, interactive: item.interactive });
        continue;
      }

      const readRes = await prepared.readBlockWords(item.idx, anyway, signal, itemLane);
      if (signal.aborted || doc.version !== version || !this.#runners.has(doc.key)) return;
      if (!readRes) return;
      if (!readRes.ok) {
        this.#readFailed.add(doc.key);
        this.#logOnce(`Vern: ${readRes.error.message}`);
        const failedResult: BlockResult = {
          stamps: {},
          acceptedByLang: [],
          rawFindings: [],
          unrouted: EMPTY_UNROUTED,
          finished: false,
          decided: false,
          stampable: false,
          wordCount: 0,
        };
        snapshot.blocks[item.idx] = failedResult;
        dirty = true;
        blocksDone += 1;
        continue;
      }

      const got = readRes.value;
      if ("skipped" in got) {
        const oversizeRel = {
          code: got.diagnostic.code,
          message: got.diagnostic.message,
          start: got.diagnostic.start - block.start,
          end: got.diagnostic.end - block.start,
        };
        const skippedResult: BlockResult = {
          stamps: {},
          acceptedByLang: [],
          rawFindings: [],
          unrouted: EMPTY_UNROUTED,
          oversize: oversizeRel,
          finished: false,
          decided: false,
          stampable: false,
          wordCount: 0,
        };
        snapshot.blocks[item.idx] = skippedResult;
        dirty = true;
        runBlocks.set(block.key, skippedResult);
        blocksDone += 1;
        continue;
      }

      totalWordsCount += got.words.length;

      for (const p of new Set(got.words.map((w) => w.project))) {
        const s = await getEngine(p);
        if (signal.aborted || doc.version !== version || !this.#runners.has(doc.key)) return;
        if (!s) hasUnavailableEngine = true;
      }

      if (flag === undefined && got.words.some((w) => w.dictionary)) {
        flag = (await this.#deps.dictionaryFlag?.()) === true;
        if (signal.aborted || doc.version !== version || !this.#runners.has(doc.key)) return;
      }

      const checkable: RoutedWord[] = this.#bySource(
        got.words,
        engines,
        flag === true,
        sourceOf,
      ).map((w): RoutedWord => {
        if (!sourceOf || !w.lang || !w.languages || w.languages.length < 2) return w;
        const capable = engines.get(w.project)?.dictionariesAvailable === true || flag === true;
        const { languages: _all, ...rest } = w;
        const kept = orderedLanguages(w.project, w.lang, w.languages, sourceOf, capable);
        return kept.length > 1 ? { ...rest, languages: kept } : rest;
      });

      // Surface dormant dictionary notes from unrouted dictionaryTags if any.
      if (flag !== true && got.unrouted.dictionaryTags.length > 0) {
        for (const tag of got.unrouted.dictionaryTags) {
          this.#sourceNote(
            `Vern spell: ${tag} uses a dictionary, but this PanGloss does not advertise dictionary support (needs PanGloss #914); not checked.`,
          );
        }
      }

      const missingEngine = got.words.some((w) => !engines.has(w.project));
      pendingKeys.add(block.key);
      for (const w of checkable) {
        const langs = w.languages ?? (w.lang ? [w.lang] : []);
        const dk = dedupeKey(w.project, langs, w.text);
        if (!runVerdicts.has(dk) && !knownBatchWords.has(dk)) {
          knownBatchWords.add(dk);
          batchNewWords += 1;
        }
      }
      currentBatch.push({
        idx: item.idx,
        block,
        interactive: item.interactive,
        pending: {
          idx: item.idx,
          block,
          checkable,
          unrouted: got.unrouted,
          wordCount: got.words.length,
          missingEngine,
        },
      });

      const sliceElapsed = performance.now() - sliceStart >= SLICE_MS;
      const preempt = !item.interactive && this.#deps.scheduler?.hasPending("interactive") === true;
      const shouldFlush = !item.interactive
        ? batchNewWords >= BACKGROUND_WORD_BATCH ||
          currentBatch.length >= BACKGROUND_BLOCK_BATCH ||
          sliceElapsed ||
          preempt
        : sliceElapsed;

      if (shouldFlush) {
        const ok = await flushBatch(currentBatch);
        currentBatch = [];
        batchNewWords = 0;
        pendingKeys.clear();
        knownBatchWords.clear();
        if (!ok) return;
        if (i + 1 < todo.length) {
          await this.#yield(doc, itemLane, signal);
          if (signal.aborted || doc.version !== version || !this.#runners.has(doc.key)) return;
          sliceStart = performance.now();
        }
      }
    }

    if (currentBatch.length > 0) {
      const ok = await flushBatch(currentBatch);
      if (!ok) return;
    }

    const endDrifted = driftedProject();
    if (endDrifted !== undefined) {
      rejectStamp(
        endDrifted,
        (engines.get(endDrifted) ?? this.#engines.get(endDrifted))?.inputsStamp,
      );
      return;
    }

    // Flush trailing runBlocks/skipped/failed blocks or throttled batches so complete/diagnostics are up to date.
    if (dirty || !ranPublish) {
      this.#snapshots.set(doc.key, snapshot);
      this.#publishSnapshot(snapshot);
      this.#deps.accepted?.(doc, this.#shareOf(snapshot));
    }
    this.#setProgress(doc, undefined);
    const outcome: SpellOutcome = hasNoCheck
      ? "no-check"
      : hasUnavailableEngine
        ? "engine-unavailable"
        : totalWordsCount === 0
          ? "no-words"
          : "on";
    this.#setOutcome(doc.key, outcome);
  }

  /**
   * One source per language: grammar words go on; `off` and sourceless languages are dropped, and so are dictionary
   * languages while the loaded PanGloss cannot take dictionaries (#914).
   */
  #bySource(
    words: readonly RoutedWord[],
    engines: ReadonlyMap<string, SpellEngine>,
    flag: boolean,
    sourceOf = this.#deps.sourceOf,
  ): RoutedWord[] {
    if (!sourceOf) return [...words];
    return words.filter((w) => {
      const src = sourceOf(w.project, w.lang, w.dictionary !== true);
      const lang = w.lang ?? "the session language";
      if (src === "grammar") return true;
      if (src === "off") return false;
      // Unless an installed dictionary takes it, a word with no letter has nothing to note or to offer for.
      const taken = src === "dictionary" && engines.get(w.project)?.dictionariesAvailable === true;
      if (!taken && !/\p{L}/u.test(w.text)) return false;
      const capable = engines.get(w.project)?.dictionariesAvailable === true || flag;
      if (w.dictionary && !capable) {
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

  /** The outline of the last run, if the document has not changed since. */
  outlineOf(doc: D): BlockOutline | undefined {
    const snapshot = this.#snapshots.get(doc.key);
    return snapshot?.version === doc.version ? snapshot.outline : undefined;
  }

  /** The finding that fills `[start, end)` exactly, whatever the text there reads (#472). */
  findingAt(doc: D, start: number, end: number): SpellFinding | undefined {
    return this.#found.get(doc.key)?.find((x) => x.start === start && x.end === end);
  }

  /**
   * The finding at `start` (the text is `word`) with its menu: Fix to... (at most 5), Add stem... (at most 3),
   * `other` (the form), `edit` (the roots file).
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
    const own = new AbortController();
    const open = this.#suggesting.get(doc.key) ?? new Set<AbortController>();
    this.#suggesting.set(doc.key, open);
    open.add(own);
    const onOuter = () => own.abort();
    if (signal?.aborted) own.abort();
    else signal?.addEventListener("abort", onOuter, { once: true });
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

  readonly #answering = new Map<string, Promise<unknown>>();
  readonly #finished = new Set<string>();

  #askKey(doc: D, start: number, word: string): string {
    return `${doc.key}\0${start}\0${word}`;
  }

  /** Resolves when PanGloss's final answer for this word is in (or the ask was cancelled). */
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
    const stemsAsk = port ? spell.stemChoices(word, signal) : Promise.resolve(undefined);
    let firstIn: (l: SuggestLookup) => void = () => {};
    const first = new Promise<SuggestLookup>((r) => {
      firstIn = r;
    });
    const [languages, documentId] = await Promise.all([
      this.#suggestLanguages(f, spell),
      this.#deps.syncDocument?.(f.project, doc, signal),
    ]);
    if (signal.aborted) return { finding: f, fixes: [], ...none };
    const final = spell.suggestions(
      word,
      signal,
      languages,
      staged
        ? (partial) => {
            if (!signal.aborted) firstIn(partial);
          }
        : undefined,
      documentId,
    );
    const raced = await Promise.race([final, first]);
    const lookup: SuggestLookup = signal.aborted ? { kind: "stopped" } : raced;
    const stems = await stemsAsk;
    const stillLooking = lookup.kind === "ok" && lookup.stillLooking === true;
    if (stillLooking) keep(final);
    if (lookup.kind === "stopped") return { finding: f, fixes: [], ...none };
    const fixes = quickFixes(lookup, word, (line) => this.#logOnce(line)).slice(0, MAX_FIXES);
    if (lookup.kind === "error" && lookup.error.code === "bad_request") {
      const line = `Vern spell: PanGloss refused the suggest request: ${lookup.error.message}`;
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

  async #suggestLanguages(f: SpellFinding, spell: SpellEngine): Promise<string[] | undefined> {
    const sourceOf = this.#deps.sourceOf;
    if (!f.lang || !f.languages || f.languages.length < 2 || !sourceOf)
      return f.lang ? [f.lang] : undefined;
    const capable = spell.dictionariesAvailable || (await this.#deps.dictionaryFlag?.()) === true;
    return orderedLanguages(f.project, f.lang, f.languages, sourceOf, capable);
  }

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

  #stemOption(c: StemChoice, cls: ClassSignature, word: string): StemOption {
    return {
      title: addStemTitle(c.stem, classLabel(cls, c.info), word),
      stem: c.stem,
      class: cls,
      gloss: glossOf(c.stem, c.properNoun?.includes(cls.id) === true),
    };
  }

  addStem(project: string, o: StemOption): Promise<Result<{ added: boolean; notice?: string }>> {
    const port = this.#deps.addedStems;
    if (!port)
      return Promise.resolve({
        ok: false,
        error: { code: "no_roots", message: "this host keeps no Added stems" },
      });
    return port.add(project, { stem: o.stem, gloss: o.gloss, class: o.class });
  }

  editAdded(project: string): Promise<boolean> {
    return this.#deps.addedStems?.edit(project) ?? Promise.resolve(false);
  }

  #previewRun: AbortController | undefined;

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
    const text = r.value.parse ? formatStemParse(r.value.parse, r.value.morphemeInfo) : undefined;
    return { kind: "parses", message: `"${word}" parses${text ? `: ${text}` : ""}.` };
  }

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
      return {
        ok: false,
        error: {
          code: "unsupported_op",
          message: "This PanGloss did not list stem classes for this grammar.",
        },
      };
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
