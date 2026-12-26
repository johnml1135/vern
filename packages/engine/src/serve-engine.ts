import { statSync } from "node:fs";
import type { ConfigLimits } from "./config/types.ts";
import { DOCUMENT_STATS_MAX_ID_BYTES, mapDocumentStats } from "./document-stats.ts";
import { type PanGlossEngine, type SentLexicon, supportsOp } from "./engine.ts";
import { mapGenerate } from "./generate.ts";
import { fail } from "./internal/util.ts";
import { mapInventory } from "./inventory.ts";
import { mapKeyboardCostTable } from "./keyboard/map.ts";
import { mapLexiconEntry } from "./lexicon-entry.ts";
import { mapLexiconSearch } from "./lexicon-search.ts";
import { mapLexiconSuppliedRoots } from "./lexicon-supplied-roots.ts";
import { lexiconContent, toWire } from "./roots/document.ts";
import { inactiveNotice, mapLexicon, refusalNotice } from "./roots/report.ts";
import type { ClassSignature, LexiconDocument } from "./roots/types.ts";
import { joinScreens, mapScreen, QUERY_NAME, screenBatches } from "./screen.ts";
import { mapSegment } from "./segment.ts";
import { readyInfo, ServeClient, ServeError, type ServeResult } from "./serve-client.ts";
import { mapClassify } from "./spell/classify-map.ts";
import { type DictionaryPack, dictionaryArgs } from "./spell/dictionaries.ts";
import { mapCheckReply, mapSuggest } from "./spell/map.ts";
import { mapTextPolicy } from "./spell/text-policy-map.ts";
import { mapWordLists } from "./spell/word-lists-map.ts";
import { mapStemPreview, mapStems } from "./stems.ts";
import { mapTemplates } from "./templates.ts";
import { mapFull, mapLight, mapReadings, nameSupplied } from "./trace-details.ts";
import type {
  AnalyzeOptions,
  CheckOptions,
  CheckReply,
  CheckVerdict,
  ClassifyOptions,
  ClassifyOutcome,
  DocumentStatsOutcome,
  DocumentStatsRequest,
  EngineError,
  EngineState,
  GenerateOutcome,
  GenerateRequest,
  InventoryOutcome,
  KeyboardCostTable,
  KeyboardCostTableRequest,
  LexiconEntryOptions,
  LexiconEntryOutcome,
  LexiconReport,
  LexiconSearchOptions,
  LexiconSearchOutcome,
  LexiconSuppliedRootsOptions,
  LexiconSuppliedRootsOutcome,
  ReadingsOptions,
  RequestLane,
  RequestOptions,
  Result,
  ScreenObject,
  ScreenOptions,
  ScreenResult,
  SegmentRequest,
  SegmentResult,
  StemPreview,
  StemsOptions,
  StemsOutcome,
  SuggestOptions,
  SuggestOutcome,
  TemplatesOptions,
  TemplatesOutcome,
  TextPolicyOutcome,
  TextPolicyPatchRequest,
  TextPolicyRequest,
  WordAnalysis,
  WordListsPatchRequest,
  WordListsReport,
  WordListsRequest,
  WordReadings,
} from "./types.ts";
import { CLASSIFY_MAX_WORDS, STEMS_BATCH_CAPABILITY, STEMS_MAX_WORDS } from "./types.ts";

/** What the client takes of a call's options: its signal and its lane. */
function requestOptions(opts: RequestOptions): { signal?: AbortSignal; lane?: RequestLane } {
  return {
    ...(opts.signal ? { signal: opts.signal } : {}),
    ...(opts.lane ? { lane: opts.lane } : {}),
  };
}

/** The numbers of a version (`0.43.2`, `v0.43.2`, `0.43.2+abc123`, `0.44.0-dev`), or undefined when there are none. */
export function versionNumbers(v: string | undefined): [number, number, number] | undefined {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(v ?? "");
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : undefined;
}

/** Why a serve reporting `found` cannot be used where `needed` is the minimum, in words for the person; undefined when it can. */
export function versionRefusal(found: string | undefined, needed: string): string | undefined {
  const fix = "Clear the `vern.pangloss.path` setting to use the PanGloss that comes with Vern.";
  const have = versionNumbers(found);
  const want = versionNumbers(needed);
  if (!want) return undefined;
  if (!have)
    return `The PanGloss in use reports no version, and Vern needs ${needed} or later. ${fix}`;
  for (let i = 0; i < 3; i++) {
    if ((have[i] as number) > (want[i] as number)) return undefined;
    if ((have[i] as number) < (want[i] as number))
      return `PanGloss ${found} is older than the ${needed} Vern needs. ${fix}`;
  }
  return undefined;
}

export interface ServeEngineOptions {
  /** Path to the pangloss binary. */
  command: string;
  /** Arguments before `serve`; tests use it to run a script through `node`. */
  prefixArgs?: string[];
  /** Let the root guesser run. Off by default (L7): guesses blur known and unknown words. */
  guess?: boolean;
  /** The resolved config's limits, passed as serve flags; serve takes no other config (v0.39.24). */
  limits?: ConfigLimits;
  /**
   * The oldest PanGloss this Vern works with, as `ready.engine.version` says it (the pin's tag without the `v`). A
   * server older than that, or one that reports no readable version, is stopped at start with the error
   * `pangloss_too_old`: every feature then says the engine is unavailable and the reason is given once, never a
   * `bad_request` per feature. Unset: no check (tests with a fake serve).
   */
  minVersion?: string;
  readyTimeoutMs?: number;
  requestTimeoutMs?: number;
  onLog?: (line: string) => void;
  /**
   * The installed dictionary packs, read at every start and passed as `--dictionary <language>=<prefix>`
   * (PanGloss #914 / #1070, v0.39.25), only when `dictionaryFlag` says this binary has the flag. A change of the pack set
   * is a restart.
   */
  dictionaries?: () => readonly DictionaryPack[];
  /** `pangloss --describe` lists `--dictionary` for `serve` (`describeHasDictionaryFlag`). Default false. */
  dictionaryFlag?: boolean;
  /**
   * @deprecated `inventory()` now gates directly on `supportsOp(this, "inventory")`; retained for caller
   * compatibility. Default false.
   */
  stemClasses?: boolean;
  /**
   * `pangloss --describe` says `stems` takes `words[]` (`describeHasStemsBatch`). Only then is `STEMS_BATCH_CAPABILITY`
   * added to the capabilities, and only then does `stems` send a request: a PanGloss without it has no proposals.
   */
  stemsBatch?: boolean;
  /**
   * The LexiconDocument PanGloss should hold for this project (the workspace's roots file), read at every start.
   * A serve whose `ready` lists `lexicon` is sent it before the load finishes, so a respawn (crash, pool eviction,
   * reload) never loses the added stems. A failed send is logged; the load still succeeds.
   */
  lexicon?: () => LexiconDocument | undefined;
  /**
   * What became of that resend, in words for the person: the refusal with its reason, or the stems PanGloss cannot
   * use (which, why, what to do), or undefined when PanGloss took every stem. The optional `location` carries the
   * structured 1-based line and Unicode scalar column (`PanGloss #1586`) when present. The host shows it in its
   * views; the log line stays.
   */
  onLexiconResent?: (
    notice: string | undefined,
    location?: { line: number; column?: number },
  ) => void;
  /**
   * The word lists PanGloss should hold for this project (the workspace's `.pangloss/word-lists.<language>.toml` files),
   * read at every start. A serve whose `ready` lists `wordLists` is sent each before the load finishes, so a respawn (crash,
   * pool eviction, reload) never loses them. They are always read fresh, as `lexicon` is, and are the only lists sent
   * at a start: a file edited or deleted while the serve was down is never overwritten or brought back by what
   * `wordLists()` sent before. Without this option the engine keeps the last request per language and sends those after
   * a respawn instead. A refused send (a language the project does not hold, a document
   * PanGloss refuses) is logged and skipped: the load still succeeds and the other languages are still sent.
   */
  wordLists?: () => readonly WordListsRequest[];
  /**
   * The text policy PanGloss should hold for this project (the workspace's `.pangloss/text-policy.<language>.toml` files),
   * read at every start, as `wordLists` is. A serve whose `ready` lists `textPolicy` is sent each (`set`) before the load
   * finishes, so a respawn (crash, pool eviction, reload) never loses it. PanGloss holds one policy per session, so a
   * file naming another language is refused (`bad_request`, `reason: "language"`): that is logged and skipped, the load
   * still succeeds and the other files are still sent. Unlike `wordLists` there is no fallback: without this option
   * nothing is sent at a start, and a `textPolicy()` sent before is never replayed (a file edited or deleted while the
   * serve was down must not be overwritten or brought back by a stale copy).
   */
  textPolicy?: () => readonly TextPolicyRequest[];
  /**
   * A pack PanGloss refused at start (a `fatal` bad_request naming its `language`, or none when it names no one and
   * every pack is dropped). The engine drops that pack, restarts and remembers it for the project, so this fires once
   * per refusal; the host shows it.
   */
  onPackRefused?: (language: string | undefined, message: string) => void;
  /** A `wordLists` request PanGloss did not take after a start (the load still succeeds); the host shows it. */
  onWordListsRefused?: (request: WordListsRequest, error: EngineError) => void;
  /** A `wordLists` request PanGloss took after a start. */
  onWordListsTaken?: (request: WordListsRequest) => void;
}

/** A roots document as one `client` was sent it. */
type Sent = SentLexicon & { client: ServeClient; doc: LexiconDocument };

/** The pack set and what is on disk for it: a changed language, prefix, or `.aff`/`.dic`/manifest stat differs. */
function packSignature(packs: readonly DictionaryPack[]): string {
  const part = (p: DictionaryPack) => {
    const files = ["aff", "dic", "pgdict.json"].map((ext) => {
      try {
        const st = statSync(`${p.prefix}.${ext}`);
        return `${st.size}:${st.mtimeMs}`;
      } catch {
        return "-";
      }
    });
    return `${p.language.toLowerCase()}=${p.prefix}|${files.join(",")}`;
  };
  return packs.map(part).sort().join("\n");
}

const asError = (e: unknown): EngineError =>
  e instanceof ServeError
    ? {
        code: e.code,
        message: e.message,
        ...(e.language !== undefined ? { language: e.language } : {}),
        ...(e.reason !== undefined ? { reason: e.reason } : {}),
        ...(e.supported !== undefined ? { supported: e.supported } : {}),
        ...(e.line !== undefined ? { line: e.line } : {}),
        ...(e.column !== undefined ? { column: e.column } : {}),
      }
    : { code: "internal", message: e instanceof Error ? e.message : String(e) };

/** workSteps -> --work-cap, timeMs -> --word-timeout-ms, memMib -> --word-mem-cap-mib. */
export function limitFlags(limits: ConfigLimits | undefined): string[] {
  const out: string[] = [];
  if (limits?.workSteps !== undefined) out.push("--work-cap", String(limits.workSteps));
  if (limits?.timeMs !== undefined) out.push("--word-timeout-ms", String(limits.timeMs));
  if (limits?.memMib !== undefined) out.push("--word-mem-cap-mib", String(limits.memMib));
  return out;
}

/** `PanGlossEngine` over one resident `pangloss serve --project <path>` child. */
export class ServeEngine implements PanGlossEngine {
  #state: EngineState = { kind: "idle" };
  #client: ServeClient | undefined;
  #project: string | undefined;
  #loading: Promise<Result<void>> | undefined;
  #loadingPath: string | undefined;
  // Bumped by dispose(); a load requested before it is abandoned.
  #epoch = 0;
  readonly #listeners = new Set<(s: EngineState) => void>();
  readonly #opts: ServeEngineOptions;
  /** Without the `wordLists` option: the latest request PanGloss took, per language (lowercase), sent again to every serve started later. */
  readonly #wordLists = new Map<string, WordListsRequest>();
  /** The document each language (lowercase) was last taken with, by the serve `client` alone. */
  #held: { client: ServeClient; byLanguage: Map<string, string> } | undefined;
  /**
   * The roots `client` was last sent, answered or not, and the last it took. A refusal goes back to the taken ones,
   * never to another send still unanswered, which may be refused too.
   */
  #lexiconSent: Sent | undefined;
  #lexiconTaken: Sent | undefined;
  /** The project `#wordLists` were sent to. */
  #wordListsOf: string | undefined;

  constructor(opts: ServeEngineOptions) {
    this.#opts = opts;
  }

  get state(): EngineState {
    return this.#state;
  }

  onStateChange(listener: (state: EngineState) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #set(state: EngineState): void {
    this.#state = state;
    for (const l of this.#listeners) l(state);
  }

  /** The arguments after the binary. `--guess=false` is forced; the flag's default is not relied on. */
  commandLine(project: string, withPacks = true): string[] {
    const packs = withPacks && this.#opts.dictionaryFlag ? this.#packsFor(project) : [];
    return [
      "serve",
      "--project",
      project,
      this.#opts.guess ? "--guess" : "--guess=false",
      ...limitFlags(this.#opts.limits),
      ...dictionaryArgs(packs),
    ];
  }

  /**
   * What PanGloss refused, per project: the languages (lowercase) whose pack is never handed over again, and `all`
   * once every pack was dropped. It is tied to the pack set it answered (`signature`): a changed set, setting or
   * pack file starts afresh, so a fixed or replaced pack is tried again.
   */
  readonly #refusedPacks = new Map<
    string,
    { signature: string; languages: Set<string>; all: boolean }
  >();

  #packsFor(project: string): readonly DictionaryPack[] {
    const all = this.#opts.dictionaries?.() ?? [];
    const memory = this.#refusedPacks.get(project);
    if (!memory) return all;
    if (memory.signature !== packSignature(all)) {
      this.#refusedPacks.delete(project);
      return all;
    }
    return memory.all ? [] : all.filter((p) => !memory.languages.has(p.language.toLowerCase()));
  }

  #remember(project: string, language: string | undefined): void {
    const signature = packSignature(this.#opts.dictionaries?.() ?? []);
    const memory = this.#refusedPacks.get(project);
    const now =
      memory?.signature === signature
        ? memory
        : { signature, languages: new Set<string>(), all: false };
    if (language === undefined) now.all = true;
    else now.languages.add(language);
    this.#refusedPacks.set(project, now);
  }

  loadProject(path: string): Promise<Result<void>> {
    if (path === "") return Promise.resolve(fail("bad_request", "empty project path"));
    // A call for the project already loading shares that load; another project waits for it.
    if (this.#loading && this.#loadingPath === path) return this.#loading;
    const epoch = this.#epoch;
    const run = (this.#loading ?? Promise.resolve(undefined)).then(() =>
      epoch === this.#epoch
        ? this.#load(path)
        : fail<void>("disposed", "the engine was disposed before the load started"),
    );
    this.#loading = run;
    this.#loadingPath = path;
    const clear = () => {
      if (this.#loading === run) {
        this.#loading = undefined;
        this.#loadingPath = undefined;
      }
    };
    run.then(clear, clear);
    return run;
  }

  async #load(path: string, withPacks = true): Promise<Result<void>> {
    const old = this.#client;
    this.#client = undefined;
    await old?.dispose();
    // Lists sent to another project's serve are not this project's.
    if (this.#wordListsOf !== path) this.#wordLists.clear();
    this.#wordListsOf = path;
    this.#project = path;
    this.#set({ kind: "loading", project: path });
    const { command, readyTimeoutMs, requestTimeoutMs, onLog } = this.#opts;
    onLog?.(`serve: start ${path} withPacks=${withPacks} previousClient=${old !== undefined}`);
    const client = new ServeClient({
      command,
      args: [...(this.#opts.prefixArgs ?? []), ...this.commandLine(path, withPacks)],
      ...(readyTimeoutMs !== undefined ? { readyTimeoutMs } : {}),
      ...(requestTimeoutMs !== undefined ? { requestTimeoutMs } : {}),
      ...(onLog ? { onLog } : {}),
    });
    this.#client = client;
    try {
      const ready = await client.start();
      // dispose() ran during the load: it already set idle, so do not overwrite that.
      if (this.#client !== client)
        return fail("disposed", "the engine was disposed during the load");
      const info = readyInfo(ready);
      const tooOld = this.#opts.minVersion
        ? versionRefusal(info.engine?.version, this.#opts.minVersion)
        : undefined;
      if (tooOld) {
        await client.dispose();
        this.#client = undefined;
        const error: EngineError = { code: "pangloss_too_old", message: tooOld };
        this.#opts.onLog?.(`serve: ${tooOld}`);
        this.#set({ kind: "error", project: path, error });
        return { ok: false, error };
      }
      // The structured copy stays in the state; the log keeps one line per warning with its code.
      for (const d of info.diagnostics ?? [])
        this.#opts.onLog?.(`import ${d.level || "warning"} ${d.code}: ${d.description}`);
      const doc = info.capabilities?.includes("lexicon") ? this.#opts.lexicon?.() : undefined;
      // No roots file (removed since): nothing is held, so nothing is refused.
      if (!doc) this.#opts.onLexiconResent?.(undefined);
      let inputsStamp = info.inputsStamp;
      if (doc) {
        try {
          this.#lexiconSent = { client, content: lexiconContent(doc), doc };
          const answer = mapLexicon(await client.request("lexicon", { document: toWire(doc) }));
          if (!answer.ok)
            throw new ServeError(answer.error.code, answer.error.message, answer.error);
          const report = answer.value;
          if (report.inputsStamp !== undefined) inputsStamp = report.inputsStamp;
          const notice = inactiveNotice(report);
          if (this.#lexiconSent) this.#lexiconSent.notice = notice;
          this.#lexiconTaken = this.#lexiconSent;
          if (notice) this.#opts.onLog?.(`lexicon resent after start: ${notice}`);
          else if (report.compatibleMigration)
            this.#opts.onLog?.(
              "lexicon resent after start: compatible migration (the grammar changed, every stem still works)",
            );
          this.#opts.onLexiconResent?.(notice);
        } catch (e) {
          // Not fatal: the roots stay in their file and the next Accept sends them again.
          this.#lexiconSent = undefined;
          const error = asError(e);
          this.#opts.onLog?.(`lexicon not resent after start: ${error.message}`);
          const loc =
            error.line !== undefined
              ? {
                  line: error.line,
                  ...(error.column !== undefined ? { column: error.column } : {}),
                }
              : undefined;
          this.#opts.onLexiconResent?.(refusalNotice(error), loc);
        }
        if (this.#client !== client)
          return fail("disposed", "the engine was disposed during the load");
      }
      if (info.capabilities?.includes("wordLists")) {
        const sent = await this.#resendWordLists(client);
        if (sent !== undefined) inputsStamp = sent;
        if (this.#client !== client)
          return fail("disposed", "the engine was disposed during the load");
      }
      if (info.capabilities?.includes("textPolicy")) {
        const sent = await this.#resendTextPolicy(client);
        if (sent !== undefined) inputsStamp = sent;
        if (this.#client !== client)
          return fail("disposed", "the engine was disposed during the load");
      }
      const capabilities =
        this.#opts.stemsBatch && info.capabilities?.includes("stems")
          ? [...info.capabilities, STEMS_BATCH_CAPABILITY]
          : info.capabilities;
      this.#set({
        kind: "ready",
        project: path,
        loadMs: ready.loadMs,
        ...info,
        ...(inputsStamp !== undefined ? { inputsStamp } : {}),
        ...(capabilities ? { capabilities } : {}),
      });
      return { ok: true, value: undefined };
    } catch (e) {
      const error = asError(e);
      if (this.#client !== client) return { ok: false, error };
      // A refused pack (`fatal` bad_request naming its language) must not take the grammar down with it: say so
      // quietly in the output channel and start again without packs.
      if (
        withPacks &&
        error.code === "bad_request" &&
        this.#opts.dictionaryFlag &&
        this.#packsFor(path).length > 0
      ) {
        const language = error.language?.toLowerCase();
        const drops =
          language !== undefined &&
          this.#packsFor(path).some((p) => p.language.toLowerCase() === language);
        this.#opts.onLog?.(
          drops
            ? `dictionary pack for ${language} refused, checking without it: ${error.message}`
            : `dictionary packs refused, checking without them: ${error.message}`,
        );
        this.#opts.onPackRefused?.(drops ? language : undefined, error.message);
        // Only a named pack goes and the others are tried again; with no name every pack goes. Either is
        // remembered for the project, so a respawn neither retries it nor warns again.
        this.#remember(path, drops ? language : undefined);
        return await this.#load(path, drops);
      }
      this.#set({ kind: "error", project: path, error });
      return { ok: false, error };
    }
  }

  /**
   * Sends the project's word lists to a serve that just started: the host's files first, then what `wordLists()` last
   * sent per language. One that PanGloss refuses (a language the project does not hold, a document it will not read)
   * is logged and skipped, never a failed load. Returns the last `inputsStamp` PanGloss answered with.
   */
  async #resendWordLists(client: ServeClient): Promise<string | undefined> {
    let stamp: string | undefined;
    let requests: WordListsRequest[];
    try {
      requests = this.#opts.wordLists ? [...this.#opts.wordLists()] : [...this.#wordLists.values()];
    } catch (e) {
      this.#opts.onLog?.(
        `word lists not sent after start: ${e instanceof Error ? e.message : String(e)}`,
      );
      return undefined;
    }
    for (const request of requests) {
      if (this.#client !== client) return stamp;
      try {
        const answer = mapWordLists(await client.request("wordLists", { ...request }));
        if (!answer.ok) throw new ServeError(answer.error.code, answer.error.message);
        if (answer.value.inputsStamp !== undefined) stamp = answer.value.inputsStamp;
        this.#hold(client, answer.value.language, request);
        this.#opts.onWordListsTaken?.(request);
      } catch (e) {
        const error = asError(e);
        const why = error.reason ? ` (${error.reason})` : "";
        this.#opts.onLog?.(
          `word lists${error.language ? ` for ${error.language}` : ""} not sent after start${why}: ${error.message}`,
        );
        this.#opts.onWordListsRefused?.(request, error);
      }
    }
    return stamp;
  }

  /**
   * Sends the host's text-policy files to a serve that just started, read fresh (never a copy kept from an earlier
   * start). One PanGloss refuses (another language than the session's, a document it will not read) is logged and
   * skipped, never a failed load. Returns the last `inputsStamp` PanGloss answered with.
   */
  async #resendTextPolicy(client: ServeClient): Promise<string | undefined> {
    let stamp: string | undefined;
    let requests: TextPolicyRequest[];
    try {
      requests = [...(this.#opts.textPolicy?.() ?? [])];
    } catch (e) {
      this.#opts.onLog?.(
        `text policy not sent after start: ${e instanceof Error ? e.message : String(e)}`,
      );
      return undefined;
    }
    for (const request of requests) {
      if (this.#client !== client) return stamp;
      try {
        const answer = mapTextPolicy(await client.request("textPolicy", { ...request }));
        if (!answer.ok) throw new ServeError(answer.error.code, answer.error.message);
        stamp = answer.value.inputsStamp;
      } catch (e) {
        const error = asError(e);
        const why = error.reason ? ` (${error.reason})` : "";
        this.#opts.onLog?.(`text policy not sent after start${why}: ${error.message}`);
      }
    }
    return stamp;
  }

  /** The client of a loaded project; a crashed server restarts on the next call. */
  async #ready(): Promise<Result<ServeClient>> {
    if (this.#loading) await this.#loading;
    // Too old is not a crash: starting the same binary again would only fail again.
    if (this.#state.kind === "error" && this.#state.error.code === "pangloss_too_old")
      return { ok: false, error: this.#state.error };
    if (this.#project && (!this.#client?.alive || this.#state.kind === "error")) {
      const loaded = await this.loadProject(this.#project);
      if (!loaded.ok) return loaded;
    }
    const client = this.#client;
    if (!client || this.#state.kind !== "ready") return fail("not_loaded", "no project loaded");
    return { ok: true, value: client };
  }

  /** A dead server shows in the status bar; a bad request does not change the state. */
  #failed(client: ServeClient, e: unknown): { ok: false; error: EngineError } {
    const error = asError(e);
    if (!client.alive && this.#project) this.#set({ kind: "error", project: this.#project, error });
    return { ok: false, error };
  }

  async analyze(word: string, opts: AnalyzeOptions = {}): Promise<Result<WordAnalysis>> {
    if (word === "" || /\s/.test(word)) {
      return fail("bad_request", "analyze takes one word without whitespace");
    }
    const ready = await this.#ready();
    if (!ready.ok) return ready;
    const client = ready.value;
    const detail = opts.detail ?? "full";
    try {
      const reply = await client.request(
        "parse",
        {
          word,
          ...(detail === "full" ? { traceDetails: true } : {}),
          ...(opts.casePolicy !== undefined ? { casePolicy: opts.casePolicy } : {}),
        },
        requestOptions(opts),
      );
      // A cancelled parse is a `result` with status CANCELLED and no analyses.
      if (reply.stopReason === "cancelled" || reply.status === "CANCELLED") {
        return fail("cancelled", "analysis cancelled");
      }
      if (detail !== "full") return mapLight(word, reply);
      const full = mapFull(word, reply);
      return full.ok
        ? { ok: true, value: nameSupplied(full.value, this.#lexiconTaken?.doc) }
        : full;
    } catch (e) {
      return this.#failed(client, e);
    }
  }

  async readings(word: string, opts: ReadingsOptions = {}): Promise<Result<WordReadings>> {
    if (word === "" || /\s/.test(word)) {
      return fail("bad_request", "readings takes one word without whitespace");
    }
    const ready = await this.#ready();
    if (!ready.ok) return ready;
    const client = ready.value;
    try {
      const reply = await client.request(
        "parse",
        {
          word,
          analyses: true,
          ...(opts.casePolicy !== undefined ? { casePolicy: opts.casePolicy } : {}),
        },
        requestOptions(opts),
      );
      if (reply.stopReason === "cancelled" || reply.status === "CANCELLED") {
        return fail("cancelled", "analysis cancelled");
      }
      return mapReadings(word, reply);
    } catch (e) {
      return this.#failed(client, e);
    }
  }

  async segment<R extends SegmentRequest>(
    request: R,
    opts: RequestOptions = {},
  ): Promise<Result<SegmentResult<R>>> {
    const ready = await this.#ready();
    if (!ready.ok) return ready;
    const client = ready.value;
    try {
      const reply = await client.request("segment", { ...request }, requestOptions(opts));
      // `mapSegment` returns the shape of `request.mode`, which `R` names.
      return mapSegment(request.mode, reply) as Result<SegmentResult<R>>;
    } catch (e) {
      return this.#failed(client, e);
    }
  }

  async check(words: string[], opts: CheckOptions = {}): Promise<Result<CheckVerdict[]>> {
    const r = await this.checkStamped(words, opts);
    return r.ok ? { ok: true, value: r.value.verdicts } : r;
  }

  async checkStamped(words: string[], opts: CheckOptions = {}): Promise<Result<CheckReply>> {
    if (words.some((w) => w === "")) return fail("bad_request", "check takes non-empty words");
    const ready = await this.#ready();
    if (!ready.ok) return ready;
    if (!supportsOp(this, "check"))
      return fail("unsupported_op", "this PanGloss does not list check in its ready capabilities");
    const client = ready.value;
    try {
      const reply = await client.request(
        "check",
        {
          checks: words.map((word) => ({ word })),
          ...(opts.languages ? { languages: opts.languages } : {}),
          ...(opts.casePolicy ? { casePolicy: opts.casePolicy } : {}),
        },
        requestOptions(opts),
      );
      return mapCheckReply(reply, words.length);
    } catch (e) {
      return this.#failed(client, e);
    }
  }

  async classify(words: string[], opts: ClassifyOptions = {}): Promise<Result<ClassifyOutcome>> {
    if (words.length === 0) return { ok: true, value: { results: [], complete: true } };
    if (words.length > CLASSIFY_MAX_WORDS)
      return fail("bad_request", `classify takes at most ${CLASSIFY_MAX_WORDS} words a request`);
    if (words.some((w) => w === "")) return fail("bad_request", "classify takes non-empty words");
    if (opts.signal?.aborted) return fail("cancelled", "classify cancelled");
    const ready = await this.#ready();
    if (!ready.ok) return ready;
    if (!supportsOp(this, "classify"))
      return fail(
        "unsupported_op",
        "this PanGloss does not list classify in its ready capabilities",
      );
    const client = ready.value;
    try {
      const reply = await client.request(
        "classify",
        {
          words,
          ...(opts.languages ? { languages: opts.languages } : {}),
          ...(opts.casePolicy ? { casePolicy: opts.casePolicy } : {}),
          ...(opts.includeSummary ? { includeSummary: true } : {}),
          ...(opts.similarity ? { similarity: opts.similarity } : {}),
          ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
        },
        requestOptions(opts),
      );
      return mapClassify(reply, words.length);
    } catch (e) {
      return this.#failed(client, e);
    }
  }

  async suggest(word: string, opts: SuggestOptions = {}): Promise<Result<SuggestOutcome>> {
    if (word === "") return fail("bad_request", "suggest takes a non-empty word");
    const ready = await this.#ready();
    if (!ready.ok) return ready;
    if (!supportsOp(this, "suggest"))
      return fail(
        "unsupported_op",
        "this PanGloss does not list suggest in its ready capabilities",
      );
    const client = ready.value;
    // A first answer is asked for only where this PanGloss advertises staging; otherwise one reply, as before.
    const staged =
      opts.firstAnswerMs !== undefined &&
      this.#state.kind === "ready" &&
      this.#state.suggestStaging !== undefined;
    try {
      const reply = await client.request(
        "suggest",
        {
          word,
          ...(staged ? { firstAnswerMs: opts.firstAnswerMs } : {}),
          ...(opts.languages ? { languages: opts.languages } : {}),
          ...(opts.maxSuggestions !== undefined ? { maxSuggestions: opts.maxSuggestions } : {}),
          ...(opts.maxEdits !== undefined ? { maxEdits: opts.maxEdits } : {}),
          ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
          ...(opts.costTable ? { costTable: opts.costTable } : {}),
          ...(opts.documentId !== undefined ? { documentId: opts.documentId } : {}),
        },
        {
          ...requestOptions(opts),
          ...(staged && opts.onPartial
            ? {
                onFrame: (frame) => {
                  const partial = mapSuggest(frame as unknown as ServeResult);
                  if (partial.ok) opts.onPartial?.(partial.value);
                },
              }
            : {}),
        },
      );
      return mapSuggest(reply);
    } catch (e) {
      return this.#failed(client, e);
    }
  }

  async screen(
    objects: ScreenObject[],
    words: string[],
    opts: ScreenOptions = {},
  ): Promise<Result<ScreenResult>> {
    if (objects.length === 0) return fail("bad_request", "a query needs at least one object");
    for (const w of words) {
      if (w === "" || /\s/.test(w)) {
        return fail(
          "bad_request",
          `wordform ${JSON.stringify(w)} must be non-empty without whitespace`,
        );
      }
    }
    if (opts.signal?.aborted) return fail("cancelled", "screen cancelled");
    if (words.length === 0) {
      return { ok: true, value: { rows: [], status: { state: "followed", members: [] } } };
    }
    const ready = await this.#ready();
    if (!ready.ok) return ready;
    if (!supportsOp(this, "screen"))
      return fail("unsupported_op", "this PanGloss does not list screen in its ready capabilities");
    const client = ready.value;
    const parts: ScreenResult[] = [];
    try {
      // Serve takes 100,000 words and 1 MiB a request; batches keep each reply quick and a cancel prompt.
      for (const batch of screenBatches(words)) {
        const reply = await client.request(
          "screen",
          {
            words: batch,
            queries: [{ name: QUERY_NAME, objects }],
            ...(opts.casePolicy !== undefined ? { casePolicy: opts.casePolicy } : {}),
          },
          requestOptions(opts),
        );
        const mapped = mapScreen(reply, batch);
        if (!mapped.ok) return mapped;
        parts.push(mapped.value);
      }
      return { ok: true, value: joinScreens(parts) };
    } catch (e) {
      return this.#failed(client, e);
    }
  }

  async stems(words: string[], opts: StemsOptions = {}): Promise<Result<StemsOutcome>> {
    if (words.length === 0)
      return {
        ok: true,
        value: { results: [], ...(opts.groupByStem ? { candidates: [] } : {}), complete: true },
      };
    if (words.length > STEMS_MAX_WORDS)
      return fail("bad_request", `stems takes at most ${STEMS_MAX_WORDS} words a request`);
    for (const w of words) {
      if (w === "" || /\s/.test(w))
        return fail(
          "bad_request",
          `stems takes words without whitespace, got ${JSON.stringify(w)}`,
        );
    }
    const limit = opts.limit;
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1))
      return fail("bad_request", "stems limit is a whole number, 1 or more");
    if (opts.signal?.aborted) return fail("cancelled", "stems cancelled");
    const ready = await this.#ready();
    if (!ready.ok) return ready;
    if (!supportsOp(this, STEMS_BATCH_CAPABILITY))
      return fail("unsupported_op", "this PanGloss does not take words[] on stems");
    const client = ready.value;
    // Serve takes `words` (1 to 500) and an optional `limit` (1 or more stems; absent: every choice found) in one
    // request and answers in input order; a stop returns the finished prefix, which `mapStems` reads and the caller
    // resumes after.
    try {
      const reply = await client.request(
        "stems",
        {
          words,
          ...(limit !== undefined ? { limit } : {}),
          ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
          ...(opts.groupByStem !== undefined ? { groupByStem: opts.groupByStem } : {}),
          ...(opts.wordCounts !== undefined ? { wordCounts: opts.wordCounts } : {}),
        },
        requestOptions(opts),
      );
      return mapStems(reply, words);
    } catch (e) {
      return this.#failed(client, e);
    }
  }

  async stemPreview(
    word: string,
    stem: string,
    cls: ClassSignature,
    opts: RequestOptions = {},
  ): Promise<Result<StemPreview>> {
    if (word === "" || /\s/.test(word) || stem === "" || /\s/.test(stem))
      return fail("bad_request", "stems preview takes a word and a stem without whitespace");
    if (opts.signal?.aborted) return fail("cancelled", "stems cancelled");
    const ready = await this.#ready();
    if (!ready.ok) return ready;
    if (!supportsOp(this, "stems"))
      return fail("unsupported_op", "this PanGloss does not list stems in its ready capabilities");
    const client = ready.value;
    try {
      const reply = await client.request(
        "stems",
        { word, stem, class: cls.id },
        requestOptions(opts),
      );
      return mapStemPreview(reply);
    } catch (e) {
      return this.#failed(client, e);
    }
  }

  async inventory(opts: RequestOptions = {}): Promise<Result<InventoryOutcome>> {
    if (opts.signal?.aborted) return fail("cancelled", "inventory cancelled");
    const ready = await this.#ready();
    if (!ready.ok) return ready;
    if (!supportsOp(this, "inventory"))
      return fail(
        "unsupported_op",
        "this PanGloss does not list inventory in its ready capabilities",
      );
    const client = ready.value;
    try {
      const reply = await client.request("inventory", {}, requestOptions(opts));
      return mapInventory(reply);
    } catch (e) {
      return this.#failed(client, e);
    }
  }

  async lexiconSuppliedRoots(
    opts: LexiconSuppliedRootsOptions = {},
  ): Promise<Result<LexiconSuppliedRootsOutcome>> {
    if (opts.signal?.aborted) return fail("cancelled", "lexiconSuppliedRoots cancelled");
    const ready = await this.#ready();
    if (!ready.ok) return ready;
    if (!supportsOp(this, "lexiconSuppliedRoots"))
      return fail(
        "unsupported_op",
        "this PanGloss does not list lexiconSuppliedRoots in its ready capabilities",
      );
    const client = ready.value;
    try {
      const reply = await client.request(
        "lexiconSuppliedRoots",
        {
          ...(opts.class !== undefined ? { class: opts.class } : {}),
          ...(opts.gloss !== undefined ? { gloss: opts.gloss } : {}),
          ...(opts.maxWork !== undefined ? { maxWork: opts.maxWork } : {}),
          ...(opts.wordTimeoutMs !== undefined ? { wordTimeoutMs: opts.wordTimeoutMs } : {}),
          ...(opts.maxMemMib !== undefined ? { maxMemMib: opts.maxMemMib } : {}),
        },
        requestOptions(opts),
      );
      return mapLexiconSuppliedRoots(reply);
    } catch (e) {
      return this.#failed(client, e);
    }
  }

  async lexiconEntry(opts: LexiconEntryOptions = {}): Promise<Result<LexiconEntryOutcome>> {
    if (opts.signal?.aborted) return fail("cancelled", "lexiconEntry cancelled");
    const ready = await this.#ready();
    if (!ready.ok) return ready;
    if (!supportsOp(this, "lexiconEntry"))
      return fail(
        "unsupported_op",
        "this PanGloss does not list lexiconEntry in its ready capabilities",
      );
    const client = ready.value;
    try {
      const reply = await client.request(
        "lexiconEntry",
        {
          ...(opts.entryIds !== undefined ? { entryIds: opts.entryIds } : {}),
          ...(opts.senseIds !== undefined ? { senseIds: opts.senseIds } : {}),
          ...(opts.msaIds !== undefined ? { msaIds: opts.msaIds } : {}),
          ...(opts.glossWs !== undefined ? { glossWs: opts.glossWs } : {}),
          ...(opts.maxWork !== undefined ? { maxWork: opts.maxWork } : {}),
          ...(opts.wordTimeoutMs !== undefined ? { wordTimeoutMs: opts.wordTimeoutMs } : {}),
          ...(opts.maxMemMib !== undefined ? { maxMemMib: opts.maxMemMib } : {}),
        },
        requestOptions(opts),
      );
      return mapLexiconEntry(reply);
    } catch (e) {
      return this.#failed(client, e);
    }
  }

  async lexiconSearch(
    query: string,
    opts: LexiconSearchOptions = {},
  ): Promise<Result<LexiconSearchOutcome>> {
    if (opts.category === "") return fail("bad_request", "lexiconSearch category cannot be empty");
    if (opts.slot === "") return fail("bad_request", "lexiconSearch slot cannot be empty");
    if (opts.signal?.aborted) return fail("cancelled", "lexiconSearch cancelled");
    const ready = await this.#ready();
    if (!ready.ok) return ready;
    if (!supportsOp(this, "lexiconSearch"))
      return fail(
        "unsupported_op",
        "this PanGloss does not list lexiconSearch in its ready capabilities",
      );
    const client = ready.value;
    try {
      const reply = await client.request(
        "lexiconSearch",
        {
          query,
          ...(opts.kind !== undefined ? { kind: opts.kind } : {}),
          ...(opts.category !== undefined ? { category: opts.category } : {}),
          ...(opts.slot !== undefined ? { slot: opts.slot } : {}),
          ...(opts.glossWs !== undefined ? { glossWs: opts.glossWs } : {}),
          ...(opts.entryGuids !== undefined ? { entryGuids: opts.entryGuids } : {}),
          ...(opts.senseGuids !== undefined ? { senseGuids: opts.senseGuids } : {}),
          ...(opts.msaGuids !== undefined ? { msaGuids: opts.msaGuids } : {}),
          ...(opts.matchCase !== undefined ? { matchCase: opts.matchCase } : {}),
          ...(opts.wholeWord !== undefined ? { wholeWord: opts.wholeWord } : {}),
          ...(opts.limit !== undefined ? { limit: opts.limit } : {}),
          ...(opts.costTable !== undefined ? { costTable: opts.costTable } : {}),
          ...(opts.maxWork !== undefined ? { maxWork: opts.maxWork } : {}),
          ...(opts.wordTimeoutMs !== undefined ? { wordTimeoutMs: opts.wordTimeoutMs } : {}),
          ...(opts.maxMemMib !== undefined ? { maxMemMib: opts.maxMemMib } : {}),
        },
        requestOptions(opts),
      );
      return mapLexiconSearch(reply);
    } catch (e) {
      return this.#failed(client, e);
    }
  }

  async templates(pos?: string, opts: TemplatesOptions = {}): Promise<Result<TemplatesOutcome>> {
    if (pos === "") return fail("bad_request", "templates pos cannot be empty");
    if (opts.signal?.aborted) return fail("cancelled", "templates cancelled");
    const ready = await this.#ready();
    if (!ready.ok) return ready;
    if (!supportsOp(this, "templates"))
      return fail(
        "unsupported_op",
        "this PanGloss does not list templates in its ready capabilities",
      );
    const client = ready.value;
    try {
      const reply = await client.request(
        "templates",
        {
          ...(pos !== undefined ? { pos } : {}),
          ...(opts.maxWork !== undefined ? { maxWork: opts.maxWork } : {}),
          ...(opts.wordTimeoutMs !== undefined ? { wordTimeoutMs: opts.wordTimeoutMs } : {}),
          ...(opts.maxMemMib !== undefined ? { maxMemMib: opts.maxMemMib } : {}),
        },
        requestOptions(opts),
      );
      return mapTemplates(reply);
    } catch (e) {
      return this.#failed(client, e);
    }
  }

  async generate(
    req: GenerateRequest,
    opts: RequestOptions = {},
  ): Promise<Result<GenerateOutcome>> {
    if (req.attestedWords !== undefined && req.attestedWordsFile !== undefined) {
      return fail(
        "bad_request",
        "generate takes at most one of attestedWords and attestedWordsFile",
      );
    }
    const effectiveOpts: RequestOptions = {
      ...(req.signal ? { signal: req.signal } : {}),
      ...(req.lane ? { lane: req.lane } : {}),
      ...opts,
    };
    if (effectiveOpts.signal?.aborted) return fail("cancelled", "generate cancelled");
    const ready = await this.#ready();
    if (!ready.ok) return ready;
    if (!supportsOp(this, "generate"))
      return fail(
        "unsupported_op",
        "this PanGloss does not list generate in its ready capabilities",
      );
    const client = ready.value;
    try {
      const cleanRef = (r: GenerateRequest["morphemes"][number]) => ({
        entryGuid: r.entryGuid,
        msaGuid: r.msaGuid,
        ...(r.msaClass !== undefined ? { msaClass: r.msaClass } : {}),
        ...(r.formGuid !== undefined ? { formGuid: r.formGuid } : {}),
      });
      const reply = await client.request(
        "generate",
        {
          request: {
            schemaVersion: 1,
            root: cleanRef(req.root),
            morphemes: req.morphemes.map(cleanRef),
          },
          ...(req.trace !== undefined ? { trace: req.trace } : {}),
          ...(req.maxSeeds !== undefined ? { maxSeeds: req.maxSeeds } : {}),
          ...(req.maxTraceSteps !== undefined ? { maxTraceSteps: req.maxTraceSteps } : {}),
          ...(req.maxWork !== undefined ? { maxWork: req.maxWork } : {}),
          ...(req.wordTimeoutMs !== undefined ? { wordTimeoutMs: req.wordTimeoutMs } : {}),
          ...(req.maxMemMib !== undefined ? { maxMemMib: req.maxMemMib } : {}),
          ...(req.attestedWords !== undefined ? { attestedWords: req.attestedWords } : {}),
          ...(req.attestedWordsFile !== undefined
            ? { attestedWordsFile: req.attestedWordsFile }
            : {}),
        },
        requestOptions(effectiveOpts),
      );
      return mapGenerate(reply);
    } catch (e) {
      return this.#failed(client, e);
    }
  }

  async lexicon(doc: LexiconDocument, opts: RequestOptions = {}): Promise<Result<LexiconReport>> {
    const ready = await this.#ready();
    if (!ready.ok) return ready;
    if (!supportsOp(this, "lexicon"))
      return fail(
        "unsupported_op",
        "this PanGloss does not list lexicon in its ready capabilities",
      );
    const client = ready.value;
    const sent: Sent = { client, content: lexiconContent(doc), doc };
    this.#lexiconSent = sent;
    const refused = () => {
      if (this.#lexiconSent === sent) this.#lexiconSent = this.#lexiconTaken;
    };
    try {
      const reply = await client.request(
        "lexicon",
        { document: toWire(doc) },
        requestOptions(opts),
      );
      const mapped = mapLexicon(reply);
      if (mapped.ok) {
        sent.notice = inactiveNotice(mapped.value);
        this.#lexiconTaken = sent;
      } else refused();
      if (
        mapped.ok &&
        this.#client === client &&
        this.#state.kind === "ready" &&
        mapped.value.inputsStamp !== undefined &&
        mapped.value.inputsStamp !== this.#state.inputsStamp
      ) {
        this.#set({ ...this.#state, inputsStamp: mapped.value.inputsStamp });
      }
      return mapped;
    } catch (e) {
      refused();
      return this.#failed(client, e);
    }
  }

  sentLexicon(): SentLexicon | undefined {
    const sent = this.#lexiconSent;
    if (!sent || sent.client !== this.#client || !sent.client.alive) return undefined;
    return { content: sent.content, notice: sent.notice };
  }

  acceptedWordList(language: string): string | undefined {
    const held = this.#held;
    if (!held || held.client !== this.#client || !held.client.alive) return undefined;
    return held.byLanguage.get(language.toLowerCase());
  }

  #hold(client: ServeClient, language: string, request: WordListsRequest): void {
    if (
      request.mode === "patch" ||
      !("document" in request) ||
      typeof request.document !== "string"
    )
      return;
    if (this.#held?.client !== client) this.#held = { client, byLanguage: new Map() };
    this.#held.byLanguage.set(language.toLowerCase(), request.document);
  }

  async wordLists(
    request: WordListsRequest,
    opts: RequestOptions = {},
  ): Promise<Result<WordListsReport>> {
    const rec = request as Record<string, unknown>;
    const mode = rec.mode ?? "replace";
    const isPatch = mode === "patch";
    if (isPatch) {
      const allowed = new Set(["mode", "document", "path", "language", "edits"]);
      const docs = ["document", "path"].filter((k) => typeof rec[k] === "string");
      if (
        Object.keys(rec).some((k) => !allowed.has(k)) ||
        docs.length > 1 ||
        !Array.isArray(rec.edits)
      )
        return fail(
          "bad_request",
          "wordLists patch takes edits[] and at most one of document and path",
        );
    } else {
      const given = ["document", "path"].filter((k) => typeof rec[k] === "string");
      const allowed = new Set(["mode", "document", "path"]);
      if (mode !== "replace" || Object.keys(rec).some((k) => !allowed.has(k)) || given.length !== 1)
        return fail("bad_request", "wordLists takes exactly one of document and path");
    }
    if (opts.signal?.aborted) return fail("cancelled", "wordLists cancelled");
    const ready = await this.#ready();
    if (!ready.ok) return ready;
    if (!supportsOp(this, "wordLists"))
      return fail(
        "unsupported_op",
        "this PanGloss does not list wordLists in its ready capabilities",
      );
    const client = ready.value;
    try {
      const reply = await client.request("wordLists", { ...request }, requestOptions(opts));
      const mapped = mapWordLists(reply);
      // `mode: "patch"` is read-only: never alter `#wordLists`, `acceptedWordList`, or `inputsStamp`.
      if (!isPatch && mapped.ok && this.#client === client) {
        this.#hold(client, mapped.value.language, request);
        // Kept per language, so a serve started later (a crash, an eviction) is sent the same lists.
        // With a host that supplies the files at every start (`wordLists` option) they are always read fresh, as the
        // lexicon is: a file edited or deleted while the serve was down must not be overwritten or brought back.
        if (!this.#opts.wordLists)
          this.#wordLists.set(mapped.value.language.toLowerCase(), { ...request });
        if (
          this.#state.kind === "ready" &&
          mapped.value.inputsStamp !== undefined &&
          mapped.value.inputsStamp !== this.#state.inputsStamp
        ) {
          this.#set({ ...this.#state, inputsStamp: mapped.value.inputsStamp });
        }
      }
      return mapped;
    } catch (e) {
      return this.#failed(client, e);
    }
  }

  patchWordLists(
    request: WordListsPatchRequest,
    opts: RequestOptions = {},
  ): Promise<Result<WordListsReport>> {
    return this.wordLists({ ...request, mode: "patch" }, opts);
  }

  async keyboardCostTable(
    request: KeyboardCostTableRequest,
    opts: RequestOptions = {},
  ): Promise<Result<KeyboardCostTable>> {
    // PanGloss answers a request naming nothing with US QWERTY (`chosenBy: "default"`). Vern never asks for that.
    // A value, not a key: `{ layout: undefined }` would serialize as `{}` and be answered with US QWERTY.
    const given = (k: string) => {
      const v = (request as Record<string, unknown>)[k];
      return typeof v === "string" && v !== "";
    };
    const named = ["layout", "language", "kmx"].filter(given);
    if (
      named.length !== 1 ||
      Object.keys(request).some((k) => !given(k)) ||
      (named[0] === "kmx" && !(given("keyboardId") && given("keyboardVersion")))
    )
      return fail(
        "bad_request",
        "keyboardCostTable takes exactly one of layout, language and kmx (an empty request would answer US QWERTY)",
      );
    if (opts.signal?.aborted) return fail("cancelled", "keyboardCostTable cancelled");
    const ready = await this.#ready();
    if (!ready.ok) return ready;
    if (!supportsOp(this, "keyboardCostTable"))
      return fail(
        "unsupported_op",
        "this PanGloss does not list keyboardCostTable in its ready capabilities",
      );
    const client = ready.value;
    try {
      const reply = await client.request("keyboardCostTable", { ...request }, requestOptions(opts));
      return mapKeyboardCostTable(reply);
    } catch (e) {
      return this.#failed(client, e);
    }
  }

  async textPolicy(
    request: TextPolicyRequest,
    opts: RequestOptions = {},
  ): Promise<Result<TextPolicyOutcome>> {
    const given = request as Record<string, unknown>;
    const mode =
      given.mode ??
      (typeof given.document === "string" || typeof given.path === "string" ? "set" : "get");
    const isPatch = mode === "patch";
    const docs = ["document", "path"].filter((k) => typeof given[k] === "string");
    if (isPatch) {
      const allowed = new Set(["mode", "document", "path", "language", "edits"]);
      if (
        Object.keys(given).some((k) => !allowed.has(k)) ||
        docs.length > 1 ||
        !Array.isArray(given.edits)
      )
        return fail(
          "bad_request",
          "textPolicy patch takes edits[] and at most one of document and path",
        );
    } else if (
      Object.keys(given).some((k) => !["mode", "document", "path"].includes(k)) ||
      !["get", "set", "clear"].includes(mode as string) ||
      Object.keys(given).some((k) => k !== "mode" && typeof given[k] !== "string") ||
      docs.length !== (mode === "set" ? 1 : 0)
    ) {
      return fail(
        "bad_request",
        "textPolicy takes mode get or clear alone, or mode set with exactly one of document and path",
      );
    }
    if (opts.signal?.aborted) return fail("cancelled", "textPolicy cancelled");
    const ready = await this.#ready();
    if (!ready.ok) return ready;
    if (!supportsOp(this, "textPolicy"))
      return fail(
        "unsupported_op",
        "this PanGloss does not list textPolicy in its ready capabilities",
      );
    const client = ready.value;
    try {
      const reply = await client.request("textPolicy", { ...request }, requestOptions(opts));
      const mapped = mapTextPolicy(reply);
      // `mode: "patch"` is read-only: never alter session `inputsStamp`.
      if (
        !isPatch &&
        mapped.ok &&
        this.#client === client &&
        this.#state.kind === "ready" &&
        mapped.value.inputsStamp !== this.#state.inputsStamp
      ) {
        this.#set({ ...this.#state, inputsStamp: mapped.value.inputsStamp });
      }
      return mapped;
    } catch (e) {
      return this.#failed(client, e);
    }
  }

  patchTextPolicy(
    request: TextPolicyPatchRequest,
    opts: RequestOptions = {},
  ): Promise<Result<TextPolicyOutcome>> {
    return this.textPolicy({ ...request, mode: "patch" }, opts);
  }

  async documentStats(
    request: DocumentStatsRequest,
    opts: RequestOptions = {},
  ): Promise<Result<DocumentStatsOutcome>> {
    const idBytes = Buffer.byteLength(request.documentId, "utf8");
    if (request.documentId === "" || idBytes > DOCUMENT_STATS_MAX_ID_BYTES) {
      return fail(
        "bad_request",
        `documentStats documentId must be 1..${DOCUMENT_STATS_MAX_ID_BYTES} UTF-8 bytes`,
      );
    }
    if (request.close && (request.edits !== undefined || request.replace !== undefined)) {
      return fail("bad_request", "documentStats close is exclusive with edits and replace");
    }
    if (request.close && (request.include !== undefined || request.maxChecks !== undefined)) {
      return fail("bad_request", "documentStats close is exclusive with include and maxChecks");
    }
    if (request.edits !== undefined && request.replace !== undefined) {
      return fail("bad_request", "documentStats edits and replace are exclusive");
    }
    if (request.language !== undefined && request.grammarId !== undefined) {
      return fail("bad_request", "documentStats language and grammarId are exclusive");
    }
    if (
      request.maxChecks !== undefined &&
      (!Number.isInteger(request.maxChecks) || request.maxChecks < 0 || request.maxChecks > 4096)
    ) {
      return fail("bad_request", "documentStats maxChecks must be an integer in 0..4096");
    }
    const effectiveOpts: RequestOptions = {
      ...(request.signal ? { signal: request.signal } : {}),
      ...(request.lane ? { lane: request.lane } : {}),
      ...opts,
    };
    if (effectiveOpts.signal?.aborted) return fail("cancelled", "documentStats cancelled");
    // Closing on an idle, loading, errored, or exited server must never spawn or restart a child process.
    if (request.close && (this.#state.kind !== "ready" || !this.#client?.alive)) {
      return {
        ok: true,
        value: {
          documentId: request.documentId,
          open: false,
          openDocs: 0,
          usedBytes: 0,
          limits: { maxBytes: 0, maxDocs: 0 },
        },
      };
    }
    const ready = await this.#ready();
    if (!ready.ok) return ready;
    if (!supportsOp(this, "documentStats")) {
      return fail(
        "unsupported_op",
        "this PanGloss does not list documentStats in its ready capabilities",
      );
    }
    const client = ready.value;
    try {
      const reply = await client.request(
        "documentStats",
        {
          documentId: request.documentId,
          ...(request.edits !== undefined ? { edits: request.edits } : {}),
          ...(request.replace !== undefined ? { replace: request.replace } : {}),
          ...(request.close ? { close: true } : {}),
          ...(request.language !== undefined ? { language: request.language } : {}),
          ...(request.grammarId !== undefined ? { grammarId: request.grammarId } : {}),
          ...(request.include !== undefined ? { include: request.include } : {}),
          ...(request.maxChecks !== undefined ? { maxChecks: request.maxChecks } : {}),
          ...(request.maxWork !== undefined ? { maxWork: request.maxWork } : {}),
          ...(request.wordTimeoutMs !== undefined ? { wordTimeoutMs: request.wordTimeoutMs } : {}),
          ...(request.maxMemMib !== undefined ? { maxMemMib: request.maxMemMib } : {}),
        },
        requestOptions(effectiveOpts),
      );
      return mapDocumentStats(reply);
    } catch (e) {
      return this.#failed(client, e);
    }
  }

  async dispose(): Promise<void> {
    this.#epoch++;
    const client = this.#client;
    this.#client = undefined;
    this.#project = undefined;
    await client?.dispose();
    // A stopped serve holds no roots; a refusal shown for it no longer stands (a restart resends and may refuse again).
    this.#opts.onLexiconResent?.(undefined);
    this.#set({ kind: "idle" });
  }
}
