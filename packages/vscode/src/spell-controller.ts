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
  scriptsOfTags,
  UNCHECKED_NOTE,
  wordCharacters,
} from "@vern/engine";
import type { Span } from "./open-documents.ts";
import {
  findMisspellings,
  type QuickFix,
  quickFixes,
  type SeveritySettings,
  type SpellFinding,
  scriptQuickFix,
  shiftFinding,
} from "./spell-checker.ts";
import { addStemTitle } from "./spell-wording.ts";
import type { Block, BlockAnswer, BlockSummary } from "./sweep.ts";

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

/** A document as the controller sees it: a stable key. */
export interface SpellDoc {
  readonly key: string;
}

export interface SpellSettings {
  enabled: boolean;
  /** Per category: a severity, or `off` for no finding. */
  severity: SeveritySettings;
  debounceMs: number;
}

export interface SpellControllerDeps<D extends SpellDoc> {
  settings(): SpellSettings;
  /** The vernacular words of `range` of the document (whole lines, so no word is cut), quietly. */
  words(doc: D, signal: AbortSignal, range: Span): Promise<RoutedWord[]>;
  /** The findings of the document as last shown, for a quick fix and "Fix all wrong-script letters". */
  findings(doc: D): readonly SpellFinding[];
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
  /** A line for the output channel (never a popup). */
  log(line: string): void;
}

/**
 * Why a document is or is not being spell checked, as the latest batch settled it (#225): `on`; `no-words` (no span
 * goes to a grammar: no language declared, or none that a project covers); `engine-unavailable` (a project's
 * engine did not load); `no-check` (its PanGloss lacks `check`). While batches run, `progressOf` says how far.
 */
export type SpellOutcome = "on" | "no-words" | "engine-unavailable" | "no-check";

/** The words that go to a check (#234): a token with no letter in its language's script (English or code in a Tamil document, numbers, punctuation) is not asked of PanGloss, so it costs no screen time and is no finding. */
export function vernacularWords(words: readonly RoutedWord[]): RoutedWord[] {
  const scripts = new Map<string, string[]>();
  return words.filter((w) => {
    const tags = w.languages ?? (w.lang ? [w.lang] : []);
    const key = tags.join("\u0001");
    let of = scripts.get(key);
    if (!of) {
      of = scriptsOfTags(tags);
      scripts.set(key, of);
    }
    return passesPrescreen(w.text, of);
  });
}

/** The longest stretch of text one `words` read covers, and the longest gap between two blocks it bridges (characters). */
const RUN_SPAN = 40_000;
const RUN_GAP = 4_000;

/** Index ranges [from, to) of `blocks` (in text order) that are read together: near each other and not too long. */
export function runsOf(blocks: readonly Block[]): [number, number][] {
  const out: [number, number][] = [];
  let from = 0;
  for (let i = 1; i <= blocks.length; i++) {
    const prev = blocks[i - 1] as Block;
    const next = blocks[i];
    if (
      !next ||
      next.start - prev.end > RUN_GAP ||
      next.end - (blocks[from] as Block).start > RUN_SPAN
    ) {
      out.push([from, i]);
      from = i;
    }
  }
  return blocks.length === 0 ? [] : out;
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

/**
 * Everything about spell checking that does not need `vscode` and is not the sweep's: the engine work for a slice of
 * blocks (`check`), the "PanGloss lacks check" state kept per project, and the lazy `suggest` for a quick fix. The
 * schedule, the order, the pauses and the placing of findings are the sweep's (`spell-sweep.ts`).
 */
export class SpellController<D extends SpellDoc> {
  readonly #deps: SpellControllerDeps<D>;
  // Per project: true when its loaded PanGloss lacks `check`. Decided only by an engine's answer.
  readonly #lacksCheck = new Map<string, boolean>();
  // Lines already written, so a persistent condition is logged once, not per keystroke. Cleared by a clean run.
  readonly #logged = new Set<string>();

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

  // Per document, the suggest requests a quick-fix menu has in flight.
  readonly #suggesting = new Map<string, Set<AbortController>>();

  /** An edit or a close ends the suggests asked for the old text: serve cancels them (#447). A scroll leaves them running. */
  cancelSuggests(key: string): void {
    const open = this.#suggesting.get(key);
    if (!open) return;
    this.#suggesting.delete(key);
    for (const c of open) c.abort();
  }

  /**
   * The engine work for one slice of blocks: the words of each block, the pre-screen, one check per project and
   * language set, and the answer by block key with the findings relative to their block's start. Undefined when
   * `signal` ended (an edit, a close, a new sweep): nothing is kept.
   */
  async check(
    doc: D,
    slice: readonly Block[],
    signal: AbortSignal,
    lane: "interactive" | "background",
  ): Promise<ReadonlyMap<string, BlockAnswer<SpellFinding>> | undefined> {
    this.#guessBanner();
    const blocks = [...slice].sort((a, b) => a.start - b.start);
    const blockOf = (offset: number): number => {
      let lo = 0;
      let hi = blocks.length - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const b = blocks[mid] as Block;
        if (offset < b.start) hi = mid - 1;
        else if (offset >= b.end) lo = mid + 1;
        else return mid;
      }
      return -1;
    };
    const per = blocks.map(() => ({
      accepted: new Map<string, { chars: number; words: number }>(),
      unknown: 0,
      projects: new Set<string>(),
      /** Projects of every word of the block, whether or not a source takes it. */
      wordProjects: new Set<string>(),
      checked: 0,
      findings: [] as SpellFinding[],
    }));
    // The words of runs of neighbouring blocks, one read each: a block is a line, a slice is many.
    const words: RoutedWord[] = [];
    const owner = new Map<RoutedWord, number>();
    for (const run of runsOf(blocks)) {
      const first = blocks[run[0]] as Block;
      const last = blocks[run[1] - 1] as Block;
      const got = await this.#deps.words(doc, signal, [first.start, last.end]);
      if (signal.aborted) return undefined;
      for (const w of vernacularWords(got)) {
        const i = blockOf(w.start);
        if (i < 0) continue;
        words.push(w);
        owner.set(w, i);
        per[i]?.wordProjects.add(w.project);
      }
    }
    const engines = new Map<string, SpellEngine>();
    for (const p of new Set(words.map((w) => w.project))) {
      const s = await this.#deps.spellOf(p);
      if (s) engines.set(p, s);
    }
    const noEngine = new Set(
      [...new Set(words.map((w) => w.project))].filter((p) => !engines.has(p)),
    );
    const flag = words.some((w) => w.dictionary) ? await this.#deps.dictionaryFlag?.() : false;
    if (signal.aborted) return undefined;
    const sourceOf = this.#deps.sourceOf;
    // The same filtered ordered set `suggest` is asked for (#180): a language with no usable source is not sent.
    const checkable = this.#bySource(words, engines, flag === true).map((w) => {
      if (!sourceOf || !w.lang || !w.languages || w.languages.length < 2) return w;
      const capable = engines.get(w.project)?.dictionariesAvailable === true || flag === true;
      const { languages: _all, ...rest } = w;
      const kept = orderedLanguages(w.project, w.lang, w.languages, sourceOf, capable);
      const out: RoutedWord = kept && kept.length > 1 ? { ...rest, languages: kept } : rest;
      owner.set(out, owner.get(w) as number);
      return out;
    });
    const seen = new Map<string, boolean>();
    for (const w of checkable) {
      const p = per[owner.get(w) as number];
      if (!p) continue;
      p.projects.add(w.project);
      p.checked++;
    }
    // The ignore list is applied after the verdict, so the same verdicts serve a changed list.
    const lists = new Map<string, ReadonlySet<string>>();
    for (const lang of new Set(checkable.map((w) => w.lang ?? ""))) {
      lists.set(lang, await this.#deps.ignored(doc, lang === "" ? undefined : lang));
      if (signal.aborted) return undefined;
    }
    const result = await findMisspellings(checkable, (p) => engines.get(p), {
      signal,
      lane,
      severity: this.#deps.settings().severity,
      // Follows the check's casePolicy (written-then-lower): ignoring "kitabu" covers "Kitabu".
      ignored: (lang, word) => {
        const l = lists.get(lang ?? "");
        const w = word.normalize("NFC");
        return l?.has(w) === true || l?.has(w.toLowerCase()) === true;
      },
      log: (line) => this.#logOnce(line),
      onAccepted: (w, v) => {
        const language = v.language ?? w.lang ?? w.languages?.[0];
        const p = per[owner.get(w) ?? -1];
        if (!language || !p) return;
        const e = p.accepted.get(language) ?? { chars: 0, words: 0 };
        e.chars += wordCharacters(w.text);
        e.words += 1;
        p.accepted.set(language, e);
      },
      onUnknown: (w) => {
        const p = per[owner.get(w) ?? -1];
        if (p) p.unknown++;
      },
      onUnavailable: (p) => seen.set(p, true),
      // One language group lacking `check` outweighs another that answered: unavailable wins.
      onAvailable: (p) => {
        if (!seen.has(p)) seen.set(p, false);
      },
    });
    // A cancelled run leaves things for the newer run to settle.
    if (!result || signal.aborted) return undefined;
    for (const [p, lacks] of seen) {
      // The note is written when a project turns unavailable, once, and again only after it was available.
      if (lacks && this.#lacksCheck.get(p) !== true)
        this.#deps.log(
          `Vern spell: not available for ${p}: this PanGloss's serve lacks the check op (needs a newer pin).`,
        );
      this.#lacksCheck.set(p, lacks);
    }
    if (seen.size > 0 && ![...seen.values()].includes(true)) this.#logged.clear();
    for (const f of result) {
      const i = blockOf(f.start);
      if (i >= 0) per[i]?.findings.push(shiftFinding(f, -(blocks[i] as Block).start));
    }
    const out = new Map<string, BlockAnswer<SpellFinding>>();
    blocks.forEach((b, i) => {
      const p = per[i] as (typeof per)[number];
      const flags: string[] = [];
      if ([...p.projects].some((q) => seen.get(q) === true)) flags.push("no-check");
      if ([...p.wordProjects].some((q) => noEngine.has(q))) flags.push("engine-unavailable");
      // A PanGloss without `check` accepted nothing because it answered nothing: no share, not an empty one.
      if (p.checked > 0 && [...p.projects].some((q) => seen.get(q) === false))
        flags.push("answered");
      const summary: BlockSummary = {
        accepted: [...p.accepted].map(([language, e]) => ({ language, ...e })),
        unknown: p.unknown,
        flags,
      };
      out.set(b.key, {
        findings: p.findings.sort((a, c) => a.start - c.start),
        summary,
      });
    });
    return out;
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
      }
    | undefined
  > {
    const f = this.#deps.findings(doc).find((x) => x.start === start && x.word === word);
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
    try {
      const spell = await this.#deps.spellOf(f.project);
      if (!spell) return { finding: f, fixes: [], ...none };
      return await this.#fixesOf(doc, f, word, spell, own.signal, none);
    } finally {
      signal?.removeEventListener("abort", onOuter);
      open.delete(own);
      if (open.size === 0 && this.#suggesting.get(doc.key) === open)
        this.#suggesting.delete(doc.key);
    }
  }

  async #fixesOf(
    doc: D,
    f: SpellFinding,
    word: string,
    spell: SpellEngine,
    signal: AbortSignal,
    none: { stems: StemOption[]; other: boolean; edit: boolean },
  ) {
    const port = f.category === "notRecognized" ? this.#deps.addedStems : undefined;
    // The stems are asked first: the serve answers in order, and a slow suggest ahead of them (10 to 19 s on a Tamil
    // word while the workspace is scanned) outlasts the 20 s VS Code gives a menu, whose cancel drops the stems too.
    const [stems, lookup] = await Promise.all([
      port ? spell.stemChoices(word, signal) : Promise.resolve(undefined),
      spell.suggestions(word, signal, await this.#suggestLanguages(f, spell)),
    ]);
    // An ask the person ended (a keystroke, a closed document) is not a failure and is not logged.
    if (lookup.kind === "stopped") return { finding: f, fixes: [], ...none };
    const fixes = quickFixes(lookup, word, (line) => this.#logOnce(line)).slice(0, MAX_FIXES);
    if (lookup.kind === "error" && lookup.error.code === "bad_request") {
      const line = `Vern spell: PanGloss refused the suggest request: ${lookup.error.message}`;
      // One warning per distinct message; the log keeps each distinct line once.
      if (!this.#logged.has(line)) this.#deps.suggestRefused?.(line);
      this.#logOnce(line);
    }
    if (!port) return { finding: f, fixes, ...none };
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
    return this.#deps
      .findings(doc)
      .flatMap((f) =>
        f.category === "wrongScript" && f.fix
          ? [{ start: f.start, end: f.end, word: f.word, replacement: f.fix.word }]
          : [],
      );
  }
}
