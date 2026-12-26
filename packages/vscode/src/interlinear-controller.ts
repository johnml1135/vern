import type { PanGlossEngine, Result, RoutedRead, SourceFile, WordAnalysis } from "@vern/engine";
import type { WsInfo } from "@vern/fieldworks/types";
import {
  type Headwords,
  type InterlinearDocPayload,
  type InterlinearGlossesPayload,
  type InterlinearMode,
  type InterlinearSpan,
  type InterlinearStatusPayload,
  type InterlinearWordState,
  wordKey,
  wordStateFromAnalysis,
} from "@vern/ui/host";

export interface InterlinearDocSnapshot {
  uri: string;
  version: number;
  text: string;
  languageId?: string;
  fsPath: string;
}

export interface InterlinearControllerDeps {
  hasProject(): boolean;
  projectName(): string | undefined;
  routeWords(file: SourceFile, signal: AbortSignal): Promise<Result<RoutedRead>>;
  analyzeWord(
    project: string,
    word: string,
    signal: AbortSignal,
  ): Promise<Result<WordAnalysis> | undefined>;
  wsOf(project: string): readonly WsInfo[];
  headwordsOf(
    project: string,
    analysis: WordAnalysis,
    ws: readonly WsInfo[],
    signal: AbortSignal,
  ): Promise<Headwords>;
  mode(): InterlinearMode;
  pushDoc(payload: InterlinearDocPayload): void;
  pushGlosses(payload: InterlinearGlossesPayload): void;
  pushStatus(payload: InterlinearStatusPayload): void;
  applyEdit(edit: { version: number; start: number; end: number; text: string }): Promise<boolean>;
  closeEditor(): Promise<void>;
  setModeConfig(mode: InterlinearMode): Promise<void>;
  /** Extra lines above/below the viewport to analyze eagerly. */
  marginLines?: number;
  /** Number of analyzed wordforms per streamed `interlinear.glosses` push. */
  batchSize?: number;
}

const DEFAULT_MARGIN_LINES = 40;
const DEFAULT_BATCH_SIZE = 10;

function computeLineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) starts.push(i + 1);
  }
  return starts;
}

function lineOfOffset(lineStarts: readonly number[], offset: number): number {
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if ((lineStarts[mid] ?? 0) <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/**
 * Coordinates one interlinear editor document without importing `vscode`: routes vernacular word
 * spans via `@vern/extract` + `LanguageHost`, analyzes visible-line wordforms first via PanGloss
 * `CachingEngine.analyze` + batched `lexiconEntry`, cancels stale batches, and version-checks edits.
 */
export class InterlinearController {
  private readonly deps: InterlinearControllerDeps;
  private readonly marginLines: number;
  private readonly batchSize: number;

  private doc: InterlinearDocSnapshot | undefined;
  private spans: InterlinearSpan[] = [];
  private lineStarts: number[] = [0];
  private visibleRange = { startLine: 0, endLine: 120 };
  private readonly glossCache = new Map<string, InterlinearWordState>();
  private abort: AbortController | undefined;
  private gen = 0;
  private generation = 0;
  private lastError: string | undefined;
  private disposed = false;

  constructor(deps: InterlinearControllerDeps) {
    this.deps = deps;
    this.marginLines = deps.marginLines ?? DEFAULT_MARGIN_LINES;
    this.batchSize = deps.batchSize ?? DEFAULT_BATCH_SIZE;
  }

  get version(): number | undefined {
    return this.doc?.version;
  }

  get currentGeneration(): number {
    return this.generation;
  }

  async updateDoc(snapshot: InterlinearDocSnapshot): Promise<void> {
    if (this.disposed) return;
    this.doc = snapshot;
    this.lineStarts = computeLineStarts(snapshot.text);
    this.cancelInFlight();
    const myGen = ++this.gen;
    const ctrl = new AbortController();
    this.abort = ctrl;

    if (!this.deps.hasProject()) {
      this.spans = [];
      this.glossCache.clear();
      this.lastError = undefined;
      this.generation++;
      this.pushCurrentDoc();
      this.deps.pushGlosses({
        generation: this.generation,
        version: snapshot.version,
        reset: true,
        entries: {},
      });
      this.deps.pushStatus({ busy: false, glossed: 0, total: 0 });
      return;
    }

    const file: SourceFile = {
      path: snapshot.fsPath,
      text: snapshot.text,
      ...(snapshot.languageId ? { languageId: snapshot.languageId } : {}),
    };

    const routed = await this.deps.routeWords(file, ctrl.signal);
    if (this.disposed || ctrl.signal.aborted || myGen !== this.gen) return;

    if (!routed.ok) {
      this.spans = [];
      this.lastError = routed.error.message;
      this.pushCurrentDoc();
      this.deps.pushStatus({
        busy: false,
        glossed: 0,
        total: 0,
        message: routed.error.message,
      });
      return;
    }

    this.lastError = undefined;
    this.spans = routed.value.words.map((w) => ({
      start: w.start,
      end: w.end,
      text: w.text,
      project: w.project,
      ...(w.lang ? { lang: w.lang } : {}),
      key: wordKey(w.project, w.lang, w.text),
    }));

    this.pushCurrentDoc();
    this.pushCachedForCurrentSpans();
    await this.analyzePending(myGen, this.generation, ctrl.signal);
  }

  setVisibleLines(startLine: number, endLine: number): void {
    if (this.disposed) return;
    const nextStart = Math.max(0, startLine);
    const nextEnd = Math.max(nextStart, endLine);
    if (nextStart === this.visibleRange.startLine && nextEnd === this.visibleRange.endLine) {
      return;
    }
    this.visibleRange = { startLine: nextStart, endLine: nextEnd };
    if (!this.doc || !this.deps.hasProject()) return;
    // Only restart if there are still unanalyzed spans in the newly visible window.
    if (this.hasPendingInWindow(nextStart, nextEnd)) {
      this.cancelInFlight();
      const myGen = ++this.gen;
      const ctrl = new AbortController();
      this.abort = ctrl;
      void this.analyzePending(myGen, this.generation, ctrl.signal);
    }
  }

  async handleEdit(edit: {
    version: number;
    start: number;
    end: number;
    text: string;
  }): Promise<boolean> {
    if (this.disposed || !this.doc) return false;
    if (edit.version !== this.doc.version) return false;
    if (edit.start < 0 || edit.end < edit.start || edit.end > this.doc.text.length) return false;
    return this.deps.applyEdit(edit);
  }

  refreshMode(): void {
    if (this.disposed || !this.doc) return;
    this.pushCurrentDoc();
    this.pushCachedForCurrentSpans();
    const { glossed, total } = this.counts();
    this.deps.pushStatus({
      busy: this.abort !== undefined,
      glossed,
      total,
      ...(this.lastError ? { message: this.lastError } : {}),
    });
  }

  setMode(mode: InterlinearMode): Promise<void> {
    return this.deps.setModeConfig(mode);
  }

  close(): Promise<void> {
    return this.deps.closeEditor();
  }

  invalidate(): void {
    this.cancelInFlight();
    this.glossCache.clear();
    this.lastError = undefined;
    this.generation++;
    if (!this.disposed && this.doc) {
      this.deps.pushGlosses({
        generation: this.generation,
        version: this.doc.version,
        reset: true,
        entries: {},
      });
      void this.updateDoc(this.doc);
    }
  }

  dispose(): void {
    this.disposed = true;
    this.cancelInFlight();
    this.glossCache.clear();
  }

  private cancelInFlight(): void {
    if (this.abort) {
      this.abort.abort();
      this.abort = undefined;
    }
  }

  private pushCurrentDoc(): void {
    if (!this.doc) return;
    const project = this.deps.hasProject() ? this.deps.projectName() : undefined;
    this.deps.pushDoc({
      uri: this.doc.uri,
      version: this.doc.version,
      text: this.doc.text,
      spans: this.spans,
      mode: this.deps.mode(),
      hasProject: this.deps.hasProject(),
      ...(project ? { project } : {}),
    });
  }

  private pushCachedForCurrentSpans(): void {
    if (!this.doc || this.spans.length === 0) return;
    const entries: Record<string, InterlinearWordState> = {};
    let count = 0;
    for (const s of this.spans) {
      const hit = this.glossCache.get(s.key);
      if (hit && !(s.key in entries)) {
        entries[s.key] = hit;
        count++;
      }
    }
    if (count > 0) {
      this.deps.pushGlosses({
        generation: this.generation,
        version: this.doc.version,
        entries,
      });
    }
  }

  private uniqueSpanKeys(): { key: string; project: string; word: string; inWindow: boolean }[] {
    const winStart = Math.max(0, this.visibleRange.startLine - this.marginLines);
    const winEnd = this.visibleRange.endLine + this.marginLines;
    const byKey = new Map<
      string,
      { key: string; project: string; word: string; inWindow: boolean }
    >();
    for (const s of this.spans) {
      const line = lineOfOffset(this.lineStarts, s.start);
      const inWindow = line >= winStart && line <= winEnd;
      const existing = byKey.get(s.key);
      if (!existing) {
        byKey.set(s.key, { key: s.key, project: s.project, word: s.text, inWindow });
      } else if (inWindow && !existing.inWindow) {
        existing.inWindow = true;
      }
    }
    const list = [...byKey.values()];
    list.sort((a, b) => Number(b.inWindow) - Number(a.inWindow));
    return list;
  }

  private hasPendingInWindow(startLine: number, endLine: number): boolean {
    const winStart = Math.max(0, startLine - this.marginLines);
    const winEnd = endLine + this.marginLines;
    for (const s of this.spans) {
      if (this.glossCache.has(s.key)) continue;
      const line = lineOfOffset(this.lineStarts, s.start);
      if (line >= winStart && line <= winEnd) return true;
    }
    return false;
  }

  private counts(): { glossed: number; total: number } {
    const keys = new Set(this.spans.map((s) => s.key));
    let glossed = 0;
    for (const k of keys) {
      const entry = this.glossCache.get(k);
      if (entry && entry.state === "parsed" && entry.readings.length > 0) glossed++;
    }
    return { glossed, total: keys.size };
  }

  private async analyzePending(
    myGen: number,
    myGeneration: number,
    signal: AbortSignal,
  ): Promise<void> {
    if (!this.doc) return;
    const docVersion = this.doc.version;
    const ordered = this.uniqueSpanKeys();
    const pending = ordered.filter((item) => !this.glossCache.has(item.key));

    const initialCounts = this.counts();
    if (pending.length === 0) {
      if (this.abort?.signal === signal) this.abort = undefined;
      this.deps.pushStatus({
        busy: false,
        ...initialCounts,
        ...(this.lastError ? { message: this.lastError } : {}),
      });
      return;
    }

    this.deps.pushStatus({ busy: true, ...initialCounts });
    let batch: Record<string, InterlinearWordState> = {};
    let batchCount = 0;
    let firstError: string | undefined;

    const live = () =>
      !this.disposed && !signal.aborted && myGen === this.gen && myGeneration === this.generation;

    const flush = () => {
      if (batchCount === 0 || !live()) return;
      this.deps.pushGlosses({
        generation: myGeneration,
        version: docVersion,
        entries: batch,
      });
      batch = {};
      batchCount = 0;
      this.deps.pushStatus({
        busy: true,
        ...this.counts(),
        ...(firstError ? { message: firstError } : {}),
      });
    };

    for (const item of pending) {
      if (!live()) return;
      const res = await this.deps.analyzeWord(item.project, item.word, signal);
      if (!live()) return;
      if (!res) continue;

      let state: InterlinearWordState;
      if (!res.ok) {
        if (!firstError) firstError = res.error.message;
        this.lastError = firstError;
        // Engine errors are never cached as unknown so they retry on refresh/scroll/edit.
        state = { state: "error", readings: [], error: res.error.message };
      } else {
        const ws = this.deps.wsOf(item.project);
        const heads = await this.deps.headwordsOf(item.project, res.value, ws, signal);
        if (!live()) return;
        state = wordStateFromAnalysis(res.value, ws, heads);
        this.glossCache.set(item.key, state);
      }

      batch[item.key] = state;
      batchCount++;

      if (batchCount >= this.batchSize) flush();
    }

    flush();
    if (!firstError) this.lastError = undefined;
    if (this.abort?.signal === signal) this.abort = undefined;
    if (!this.disposed && myGen === this.gen && myGeneration === this.generation) {
      this.deps.pushStatus({
        busy: false,
        ...this.counts(),
        ...(firstError ? { message: firstError } : {}),
      });
    }
  }
}

export type InterlinearEngineLike = Pick<PanGlossEngine, "analyze" | "lexiconEntry">;
