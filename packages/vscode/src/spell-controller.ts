import type { RoutedWord, SpellEngine } from "@vern/engine";
import { LatestOnly } from "./latest-only.ts";
import {
  findMisspellings,
  type IncompleteSeverity,
  type QuickFix,
  quickFixes,
  type SpellFinding,
} from "./spell-checker.ts";

/** A document as the controller sees it: a stable key and a version that changes with every edit. */
export interface SpellDoc {
  readonly key: string;
  readonly version: number;
}

export interface SpellSettings {
  enabled: boolean;
  incomplete: IncompleteSeverity;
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
    this.#runners.get(doc.key)?.cancel();
    this.#runners.delete(doc.key);
    this.#found.delete(doc.key);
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
    const seen = new Map<string, boolean>();
    const result = await findMisspellings(words, (p) => engines.get(p), {
      signal,
      incomplete: this.#deps.settings().incomplete,
      log: (line) => this.#logOnce(line),
      onUnavailable: (p) => seen.set(p, true),
      onAvailable: (p) => seen.set(p, false),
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
   * The quick fixes of the word at `start` (the text is `word`). This is the only place `suggest` is asked.
   * Matches on position and text, so a diagnostic left over from before an edit cannot reach another word's project.
   */
  async fixesFor(
    doc: D,
    start: number,
    word: string,
    signal?: AbortSignal,
  ): Promise<QuickFix[] | undefined> {
    const f = this.#found.get(doc.key)?.find((x) => x.start === start && x.word === word);
    if (!f) return undefined;
    const spell = await this.#deps.spellOf(f.project);
    if (!spell) return undefined;
    return quickFixes(
      await spell.suggestions(word, signal, f.lang ? [f.lang] : undefined),
      word,
      (line) => this.#logOnce(line),
    );
  }
}
