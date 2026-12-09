import type { RoutedWord, SpellEngine, SpellSource } from "@vern/engine";
import { LatestOnly } from "./latest-only.ts";
import {
  findMisspellings,
  type QuickFix,
  quickFixes,
  type SeveritySettings,
  type SpellFinding,
  scriptQuickFix,
} from "./spell-checker.ts";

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
  /** A document with more distinct vernacular words than this is not checked (one quiet note). */
  maxWords: number;
}

export interface SpellControllerDeps<D extends SpellDoc> {
  settings(): SpellSettings;
  /** The document is one Vern reads as vernacular, there is a project, and the scheme is checkable. */
  eligible(doc: D): boolean;
  /** Every vernacular word of the document with its project (quiet). */
  words(doc: D, signal: AbortSignal): Promise<RoutedWord[]>;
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
  /** Show the findings of the latest finished run for the document. */
  publish(doc: D, findings: readonly SpellFinding[]): void;
  clear(doc: D): void;
  /** A line for the output channel (never a popup). */
  log(line: string): void;
}

/**
 * Everything about spell checking that does not need `vscode`: one `LatestOnly` per document (debounce, a new
 * edit aborts the run in flight), the off switch, the "PanGloss lacks check" state kept per project, and the
 * lazy `suggest` for a quick fix. Refreshes go through the same runners, so they cannot race an edit.
 */
export class SpellController<D extends SpellDoc> {
  readonly #deps: SpellControllerDeps<D>;
  readonly #runners = new Map<string, LatestOnly>();
  readonly #found = new Map<string, SpellFinding[]>();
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

  #logOnce(line: string): void {
    if (this.#logged.has(line)) return;
    this.#logged.add(line);
    this.#deps.log(line);
  }

  findings(key: string): readonly SpellFinding[] {
    return this.#found.get(key) ?? [];
  }

  /** Check `doc` after the debounce (or `delayMs`). A document that is not eligible is cleared and gets no runner. */
  schedule(doc: D, delayMs?: number): void {
    if (!this.#deps.settings().enabled || !this.#deps.eligible(doc)) {
      this.close(doc);
      this.#deps.clear(doc);
      return;
    }
    const r = this.#runners.get(doc.key) ?? new LatestOnly(this.#deps.settings().debounceMs);
    this.#runners.set(doc.key, r);
    r.run((signal) => this.#check(doc, signal), delayMs);
  }

  /** Recheck every document now, through the runners (an edit during it replaces it). */
  refresh(docs: readonly D[]): void {
    for (const d of docs) this.schedule(d, 0);
  }

  /** Forget a closed document. */
  close(doc: D): void {
    this.forget(doc.key);
  }

  /** Forget a document by key (closed, deleted or renamed away): its pending run is cancelled and a late result is dropped. */
  forget(key: string): void {
    this.#runners.get(key)?.cancel();
    this.#runners.delete(key);
    this.#found.delete(key);
  }

  /** The debounce setting changed: runners keep their delay, so drop them (in-flight runs are aborted). */
  resetRunners(): void {
    for (const r of this.#runners.values()) r.cancel();
    this.#runners.clear();
  }

  dispose(): void {
    this.resetRunners();
  }

  async #check(doc: D, signal: AbortSignal): Promise<void> {
    const version = doc.version;
    const words = await this.#deps.words(doc, signal);
    if (signal.aborted || !this.#runners.has(doc.key)) return;
    const { maxWords } = this.#deps.settings();
    if (new Set(words.map((w) => w.text)).size > maxWords) {
      // The cap: whole files over it are skipped, not partly checked.
      this.#logOnce(
        `Vern spell: ${doc.key} has more than ${maxWords} distinct words; not checked (vern.spell.maxWords).`,
      );
      this.#found.delete(doc.key);
      this.#deps.clear(doc);
      return;
    }
    const engines = new Map<string, SpellEngine>();
    for (const p of new Set(words.map((w) => w.project))) {
      const s = await this.#deps.spellOf(p);
      if (s) engines.set(p, s);
    }
    const flag = words.some((w) => w.dictionary) ? await this.#deps.dictionaryFlag?.() : false;
    if (signal.aborted) return;
    const checkable = this.#bySource(words, engines, flag === true);
    const seen = new Map<string, boolean>();
    // The ignore list is applied after the verdict, so the same verdicts serve a changed list.
    const lists = new Map<string, ReadonlySet<string>>();
    for (const lang of new Set(checkable.map((w) => w.lang ?? ""))) {
      lists.set(lang, await this.#deps.ignored(doc, lang === "" ? undefined : lang));
      if (signal.aborted) return;
    }
    const result = await findMisspellings(checkable, (p) => engines.get(p), {
      signal,
      severity: this.#deps.settings().severity,
      // Follows the check's casePolicy (written-then-lower): ignoring "kitabu" covers "Kitabu".
      ignored: (lang, word) => {
        const l = lists.get(lang ?? "");
        const w = word.normalize("NFC");
        return l?.has(w) === true || l?.has(w.toLowerCase()) === true;
      },
      log: (line) => this.#logOnce(line),
      onUnavailable: (p) => seen.set(p, true),
      // One language group lacking `check` outweighs another that answered: unavailable wins.
      onAvailable: (p) => {
        if (!seen.has(p)) seen.set(p, false);
      },
    });
    // A cancelled run, or a document that changed meanwhile, leaves things for the newer run to settle.
    if (!result || signal.aborted || doc.version !== version || !this.#runners.has(doc.key)) return;
    for (const [p, lacks] of seen) {
      // The note is written when a project turns unavailable, once, and again only after it was available.
      if (lacks && this.#lacksCheck.get(p) !== true)
        this.#deps.log(
          `Vern spell: not available for ${p}: this PanGloss's serve lacks the check op (needs a newer pin).`,
        );
      this.#lacksCheck.set(p, lacks);
    }
    if (seen.size > 0 && ![...seen.values()].includes(true)) this.#logged.clear();
    this.#found.set(doc.key, result);
    this.#deps.publish(doc, result);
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
   * The finding at `start` (the text is `word`) with its quick fixes. This is the only place `suggest` is asked,
   * and not for a wrong-script word, whose fix came with the verdict. Matches on position and text, so a
   * diagnostic left over from before an edit cannot reach another word's project.
   */
  async fixesFor(
    doc: D,
    start: number,
    word: string,
    signal?: AbortSignal,
  ): Promise<{ finding: SpellFinding; fixes: QuickFix[] } | undefined> {
    const f = this.#found.get(doc.key)?.find((x) => x.start === start && x.word === word);
    if (!f) return undefined;
    if (f.category === "wrongScript") {
      const fix = scriptQuickFix(f);
      return { finding: f, fixes: fix ? [fix] : [] };
    }
    const spell = await this.#deps.spellOf(f.project);
    if (!spell) return { finding: f, fixes: [] };
    const fixes = quickFixes(
      await spell.suggestions(word, signal, f.lang ? [f.lang] : undefined),
      word,
      (line) => this.#logOnce(line),
    );
    return { finding: f, fixes };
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
