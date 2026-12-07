import type { AnalysisDetail, AnalyzeOptions, Result, WordAnalysis } from "@vern/engine";
import type { SelectionItem, SelectionState } from "@vern/ui/host";

/** What the controller needs of an engine: one call. */
export interface Analyzer {
  analyze(word: string, opts?: AnalyzeOptions): Promise<Result<WordAnalysis>>;
}

export interface ControllerOptions {
  /** Resolves the engine, or undefined when no project is open. */
  analyzer: () => Promise<Analyzer | undefined>;
  /** Identifies the loaded grammar; the cache is keyed by it so a reload never serves stale words. */
  grammarKey: () => string | undefined;
  /** Called after every state change. */
  onChange: () => void;
  debounceMs?: number;
  /** Up to this many unique words get serial full detail; more get light only. */
  fullLimit?: number;
  /** Hard cap on the words one selection analyzes. */
  selectionCap?: number;
  cacheLimit?: number;
}

export interface ControllerState {
  analysis?: WordAnalysis;
  selection?: SelectionState;
  busy: boolean;
  message?: string;
}

/** Light progress is reported every this many words, so a long selection does not flood the webview. */
const LIGHT_NOTIFY_EVERY = 25;

/**
 * Drives the analysis panel (analysis.md, Proposed design): the cursor word after a debounce, a
 * selection serially with progress, results cached by word plus grammar. A newer request makes an
 * older one stop and drop its results.
 */
export class AnalysisController {
  readonly state: ControllerState = { busy: false };
  private readonly opts: Required<Omit<ControllerOptions, "analyzer" | "grammarKey" | "onChange">> &
    Pick<ControllerOptions, "analyzer" | "grammarKey" | "onChange">;
  private readonly cache = new Map<string, WordAnalysis>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private seq = 0;

  constructor(opts: ControllerOptions) {
    this.opts = { debounceMs: 150, fullLimit: 50, selectionCap: 5000, cacheLimit: 1000, ...opts };
  }

  /** The cursor moved to `word` (or into no word). Waits for the debounce, then analyzes in full. */
  cursor(word: string | undefined): void {
    this.clearTimer();
    if (!word) return;
    const shown = this.state.analysis;
    if (shown?.word === word && shown.detail === "full") {
      this.supersede();
      this.show(shown);
      return;
    }
    const cached = this.cached(word, "full");
    if (cached) {
      this.supersede();
      this.show(cached);
      return;
    }
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.show1(word);
    }, this.opts.debounceMs);
  }

  /** Show `word` in full now: a command, a click in the selection list, a hover's "open in panel". */
  async showNow(word: string): Promise<WordAnalysis | undefined> {
    this.clearTimer();
    return this.show1(word);
  }

  /** The text selection changed to these words (already split; this dedupes). */
  async selection(words: string[]): Promise<void> {
    this.clearTimer();
    const unique = [...new Set(words)].slice(0, this.opts.selectionCap);
    if (unique.length === 0) return;
    const seq = this.supersede();
    const mode = unique.length <= this.opts.fullLimit ? "full" : "light";
    const items: SelectionItem[] = [];
    const sel: SelectionState = { items, mode, done: 0, total: unique.length };
    this.state.selection = sel;
    this.state.message = undefined;
    this.state.busy = true;
    this.opts.onChange();
    const analyzer = await this.opts.analyzer();
    if (seq !== this.seq) return;
    if (!analyzer) {
      this.finish(seq, "No project is open.");
      return;
    }
    for (const word of unique) {
      const r = await this.get(analyzer, word, mode);
      if (seq !== this.seq) return;
      if (!r.ok) {
        this.finish(seq, r.error.message);
        return;
      }
      items.push({ word, analysis: r.value });
      sel.done++;
      if (mode === "full" || sel.done % LIGHT_NOTIFY_EVERY === 0) this.opts.onChange();
    }
    const first = mode === "full" ? items.find((i) => i.analysis.analyses.length > 0) : undefined;
    if (first) this.state.analysis = first.analysis;
    this.finish(seq);
  }

  /** A fresh result for `word` at `detail`, from the cache or the engine; used by hover and click. */
  async analyze(word: string, detail: AnalysisDetail = "full"): Promise<WordAnalysis | undefined> {
    const r = await this.lookup(word, detail);
    return r?.ok ? r.value : undefined;
  }

  /** Like `analyze`, but keeps the engine's error; undefined when no engine is available. */
  async lookup(
    word: string,
    detail: AnalysisDetail = "full",
  ): Promise<Result<WordAnalysis> | undefined> {
    const hit = this.cached(word, detail);
    if (hit) return { ok: true, value: hit };
    const analyzer = await this.opts.analyzer();
    if (!analyzer) return undefined;
    return this.get(analyzer, word, detail);
  }

  /** The grammar changed (reload): forget everything computed from the old one. */
  invalidate(): void {
    this.clearTimer();
    this.supersede();
    this.cache.clear();
    this.state.analysis = undefined;
    this.state.selection = undefined;
    this.state.message = undefined;
    this.opts.onChange();
  }

  dispose(): void {
    this.clearTimer();
    this.supersede();
  }

  private async show1(word: string): Promise<WordAnalysis | undefined> {
    const seq = this.supersede();
    const hit = this.cached(word, "full");
    if (hit) {
      this.show(hit);
      return hit;
    }
    this.state.busy = true;
    this.state.message = undefined;
    this.opts.onChange();
    const analyzer = await this.opts.analyzer();
    if (seq !== this.seq) return undefined;
    if (!analyzer) {
      this.finish(seq, "No project is open.");
      return undefined;
    }
    const r = await this.get(analyzer, word, "full");
    if (seq !== this.seq) return undefined;
    if (!r.ok) {
      this.finish(seq, r.error.message);
      return undefined;
    }
    this.state.analysis = r.value;
    this.finish(seq);
    return r.value;
  }

  private show(a: WordAnalysis): void {
    this.state.analysis = a;
    this.state.busy = false;
    this.state.message = undefined;
    this.opts.onChange();
  }

  private finish(seq: number, message?: string): void {
    if (seq !== this.seq) return;
    this.state.busy = false;
    this.state.message = message;
    this.opts.onChange();
  }

  /** Starts a new request generation; older ones notice and stop. */
  private supersede(): number {
    this.seq++;
    // A cursor move ends a selection run but keeps its list on screen; the bar must not hang.
    const sel = this.state.selection;
    if (sel && sel.done < sel.total) sel.total = sel.done;
    return this.seq;
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }

  private key(word: string, detail: AnalysisDetail): string | undefined {
    const g = this.opts.grammarKey();
    return g === undefined ? undefined : `${g}\0${detail}\0${word}`;
  }

  /** A full result satisfies a light request. */
  private cached(word: string, detail: AnalysisDetail): WordAnalysis | undefined {
    const full = this.key(word, "full");
    const hit = full ? this.cache.get(full) : undefined;
    if (hit) return hit;
    if (detail === "full") return undefined;
    const light = this.key(word, "light");
    return light ? this.cache.get(light) : undefined;
  }

  private async get(
    analyzer: Analyzer,
    word: string,
    detail: AnalysisDetail,
  ): Promise<Result<WordAnalysis>> {
    const hit = this.cached(word, detail);
    if (hit) return { ok: true, value: hit };
    const key = this.key(word, detail);
    const r = await analyzer.analyze(word, { detail });
    // Only cache what the grammar in force at the start produced.
    if (r.ok && key && key === this.key(word, detail)) this.remember(key, r.value);
    return r;
  }

  private remember(key: string, value: WordAnalysis): void {
    this.cache.delete(key);
    this.cache.set(key, value);
    while (this.cache.size > this.opts.cacheLimit) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
    }
  }
}
