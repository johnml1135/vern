import {
  type AcceptTarget,
  type CheckVerdict,
  type ClassInfo,
  type ClassSignature,
  classPickerFromCatalog,
  type EngineError,
  filterUnknownWords,
  formatStemParse,
  type MorphemeDisplayInfo,
  type PanGlossEngine,
  proposeStems,
  type Result,
  type RootCandidate,
  STEMS_BATCH_CAPABILITY,
  type StemCandidate,
  type StemParse,
  supportsOp,
  type WordFacts,
  type WordPattern,
} from "@vern/engine";
import type {
  RootAcceptFailure,
  RootAcceptItem,
  RootFinderState,
  RootRowState,
} from "@vern/ui/host";
import { saveNotice, saveStems } from "./added-stems.ts";

/** What the host gives the controller; no `vscode` in it. */
export interface RootFinderDeps {
  /** The languages (grammar projects) a run can be for, and the one a view starts on. */
  projects(): { project: string; label: string }[];
  /** What to call a project on screen, remembering removed ones (`ProjectNames`). */
  label?(project: string): string;
  defaultProject(): string | undefined;
  /**
   * Reads the workspace and classifies the words `filter` keeps for one project (the Words view's reading), and
   * returns what is known of every word it classified, with its tokens.
   */
  prepare(project: string, filter: WordPattern, signal: AbortSignal): Promise<Result<WordFacts[]>>;
  /** The project's engine, loaded on first use. */
  engine(project: string): Promise<Result<PanGlossEngine>>;
  /** Where an accepted root is written, or why it cannot be. */
  store(project: string): Result<AcceptTarget>;
  /** Puts words on the project's ignore list. False when they could not be written; the person has been told. */
  ignore(project: string, words: string[]): Promise<boolean>;
  /** Roots changed what the grammar accepts: drop what was remembered about it and refresh the squiggles. */
  accepted(project: string): void;
  /** PanGloss's refusal of the roots file it was handed when its serve started, if any (shown in the view). */
  lexiconRefusal(project: string): string | undefined;
  /** PanGloss took the roots just sent: an earlier refusal no longer holds. */
  lexiconTaken(project: string): void;
  changed(): void;
  log(line: string): void;
  /** What the log calls a project: it never holds a whole path. */
  sharedLabel(project: string): string;
}

/** Where "Learn more" goes: the design note that says what the Root finder needs from PanGloss. */
const ROOT_FINDER_DOCS =
  "https://github.com/johnml1135/vern/blob/main/docs/design/sidebar.md#2-root-finder-flow-waits-on-pangloss";

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const cancelled = (e: EngineError) => e.code === "cancelled";

/** A parse as text: its morphemes joined with `+`, resolving non-root keys via `morphemeInfo`. */
export function parseText(
  p: StemParse,
  morphemeInfo?: Readonly<Record<string, MorphemeDisplayInfo>>,
): string {
  return formatStemParse(p, morphemeInfo);
}

/** Said when an action comes from rows of a project the view has since left. */
const OTHER_PROJECT =
  "Nothing was written: those candidate roots were for a project the Root finder no longer shows.";

const emptyFilter = (): WordPattern => ({ pattern: "" });

/**
 * The Root finder's model: the unknown words that are not another language and match a regex (the Words view's
 * `filterUnknownWords`), PanGloss's batch `stems` over them in chunks, candidates grouped by (stem, class), and
 * Accept (write the Added stems, hand PanGloss the new lexicon, re-check) / Reject / Ignore.
 */
export class RootFinderController {
  readonly #deps: RootFinderDeps;
  #project: string | undefined;
  #filter: WordPattern = emptyFilter();
  #availability: RootFinderState["availability"] = "ready";
  #availabilityMessage: string | undefined;
  #status: RootFinderState["status"] = "idle";
  #matching: WordFacts[] | undefined;
  #progress = { done: 0, total: 0 };
  /** Grouped candidates returned by PanGloss `stems({ groupByStem: true, wordCounts })`. */
  #candidates: StemCandidate[] = [];
  /** Words that parse now (after an accept) or that were ignored: no row shows them. */
  readonly #settled = new Set<string>();
  readonly #rejected = new Set<string>();
  #notes: string[] = [];
  #error: string | undefined;
  #failures: RootAcceptFailure[] = [];
  #run: AbortController | undefined;
  /** Bumped by every filter, project change and run, so a late answer to an older one is dropped. */
  #epoch = 0;

  constructor(deps: RootFinderDeps) {
    this.#deps = deps;
  }

  get filter(): WordPattern {
    return this.#filter;
  }

  /** The words a run would ask about, now. */
  get matching(): readonly WordFacts[] | undefined {
    return this.#matching;
  }

  /** First sight of the view: count the matching words for the default project. */
  open(): Promise<void> {
    this.#project ??= this.#deps.defaultProject();
    return this.#count();
  }

  /** The files changed under a count that is only counted: count again. A run or rows in hand are left as they are. */
  rescan(visible = true): Promise<void> {
    if (!this.#project) return Promise.resolve();
    // A view nobody sees reads nothing, whatever it was doing: it counts again when it is shown.
    if (!visible) {
      // Rows or a run in hand are left as they are (as when visible).
      if (this.#status === "idle" || this.#status === "scanning" || this.#status === "error")
        this.#stale = true;
      return Promise.resolve();
    }
    if (this.#status !== "idle") return Promise.resolve();
    return this.#count();
  }

  /** The view was shown: count again if files changed while it was hidden. */
  shown(): Promise<void> {
    if (this.#rereadPending && this.#project) return this.#reread(this.#project);
    const recount = this.#stale && (this.#status === "idle" || this.#status === "error");
    return recount ? this.#count() : Promise.resolve();
  }

  /** Files changed while the view was hidden. */
  #stale = false;
  /** The grammars changed while the view was hidden with rows in hand. */
  #rereadPending = false;
  #rereads = 0;
  /** The reading in progress is a run's, not only a count. */
  #asking = false;

  /**
   * The open grammars or main project changed (#631, #652). While its project is open, the run, the rows and the
   * rejected ones stay and the words are read again; a reloaded or removed project's go, and the view says so (`was`
   * is its label; `replacement` is the new cached copy when the same project was reloaded). A view nobody sees reads
   * nothing until it is shown.
   */
  reroute(visible: boolean, was: string, replacement?: string): Promise<void> {
    const project = this.#project;
    if (!project || !this.#deps.projects().some((p) => p.project === project)) {
      const lost = this.#status === "running" || this.#rows().length > 0;
      this.invalidate();
      this.#project = replacement ?? this.#deps.defaultProject();
      if (lost && this.#project) {
        const who = was || "That project";
        this.#notes = [
          replacement
            ? `${who} was reloaded, so its candidate roots were dropped.`
            : `${who} is no longer open, so its candidate roots were dropped.`,
        ];
      }
      return this.#countWhen(visible);
    }
    // A run still reading has no rows yet: it starts again on the new words.
    if (this.#status === "scanning" && this.#asking) {
      if (visible) return this.run();
      this.#clearResults();
      this.#status = "idle";
      return this.#countWhen(false);
    }
    const inHand =
      this.#status === "running" || this.#status === "cancelled" || this.#status === "done";
    if (!inHand && this.#candidates.length === 0) return this.#countWhen(visible);
    if (visible) return this.#reread(project);
    this.#rereadPending = true;
    return Promise.resolve();
  }

  #countWhen(visible: boolean): Promise<void> {
    if (visible || !this.#project) return this.#count();
    this.#stale = true;
    this.#deps.changed();
    return Promise.resolve();
  }

  /** Reads the words again under the rows in hand: a word no longer among this language's unknown ones leaves them. */
  async #reread(project: string): Promise<void> {
    this.#rereadPending = false;
    const filter = this.#filter;
    const mine = ++this.#rereads;
    const r = await this.#read(project, new AbortController().signal);
    if (mine !== this.#rereads || project !== this.#project || filter !== this.#filter) return;
    if (!r.ok) {
      if (!cancelled(r.error)) this.#deps.log(`Vern roots: ${r.error.message}`);
      return;
    }
    const before = this.#rows();
    this.#matching = r.value;
    const kept = new Set(this.#rows().map((row) => row.key));
    const left = before.filter((row) => !kept.has(row.key)).length;
    if (left > 0) {
      const label =
        this.#deps.label?.(project) ||
        this.#deps.projects().find((p) => p.project === project)?.label ||
        "";
      this.#notes.push(
        // The files are read again too, so an edited word leaves as well as a moved one.
        `${left} candidate root${left === 1 ? "" : "s"} left the list: ${left === 1 ? "its" : "their"} words are no longer among the unknown words for ${label} (changed in the files, or now checked by another project).`,
      );
    }
    this.#deps.changed();
  }

  /** The project or its settings changed: everything read is stale. */
  invalidate(): void {
    this.#stale = false;
    this.#rereadPending = false;
    this.#run?.abort();
    this.#run = undefined;
    this.#epoch++;
    this.#project = undefined;
    this.#matching = undefined;
    this.#clearResults();
    this.#status = "idle";
    this.#availability = "ready";
    this.#availabilityMessage = undefined;
    this.#error = undefined;
    this.#deps.changed();
  }

  dispose(): void {
    this.#run?.abort();
  }

  /** A new filter (or language): cancels the run, clears the rows, recounts. */
  setFilter(filter: WordPattern, project?: string): Promise<void> {
    this.#filter = filter;
    if (project !== undefined) this.#project = project;
    this.#clearResults();
    return this.#count();
  }

  #clearResults(): void {
    this.#run?.abort();
    this.#run = undefined;
    this.#epoch++;
    this.#candidates = [];
    this.#settled.clear();
    this.#rejected.clear();
    this.#notes = [];
    this.#failures = [];
    this.#progress = { done: 0, total: 0 };
    if (this.#status === "running" || this.#status === "cancelled" || this.#status === "done")
      this.#status = "idle";
  }

  /** Reads the workspace for the matching words (no PanGloss `stems` yet). */
  async #count(): Promise<void> {
    this.#stale = false;
    this.#rereadPending = false;
    this.#asking = false;
    const project = this.#project;
    if (!project) {
      this.#availability = "no-project";
      this.#availabilityMessage = "Pick a FieldWorks project first.";
      this.#deps.changed();
      return;
    }
    this.#availability = "ready";
    this.#availabilityMessage = undefined;
    const mine = new AbortController();
    this.#run?.abort();
    this.#run = mine;
    const epoch = ++this.#epoch;
    this.#error = undefined;
    this.#status = "scanning";
    this.#deps.changed();
    const r = await this.#read(project, mine.signal);
    if (epoch !== this.#epoch) return;
    if (this.#run === mine) this.#run = undefined;
    if (!r.ok) {
      if (!cancelled(r.error)) this.#fail(r.error);
      return;
    }
    this.#matching = r.value;
    this.#status = "idle";
    await this.#gate(project);
    this.#deps.changed();
  }

  async #read(project: string, signal: AbortSignal): Promise<Result<WordFacts[]>> {
    try {
      const facts = await this.#deps.prepare(project, this.#filter, signal);
      if (!facts.ok) return facts;
      // The one reading of "unknown, not another language, matching": the Words view's own filter.
      const kept = filterUnknownWords(facts.value, this.#filter);
      if (!kept.ok) return kept;
      return { ok: true, value: kept.value.words };
    } catch (e) {
      return { ok: false, error: { code: "roots_failed", message: message(e) } };
    }
  }

  /** Says quietly whether the loaded PanGloss offers root proposals. */
  async #gate(project: string): Promise<void> {
    const engine = await this.#deps.engine(project);
    if (!engine.ok) {
      this.#availability = "no-project";
      this.#availabilityMessage = engine.error.message;
      return;
    }
    if (!supportsOp(engine.value, STEMS_BATCH_CAPABILITY)) {
      this.#availability = "no-stems";
      this.#availabilityMessage = "This PanGloss does not offer root proposals yet.";
    }
  }

  /** Asks PanGloss for roots for every matching word, in chunks; rows appear as the chunks arrive. */
  async run(): Promise<void> {
    const project = this.#project;
    if (!project) return this.#count();
    this.#run?.abort();
    const mine = new AbortController();
    this.#run = mine;
    const epoch = ++this.#epoch;
    this.#candidates = [];
    this.#settled.clear();
    this.#rejected.clear();
    this.#notes = [];
    this.#failures = [];
    this.#error = undefined;
    this.#asking = true;
    this.#rereadPending = false;
    this.#status = "scanning";
    this.#progress = { done: 0, total: 0 };
    this.#deps.changed();
    const read = await this.#read(project, mine.signal);
    if (epoch !== this.#epoch) return;
    if (!read.ok) return this.#end(mine, read.error);
    this.#matching = read.value;
    const engine = await this.#deps.engine(project);
    if (epoch !== this.#epoch) return;
    if (!engine.ok) return this.#end(mine, engine.error);
    if (!supportsOp(engine.value, STEMS_BATCH_CAPABILITY)) {
      this.#availability = "no-stems";
      this.#availabilityMessage = "This PanGloss does not offer root proposals yet.";
      this.#status = "idle";
      if (this.#run === mine) this.#run = undefined;
      this.#deps.changed();
      return;
    }
    this.#availability = "ready";
    this.#availabilityMessage = undefined;
    const counts = new Map(read.value.map((w) => [w.word, w.count]));
    // Most frequent first: the words that explain most appear in the first chunks.
    const words = [...counts.keys()].sort(
      (a, b) => (counts.get(b) ?? 0) - (counts.get(a) ?? 0) || (a < b ? -1 : a > b ? 1 : 0),
    );
    this.#status = "running";
    this.#progress = { done: 0, total: words.length };
    this.#deps.changed();
    const outcome = await proposeStems(engine.value, words, {
      wordCounts: Object.fromEntries(counts),
      signal: mine.signal,
      onChunk: (_chunk, handled, candidates) => {
        if (epoch !== this.#epoch) return;
        this.#candidates = candidates;
        this.#progress = { done: handled, total: words.length };
        this.#deps.changed();
      },
    });
    if (epoch !== this.#epoch) return;
    if (!outcome.ok) return this.#end(mine, outcome.error);
    this.#candidates = outcome.value.candidates;
    const { undecided, unavailable, cancelled: stopped, stopReason } = outcome.value;
    if (unavailable > 0 && unavailable === outcome.value.results.length + undecided.length)
      this.#notes.push("This grammar can't propose roots (no lexical pattern entry).");
    if (undecided.length > 0)
      this.#notes.push(
        `PanGloss could not decide ${undecided.length} word${undecided.length === 1 ? "" : "s"} (${stopReason ?? "stopped"}); they have no proposal.`,
      );
    this.#status = stopped ? "cancelled" : "done";
    if (this.#run === mine) this.#run = undefined;
    this.#deps.changed();
  }

  cancel(): void {
    if (this.#status !== "running" && this.#status !== "scanning") return;
    this.#run?.abort();
    this.#run = undefined;
    this.#epoch++;
    this.#status = "cancelled";
    this.#deps.changed();
  }

  /**
   * Whether an action on `project`'s rows may act: a view that is late still shows the rows of a project the Root
   * finder has left, and another project may propose the same stems.
   */
  #isShown(project: string): boolean {
    if (project === this.#project) return true;
    if (!this.#notes.includes(OTHER_PROJECT)) this.#notes.push(OTHER_PROJECT);
    this.#deps.log(`Vern roots: ${OTHER_PROJECT}`);
    this.#deps.changed();
    return false;
  }

  reject(project: string, keys: readonly string[]): void {
    if (!this.#isShown(project)) return;
    for (const k of keys) this.#rejected.add(k);
    this.#deps.changed();
  }

  /** Puts every word of the rows on the ignore list; the rows drop the words at once. */
  async ignore(project: string, keys: readonly string[]): Promise<void> {
    if (!this.#isShown(project)) return;
    const words = new Set<string>();
    for (const row of this.#rows())
      if (keys.includes(row.key)) for (const w of row.words) words.add(w.word);
    if (words.size === 0) return;
    const names = this.#namesOf(project);
    const count = `${words.size} word${words.size === 1 ? "" : "s"}`;
    let written: boolean;
    try {
      written = await this.#deps.ignore(project, [...words]);
    } catch (e) {
      if (project === this.#project) throw e;
      return this.#tellElsewhere(
        names,
        (name) => `Could not ignore ${count} in ${name}, the project shown before: ${message(e)}`,
      );
    }
    // The view moved on while the list was written: the rows it shows now are not these.
    if (!written) {
      if (project !== this.#project)
        return this.#tellElsewhere(
          names,
          (name) => `Could not ignore ${count} in ${name}, the project shown before.`,
        );
      this.#notes.push(
        `Nothing was ignored: ${count} could not be written to the list, so ${words.size === 1 ? "it is" : "they are"} still shown.`,
      );
      return this.#deps.changed();
    }
    if (project !== this.#project)
      return this.#tellElsewhere(
        names,
        (name) => `Ignored ${count} in ${name}, the project shown before.`,
      );
    for (const w of words) this.#settled.add(w);
    this.#notes.push(`Ignored ${count}.`);
    this.#deps.changed();
  }

  /**
   * Writes the rows as Added stems in one write, hands PanGloss the new lexicon (`lexicon`; the stems it cannot use are said in the notes), then re-checks the words those rows explained: a word that now parses leaves every row.
   */
  async accept(project: string, items: readonly RootAcceptItem[]): Promise<Result<number>> {
    if (!this.#isShown(project))
      return { ok: false, error: { code: "project_changed", message: OTHER_PROJECT } };
    const rows = new Map(this.#rows().map((r) => [r.key, r]));
    const classes = new Map<string, ClassSignature>();
    for (const c of this.#candidates) for (const k of c.classes) classes.set(k.id, k);
    const chosen: {
      item: { stem: string; gloss: string; class: ClassSignature };
      row: RootCandidate;
    }[] = [];
    // A root that cannot be taken is reported by name; the others still go.
    const failures: RootAcceptFailure[] = [];
    this.#failures = [];
    for (const it of items) {
      const row = rows.get(it.key);
      if (!row) {
        failures.push({ key: it.key, stem: it.key, reason: "no longer a candidate" });
        continue;
      }
      const cls = classes.get(it.classId ?? (row.classes[0] as ClassSignature).id);
      if (!cls) {
        failures.push({ key: it.key, stem: row.stem, reason: `unknown class ${it.classId}` });
        continue;
      }
      chosen.push({ item: { stem: it.stem ?? row.stem, gloss: it.gloss ?? "", class: cls }, row });
    }
    this.#failures = failures;
    if (chosen.length === 0) {
      if (failures.length > 0) this.#deps.changed();
      return { ok: true, value: 0 };
    }
    const names = this.#namesOf(project);
    const saved = await saveStems(
      {
        engineFor: (p) => this.#deps.engine(p),
        store: (p) => this.#deps.store(p),
      },
      project,
      chosen.map((c) => c.item),
    );
    if (!saved.ok) {
      if (project === this.#project) return this.#acceptFailed(saved.error);
      this.#tellElsewhere(
        names,
        (name) =>
          `Could not add roots to ${name}, the project shown before: ${saved.error.message}`,
      );
      return saved;
    }
    const { written, applied } = saved.value;
    this.#deps.accepted(project);
    if (applied.ok) this.#deps.lexiconTaken(project);
    const n = written.added.length;
    const roots = `${n} root${n === 1 ? "" : "s"}`;
    const already = written.skipped.length ? `, ${written.skipped.length} already there` : "";
    const notice = saveNotice(applied, saved.value.fingerprint);
    /** The view moved on: the roots are saved, and what there is to say goes in one note naming their project. */
    const elsewhere = (more?: string) => {
      this.#tellElsewhere(names, (name) =>
        [`Added ${roots} to ${name}, the project shown before${already}.`, notice, more]
          .filter(Boolean)
          .join(" "),
      );
      return { ok: true as const, value: n };
    };
    if (project !== this.#project) return elsewhere();
    this.#notes.push(`Added ${roots}${already}.`);
    if (notice) this.#notes.push(notice);
    if (!applied.ok) {
      this.#deps.changed();
      return { ok: true, value: n };
    }
    const asked = [...new Set(chosen.flatMap((c) => c.row.words.map((w) => w.word)))];
    const after = await this.#check(project, asked);
    if (project !== this.#project)
      return elsewhere(
        after.ok ? undefined : `Could not re-check the words: ${after.error.message}`,
      );
    if (after.ok) for (const w of after.value) this.#settled.add(w);
    else this.#notes.push(`Could not re-check the words: ${after.error.message}`);
    this.#deps.changed();
    return { ok: true, value: n };
  }

  /** Taken when an action starts: the project may have left the list by the time it ends. */
  #namesOf(project: string): { shown: string; shared: string } {
    const shown =
      this.#deps.label?.(project) ||
      this.#deps.projects().find((p) => p.project === project)?.label;
    const shared = shown ? this.#deps.sharedLabel(project) : undefined;
    return {
      shown: shown || "another project",
      shared: shared || "another project",
    };
  }

  /** How an action ended for a project the view has since left: it is never silent. */
  #tellElsewhere(names: { shown: string; shared: string }, note: (name: string) => string): void {
    const shown = note(names.shown);
    if (!this.#notes.includes(shown)) this.#notes.push(shown);
    this.#deps.log(`Vern roots: ${note(names.shared)}`);
    this.#deps.changed();
  }

  #acceptFailed(error: EngineError): Result<number> {
    this.#error = error.message;
    this.#deps.log(`Vern roots: ${error.message}`);
    this.#deps.changed();
    return { ok: false, error };
  }

  /** The words `check` accepts now. */
  async #check(project: string, words: string[]): Promise<Result<Set<string>>> {
    const engine = await this.#deps.engine(project);
    if (!engine.ok) return engine;
    const r = await engine.value.check(words, { lane: "background" });
    if (!r.ok) return r;
    const verdicts: CheckVerdict[] = r.value;
    return { ok: true, value: new Set(words.filter((_, i) => verdicts[i]?.status === "accepted")) };
  }

  #fail(error: EngineError): void {
    this.#run = undefined;
    this.#status = "error";
    this.#error = error.message;
    this.#deps.log(`Vern roots: ${error.message}`);
    this.#deps.changed();
  }

  #end(mine: AbortController, error: EngineError): void {
    if (this.#run === mine) this.#run = undefined;
    if (cancelled(error)) {
      this.#status = "cancelled";
      this.#deps.changed();
    } else this.#fail(error);
  }

  /**
   * Projects PanGloss's grouped candidates for the UI: settled words, words no longer read as this language's, and
   * rejected rows are left out. When no words were removed from the candidates, PanGloss's order and counts stand.
   */
  #rows(): RootCandidate[] {
    // PanGloss returns NFC words in `StemCandidate.words`; match by NFC so NFD workspace forms stay visible.
    const settled = new Set([...this.#settled].map((w) => w.normalize("NFC")));
    const read = this.#matching && new Set(this.#matching.map((w) => w.word.normalize("NFC")));
    const rows: RootCandidate[] = [];
    let filtered = false;
    for (const c of this.#candidates) {
      if (this.#rejected.has(c.stem)) continue;
      const words = c.words.filter((w) => {
        const key = w.word.normalize("NFC");
        return !settled.has(key) && (!read || read.has(key));
      });
      if (words.length === 0) {
        filtered = true;
        continue;
      }
      if (words.length === c.words.length) {
        rows.push({ ...c, key: c.stem });
      } else {
        filtered = true;
        rows.push({
          ...c,
          key: c.stem,
          words,
          wordCount: words.length,
          tokens: words.reduce((sum, w) => sum + w.count, 0),
        });
      }
    }
    if (filtered) {
      rows.sort(
        (a, b) =>
          b.wordCount - a.wordCount ||
          b.tokens - a.tokens ||
          (a.stem < b.stem ? -1 : a.stem > b.stem ? 1 : 0),
      );
    }
    return rows;
  }

  state(): RootFinderState {
    const rows = this.#rows();
    const classes = new Map<string, ClassSignature>();
    const info: Record<string, ClassInfo> = {};
    for (const c of this.#candidates) {
      for (const k of c.classes) classes.set(k.id, k);
      Object.assign(info, c.info);
    }
    const picked = new Map(
      classPickerFromCatalog([...classes.values()], info).map((c) => [c.signature.id, c]),
    );
    const labels = new Map([...picked].map(([id, c]) => [id, c.label]));
    const rootsOf = (id: string): string[] => picked.get(id)?.sampleRoots ?? [];
    const projects = this.#deps.projects();
    const matching = this.#matching;
    const refusal = this.#project ? this.#deps.lexiconRefusal(this.#project) : undefined;
    return {
      availability: this.#availability,
      ...(this.#availabilityMessage ? { message: this.#availabilityMessage } : {}),
      ...(this.#project ? { project: this.#project } : {}),
      projects,
      filter: {
        pattern: this.#filter.pattern,
        caseInsensitive: this.#filter.caseInsensitive ?? false,
      },
      ...(matching
        ? { matching: matching.length, tokens: matching.reduce((a, w) => a + w.count, 0) }
        : {}),
      status: this.#status,
      progress: this.#progress,
      rows: rows.map(
        (r): RootRowState => ({
          key: r.key,
          stem: r.stem,
          classId: (r.classes[0] as ClassSignature).id,
          classLabel:
            labels.get((r.classes[0] as ClassSignature).id) ?? (r.classes[0] as ClassSignature).id,
          classes: r.classes.map((k) => ({
            id: k.id,
            label: labels.get(k.id) ?? k.id,
            sampleRoots: rootsOf(k.id),
          })),
          wordCount: r.wordCount,
          tokens: r.tokens,
          words: r.words.map((w) => ({
            word: w.word,
            count: w.count,
            parse: parseText(w.parse, w.morphemeInfo),
            ...(w.parse.morphemes.length > 0
              ? {
                  morphs: w.parse.morphemes.map((m, i) => {
                    if (i === w.parse.rootIndex) return { form: m, kind: "stem" as const };
                    const info =
                      w.morphemeInfo !== undefined && Object.hasOwn(w.morphemeInfo, m)
                        ? w.morphemeInfo[m]
                        : undefined;
                    return {
                      form: info?.form ?? m,
                      ...(info?.gloss !== undefined ? { gloss: info.gloss } : {}),
                      kind: info?.kind && info.kind !== "stem" ? info.kind : ("affix" as const),
                    };
                  }),
                }
              : {}),
          })),
        }),
      ),
      classes: [...labels].map(([id, label]) => ({ id, label, sampleRoots: rootsOf(id) })),
      notes: [...this.#notes],
      ...(refusal ? { lexiconRefused: refusal } : {}),
      docsUrl: ROOT_FINDER_DOCS,
      ...(this.#failures.length > 0 ? { failures: [...this.#failures] } : {}),
      ...(this.#error ? { error: this.#error } : {}),
    };
  }
}
