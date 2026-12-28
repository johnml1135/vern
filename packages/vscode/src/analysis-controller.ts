import type { AnalysisDetail, AnalyzeOptions, Result, WordAnalysis } from "@vern/engine";
import type { SelectionItem, SelectionState } from "@vern/ui/host";

/** What the controller needs of an engine: one call. Reuse of results is the engine's concern (CachingEngine). */
export interface Analyzer {
  analyze(word: string, opts?: AnalyzeOptions): Promise<Result<WordAnalysis>>;
  /** A finished cached result, synchronously; lets the cursor show a known word with no debounce. */
  peek?(word: string): WordAnalysis | undefined;
  /** The grammar identity in force; a change means what the panel shows is stale. */
  readonly grammar?: string | undefined;
  onStateChange?(listener: () => void): () => void;
  /** Heard when PanGloss takes new Added stems. */
  onLexicon?(listener: () => void): () => void;
}

/** A word and the project whose grammar analyses it (#95); absent, the open project. */
export interface Target {
  word: string;
  project?: string | undefined;
}

export interface ControllerOptions {
  /** Resolves the engine of a project (the open one when none is named), or undefined when it is not available. */
  analyzer: (project?: string) => Promise<Analyzer | undefined>;
  /** Called after every state change. */
  onChange: () => void;
  debounceMs?: number;
  /** False for a project path that is no longer open (a reload replaced its copy, #336); its analysis is not shown again. Default: every project is. */
  stillOpen?: (project?: string) => boolean;
  /** False while nothing shows the panel; asked before a word is analyzed again. It may `invalidate` first. */
  visible?: () => boolean;
  /** Called when an engine reports new Added stems (`onLexicon`), before `onChange` or re-analysis runs. */
  onLexicon?: (project?: string) => void;
  /** Up to this many unique words get serial full detail; more get light only. */
  fullLimit?: number;
  /** Hard cap on the words one selection analyzes. */
  selectionCap?: number;
}

export interface ControllerState {
  analysis?: WordAnalysis;
  /** The project `analysis` came from; undefined for the open project. */
  analysisProject?: string | undefined;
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
  private readonly opts: Required<Omit<ControllerOptions, "analyzer" | "onChange" | "onLexicon">> &
    Pick<ControllerOptions, "analyzer" | "onChange" | "onLexicon">;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** The engine last resolved per project, for the synchronous peek, and the grammar identity its results were shown under. */
  private readonly engines = new Map<
    string,
    { analyzer: Analyzer | undefined; seenGrammar: string | undefined; unwatch?: () => void }
  >();

  private seq = 0;
  /** The word being analyzed for the panel now; current only while `seq` is still the newest request. */
  #tracing: { seq: number; word: string; project: string } | undefined;
  /** The Added stems changed since the shown word was last asked for: it is asked once more (`catchUp`). */
  private stale = false;
  /** Generation of the selection or document run; a cursor move leaves a document run alone. */
  private runSeq = 0;
  /** "First N of M" for a capped run; stays while that run's list is shown. */
  private capNote: string | undefined;

  constructor(opts: ControllerOptions) {
    this.opts = {
      debounceMs: 150,
      fullLimit: 50,
      selectionCap: 5000,
      stillOpen: () => true,
      visible: () => true,
      ...opts,
    };
  }

  /** Counts the requests a person made (a command, a click): a cursor move read before one must not undo it. */
  #asked = 0;
  /**
   * Explicit requests still being answered, each with the origin it was made from (the editor and selection of the
   * command, or undefined when unknown). The caret events such a request raises itself (a panel opening) come from
   * that same origin and are not the person's; a caret event from another origin is a real move and wins.
   */
  #pending: (string | undefined)[] = [];

  /** True when a caret event from `origin` is the echo of a request still being answered. */
  #isEcho(origin: string | undefined): boolean {
    return this.#pending.some((o) => o === undefined || o === origin);
  }

  /** The count of explicit requests so far; a caret follow takes it when the caret moved and passes it to `cursor`. */
  get asked(): number {
    return this.#asked;
  }

  /**
   * The cursor moved to `word` (or into no word). Waits for the debounce, then analyzes in full.
   * `since` is `asked` when the caret moved: if a request has been made since, the word read for that move is old news.
   */
  cursor(word: string | undefined, project?: string, since?: number, origin?: string): void {
    if (since !== undefined && (since !== this.#asked || this.#isEcho(origin))) return;
    this.clearTimer();
    // The word waited for is not coming, so a repeat owed to the shown one is due.
    if (!word) {
      this.catchUp();
      return;
    }
    const hit = this.engines.get(project ?? "")?.analyzer?.peek?.(word);
    if (hit) {
      this.supersede();
      this.state.analysis = hit;
      this.state.analysisProject = project;
      this.state.busy = this.running();
      this.state.message = this.capNote;
      // The cache is emptied when the stems change, so a hit is current.
      this.stale = false;
      this.opts.onChange();
      return;
    }
    // Still being traced: its answer paints the panel, and a second trace would only queue behind it.
    const tracing = this.#tracing;
    if (tracing?.seq === this.seq && tracing.word === word && tracing.project === (project ?? ""))
      return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.show1(word, project);
    }, this.opts.debounceMs);
  }

  /** Show `word` in full now: a command, a click in the selection list, a hover's "open in panel". */
  async showNow(
    word: string,
    project?: string,
    origin?: string,
    /** Runs once the answer is in, while the request still counts as pending (a panel opening here raises echoes). */
    afterAnswer?: () => void,
  ): Promise<WordAnalysis | undefined> {
    this.#asked++;
    this.#pending.push(origin);
    this.clearTimer();
    try {
      const answer = await this.show1(word, project);
      afterAnswer?.();
      return answer;
    } finally {
      this.#pending.splice(this.#pending.indexOf(origin), 1);
    }
  }

  /**
   * The text selection changed to these words (already split; this dedupes). `scope: "document"`
   * is a whole document: always a plain parse (L1), and a cursor move does not cancel it.
   */
  async selection(
    words: readonly Target[],
    opts: {
      scope?: "selection" | "document";
      since?: number;
      origin?: string;
      skippedNoLanguage?: number;
    } = {},
  ): Promise<void> {
    if (opts.since !== undefined && (opts.since !== this.#asked || this.#isEcho(opts.origin)))
      return;
    if (opts.since === undefined) this.#asked++;
    this.clearTimer();
    // One entry per (project, word): the same spelling in two languages is two words with their own analyses.
    const first = new Map<string, Target>();
    for (const t of words) {
      const key = `${t.project ?? ""}\u0000${t.word}`;
      if (!first.has(key)) first.set(key, t);
    }
    const all = [...first.values()];
    const unique = all.slice(0, this.opts.selectionCap);
    if (unique.length === 0) return;
    const scope = opts.scope ?? "selection";
    const skipped =
      opts.skippedNoLanguage && opts.skippedNoLanguage > 0 ? opts.skippedNoLanguage : undefined;
    this.capNote = undefined;
    this.supersede(true);
    const run = this.runSeq;
    const mode = scope === "selection" && unique.length <= this.opts.fullLimit ? "full" : "light";
    const items: SelectionItem[] = [];
    const sel: SelectionState = {
      items,
      mode,
      scope,
      done: 0,
      total: unique.length,
      ...(skipped !== undefined ? { skippedNoLanguage: skipped } : {}),
    };
    this.state.selection = sel;
    this.state.message = undefined;
    this.state.busy = true;
    this.opts.onChange();
    const live = () => run === this.runSeq;
    for (const { word, project } of unique) {
      const analyzer = await this.resolve(project);
      if (!live()) return;
      if (!analyzer) {
        this.finishRun(run, "The engine for this word's project is not available.");
        return;
      }
      const r = await analyzer.analyze(word, { detail: mode });
      if (!live()) return;
      if (!r.ok) {
        this.finishRun(run, r.error.message);
        return;
      }
      items.push({ word, analysis: r.value, ...(project ? { project } : {}) });
      sel.done++;
      if (mode === "full" || sel.done % LIGHT_NOTIFY_EVERY === 0) this.opts.onChange();
    }
    const shown = mode === "full" ? items.find((i) => i.analysis.analyses.length > 0) : undefined;
    if (shown) {
      this.state.analysis = shown.analysis;
      this.state.analysisProject = shown.project;
    }
    const cut = all.length - unique.length;
    if (cut > 0) this.capNote = `Showing the first ${unique.length} of ${all.length} words.`;
    this.finishRun(run, this.capNote);
  }

  /** The result for `word` at `detail`; used by hover and click. */
  async analyze(
    word: string,
    detail: AnalysisDetail = "full",
    project?: string,
  ): Promise<WordAnalysis | undefined> {
    const r = await this.lookup(word, detail, project);
    return r?.ok ? r.value : undefined;
  }

  /** Like `analyze`, but keeps the engine's error; undefined when no engine is available or `signal` aborts. */
  async lookup(
    word: string,
    detail: AnalysisDetail = "full",
    project?: string,
    signal?: AbortSignal,
  ): Promise<Result<WordAnalysis> | undefined> {
    if (signal?.aborted) return undefined;
    const analyzer = await this.resolve(project);
    if (!analyzer || signal?.aborted) return undefined;
    return analyzer.analyze(word, { detail, ...(signal ? { signal } : {}) });
  }

  /** The engine of `project`, remembered so the cursor can peek and a grammar change under it is noticed. */
  private async resolve(project?: string): Promise<Analyzer | undefined> {
    const a = await this.opts.analyzer(project);
    const key = project ?? "";
    const known = this.engines.get(key);
    if (known?.analyzer !== a || !known) {
      known?.unwatch?.();
      const entry: {
        analyzer: Analyzer | undefined;
        seenGrammar: string | undefined;
        unwatch?: () => void;
      } = { analyzer: a, seenGrammar: a?.grammar };
      const unwatch = [
        a?.onStateChange?.(() => this.grammarMayHaveChanged(key, a)),
        a?.onLexicon?.(() => this.stemsChanged(key, a)),
      ];
      entry.unwatch = () => {
        for (const stop of unwatch) stop?.();
      };
      this.engines.set(key, entry);
    }
    return a;
  }

  /** A reload under the same project path (a root or config change) makes the shown analysis stale: analyze it again. */
  private grammarMayHaveChanged(key: string, a: Analyzer): void {
    const entry = this.engines.get(key);
    if (!entry || a !== entry.analyzer || a.grammar === entry.seenGrammar) return;
    const before = entry.seenGrammar;
    entry.seenGrammar = a.grammar;
    // From "not ready" to a first grammar shows nothing stale.
    if (before === undefined) return;
    const shown = this.state.analysis?.word;
    const shownProject = this.state.analysisProject;
    this.invalidate();
    // A reload moved the project to a new copy: asking the old path again would only supersede a request already
    // made against the new one. The panel stays cleared until the person (or the next request) asks.
    if (shown && (shownProject ?? "") === key && this.opts.stillOpen(shownProject))
      void this.showNow(shown, shownProject);
  }

  /** PanGloss holds other Added stems in `key`'s project: what was asked before may no longer hold. */
  private stemsChanged(key: string, a: Analyzer): void {
    if (this.engines.get(key)?.analyzer !== a) return;
    this.opts.onLexicon?.(key || undefined);
    this.markStemsChanged((p) => (p ?? "") === key);
  }

  /**
   * A roots file changed on disk without an engine `onLexicon` event (e.g. no serve was running): mark matching
   * selection items as outdated and re-analyze the shown word when the panel is visible (or when next opened).
   */
  rootsChanged(match: (project?: string) => boolean): void {
    this.markStemsChanged(match);
  }

  private markStemsChanged(match: (project?: string) => boolean): void {
    const sel = this.state.selection;
    if (sel && (sel.done < sel.total || sel.items.some((i) => match(i.project)))) {
      sel.stemsChanged = true;
      this.opts.onChange();
    }
    // A word not yet answered may become the shown one, so it is owed a second asking too.
    if (
      !this.state.busy &&
      (this.state.analysis === undefined || !match(this.state.analysisProject))
    )
      return;
    this.stale = true;
    this.catchUp();
  }

  /**
   * Analyzes the shown word again if the Added stems changed since it was asked for, once however often they did.
   * Waits for the running request and for the panel to be shown; drops a project that is no longer open.
   */
  catchUp(): void {
    if (!this.stale || this.state.busy || this.timer !== undefined || !this.opts.visible()) return;
    this.stale = false;
    const word = this.state.analysis?.word;
    const project = this.state.analysisProject;
    if (word === undefined) return;
    if (this.opts.stillOpen(project)) void this.show1(word, project);
    else this.invalidate();
  }

  /** The engine or its settings changed: forget what the panel shows. */
  invalidate(): void {
    // Detach old engine listeners too so a switched-out open project cannot emit `onLexicon(undefined)` later.
    for (const e of this.engines.values()) e.unwatch?.();
    this.engines.clear();
    this.clearTimer();
    this.supersede(true);
    this.state.analysis = undefined;
    this.state.analysisProject = undefined;
    this.state.selection = undefined;
    this.capNote = undefined;
    this.state.message = undefined;
    this.stale = false;
    this.opts.onChange();
  }

  dispose(): void {
    for (const e of this.engines.values()) e.unwatch?.();
    this.clearTimer();
    this.supersede(true);
  }

  private async show1(word: string, project?: string): Promise<WordAnalysis | undefined> {
    const seq = this.supersede();
    this.#tracing = { seq, word, project: project ?? "" };
    try {
      this.state.busy = true;
      this.state.message = undefined;
      this.opts.onChange();
      const analyzer = await this.resolve(project);
      if (seq !== this.seq) return undefined;
      if (!analyzer) {
        this.finish(seq, "No project is open.");
        return undefined;
      }
      // Asked from here on, so only a later change of the stems calls for another asking.
      this.stale = false;
      const r = await analyzer.analyze(word, { detail: "full" });
      if (seq !== this.seq) return undefined;
      if (!r.ok) {
        this.finish(seq, r.error.message);
        return undefined;
      }
      this.state.analysis = r.value;
      this.state.analysisProject = project;
      this.finish(seq);
      return r.value;
    } finally {
      // Also on a throw, or the caret would skip this word from then on. A newer request keeps its own.
      if (this.#tracing?.seq === seq) this.#tracing = undefined;
    }
  }

  private finish(seq: number, message?: string): void {
    if (seq !== this.seq) return;
    this.state.busy = this.running();
    this.state.message = message ?? this.capNote;
    this.opts.onChange();
    this.catchUp();
  }

  private finishRun(run: number, message?: string): void {
    if (run !== this.runSeq) return;
    this.state.busy = false;
    this.state.message = message;
    this.opts.onChange();
    this.catchUp();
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

/** Where a command was made from: a document and a selection. Caret events from the same place are the command's own. */
export function caretOrigin(
  uri: string,
  start: { line: number; character: number },
  end: { line: number; character: number },
): string {
  return `${uri}#${start.line}:${start.character}-${end.line}:${end.character}`;
}
