import type { AnalysisDetail, AnalyzeOptions, Result, WordAnalysis } from "@vern/engine";
import type { SelectionItem, SelectionState } from "@vern/ui/host";

/** What the controller needs of an engine: one call. Reuse of results is the engine's concern (CachingEngine). */
export interface Analyzer {
  analyze(word: string, opts?: AnalyzeOptions): Promise<Result<WordAnalysis>>;
  /** A finished cached result, synchronously; lets the cursor show a known word with no debounce. */
  peek?(word: string, detail?: AnalysisDetail): WordAnalysis | undefined;
  /** The grammar identity in force; a change means what the panel shows is stale. */
  readonly grammar?: string | undefined;
  onStateChange?(listener: () => void): () => void;
}

export interface ControllerOptions {
  /** Resolves the engine, or undefined when no project is open. */
  analyzer: () => Promise<Analyzer | undefined>;
  /** Called after every state change. */
  onChange: () => void;
  debounceMs?: number;
  /** Up to this many unique words get serial full detail; more get light only. */
  fullLimit?: number;
  /** Hard cap on the words one selection analyzes. */
  selectionCap?: number;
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
 * selection serially with progress. A newer request makes an older one stop and drop its results.
 */
export class AnalysisController {
  readonly state: ControllerState = { busy: false };
  private readonly opts: Required<Omit<ControllerOptions, "analyzer" | "onChange">> &
    Pick<ControllerOptions, "analyzer" | "onChange">;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** The engine last resolved, for the synchronous peek, and the grammar identity its results were shown under. */
  private current: Analyzer | undefined;
  private seenGrammar: string | undefined;
  private unwatch: (() => void) | undefined;
  private seq = 0;
  /** Generation of the selection or document run; a cursor move leaves a document run alone. */
  private runSeq = 0;
  /** "First N of M" for a capped run; stays while that run's list is shown. */
  private capNote: string | undefined;

  constructor(opts: ControllerOptions) {
    this.opts = { debounceMs: 150, fullLimit: 50, selectionCap: 5000, ...opts };
  }

  /** The cursor moved to `word` (or into no word). Waits for the debounce, then analyzes in full. */
  cursor(word: string | undefined): void {
    this.clearTimer();
    if (!word) return;
    const hit = this.current?.peek?.(word, "full");
    if (hit) {
      this.supersede();
      this.state.analysis = hit;
      this.state.busy = this.running();
      this.state.message = this.capNote;
      this.opts.onChange();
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

  /**
   * The text selection changed to these words (already split; this dedupes). `scope: "document"`
   * is a whole document: always a plain parse (L1), and a cursor move does not cancel it.
   */
  async selection(words: string[], opts: { scope?: "selection" | "document" } = {}): Promise<void> {
    this.clearTimer();
    const all = [...new Set(words)];
    const unique = all.slice(0, this.opts.selectionCap);
    if (unique.length === 0) return;
    const scope = opts.scope ?? "selection";
    this.capNote = undefined;
    this.supersede(true);
    const run = this.runSeq;
    const mode = scope === "selection" && unique.length <= this.opts.fullLimit ? "full" : "light";
    const items: SelectionItem[] = [];
    const sel: SelectionState = { items, mode, scope, done: 0, total: unique.length };
    this.state.selection = sel;
    this.state.message = undefined;
    this.state.busy = true;
    this.opts.onChange();
    const live = () => run === this.runSeq;
    const analyzer = await this.resolve();
    if (!live()) return;
    if (!analyzer) {
      this.finishRun(run, "No project is open.");
      return;
    }
    for (const word of unique) {
      const r = await analyzer.analyze(word, { detail: mode });
      if (!live()) return;
      if (!r.ok) {
        this.finishRun(run, r.error.message);
        return;
      }
      items.push({ word, analysis: r.value });
      sel.done++;
      if (mode === "full" || sel.done % LIGHT_NOTIFY_EVERY === 0) this.opts.onChange();
    }
    const first = mode === "full" ? items.find((i) => i.analysis.analyses.length > 0) : undefined;
    if (first) this.state.analysis = first.analysis;
    const cut = all.length - unique.length;
    if (cut > 0) this.capNote = `Showing the first ${unique.length} of ${all.length} words.`;
    this.finishRun(run, this.capNote);
  }

  /** The result for `word` at `detail`; used by hover and click. */
  async analyze(word: string, detail: AnalysisDetail = "full"): Promise<WordAnalysis | undefined> {
    const r = await this.lookup(word, detail);
    return r?.ok ? r.value : undefined;
  }

  /** Like `analyze`, but keeps the engine's error; undefined when no engine is available. */
  async lookup(
    word: string,
    detail: AnalysisDetail = "full",
  ): Promise<Result<WordAnalysis> | undefined> {
    const analyzer = await this.resolve();
    if (!analyzer) return undefined;
    return analyzer.analyze(word, { detail });
  }

  /** The engine, remembered so the cursor can peek and a grammar change under it is noticed. */
  private async resolve(): Promise<Analyzer | undefined> {
    const a = await this.opts.analyzer();
    if (a !== this.current) {
      this.unwatch?.();
      this.unwatch = undefined;
      this.current = a;
      this.seenGrammar = a?.grammar;
      this.unwatch = a?.onStateChange?.(() => this.grammarMayHaveChanged(a));
    }
    return a;
  }

  /** A reload under the same project path (a root or config change) makes the shown analysis stale: analyze it again. */
  private grammarMayHaveChanged(a: Analyzer): void {
    if (a !== this.current || a.grammar === this.seenGrammar) return;
    const before = this.seenGrammar;
    this.seenGrammar = a.grammar;
    // From "not ready" to a first grammar shows nothing stale.
    if (before === undefined) return;
    const shown = this.state.analysis?.word;
    this.invalidate();
    if (shown) void this.showNow(shown);
  }

  /** The engine or its settings changed: forget what the panel shows. */
  invalidate(): void {
    this.clearTimer();
    this.supersede(true);
    this.state.analysis = undefined;
    this.state.selection = undefined;
    this.capNote = undefined;
    this.state.message = undefined;
    this.opts.onChange();
  }

  dispose(): void {
    this.unwatch?.();
    this.clearTimer();
    this.supersede(true);
  }

  private async show1(word: string): Promise<WordAnalysis | undefined> {
    const seq = this.supersede();
    this.state.busy = true;
    this.state.message = undefined;
    this.opts.onChange();
    const analyzer = await this.resolve();
    if (seq !== this.seq) return undefined;
    if (!analyzer) {
      this.finish(seq, "No project is open.");
      return undefined;
    }
    const r = await analyzer.analyze(word, { detail: "full" });
    if (seq !== this.seq) return undefined;
    if (!r.ok) {
      this.finish(seq, r.error.message);
      return undefined;
    }
    this.state.analysis = r.value;
    this.finish(seq);
    return r.value;
  }

  private finish(seq: number, message?: string): void {
    if (seq !== this.seq) return;
    this.state.busy = this.running();
    this.state.message = message ?? this.capNote;
    this.opts.onChange();
  }

  private finishRun(run: number, message?: string): void {
    if (run !== this.runSeq) return;
    this.state.busy = false;
    this.state.message = message;
    this.opts.onChange();
  }

  /** A selection or document run is still going. */
  private running(): boolean {
    const sel = this.state.selection;
    return sel !== undefined && sel.done < sel.total;
  }

  /**
   * Starts a new request generation; older ones notice and stop. A cursor move (`run` false) ends a
   * selection run but not a document run: clicking in the editor must not abort the whole parse.
   * A new selection (`run` true) does end a document run: the user asked for something narrower.
   */
  private supersede(run = false): number {
    this.seq++;
    if (run || this.state.selection?.scope !== "document") {
      this.runSeq++;
      // The run's list stays on screen; its progress bar must not hang.
      const sel = this.state.selection;
      if (sel && sel.done < sel.total) sel.total = sel.done;
    }
    return this.seq;
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }
}
