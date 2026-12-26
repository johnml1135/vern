import { type ChildProcessByStdio, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { isObj } from "./internal/util.ts";
import type {
  ReadyDiagnostic,
  ReadyDictionary,
  ReadyGrammar,
  ReadyInfo,
  ReadySpellingMarks,
  ReadyWritingSystem,
  ReadyWritingSystems,
} from "./types.ts";

// JSONL over stdio, per docs/formats/serve-protocol.md in PanGloss (pangloss.serve, schemaVersion 4).

export const SERVE_SCHEMA = "pangloss.serve";
export const SERVE_SCHEMA_VERSION = 4;

export interface ServeReady {
  type: "ready";
  schema: string;
  schemaVersion: number;
  loadMs: number;
  diagnostics: unknown[];
  // Additive within schemaVersion 4; any of these may be absent.
  grammarId?: string;
  grammarIdParts?: unknown;
  configHash?: string;
  capabilities?: unknown;
  engine?: unknown;
  limits?: unknown;
  /** What PanGloss recommends for a staged `suggest` (v0.42+): both whole milliseconds. */
  suggestStaging?: unknown;
  /** 64-hex hash of all PanGloss inputs (PanGloss #1397). */
  inputsStamp?: string;
  /** Whether the grammar has a non-empty script inventory (PanGloss #1441). */
  hasScriptInventory?: boolean;
  /** Display-only writing systems for the primary project (`ready.writingSystems`). */
  writingSystems?: unknown;
  /** Loaded Hunspell dictionary packs (`ready.dictionaries`). */
  dictionaries?: unknown;
  /** Loaded spelling-marks documents (`ready.spellingMarks`). */
  spellingMarks?: unknown;
  /** All loaded grammars in a multi-grammar session (`ready.grammars`). */
  grammars?: unknown;
}

/** The records of `ready.diagnostics` that carry a code; a record's missing level or description is left blank, not invented. */
function readyDiagnostics(raw: unknown): ReadyDiagnostic[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((d) =>
    isObj(d) && typeof d.code === "string"
      ? [
          {
            level: typeof d.level === "string" ? d.level : "",
            code: d.code,
            description: typeof d.description === "string" ? d.description : "",
            ...(Array.isArray(d.subjects) ? { subjects: d.subjects } : {}),
          },
        ]
      : [],
  );
}

const pickStrings = (o: Record<string, unknown>, keys: string[]) =>
  Object.fromEntries(keys.flatMap((k) => (typeof o[k] === "string" ? [[k, o[k]]] : [])));

const optStringArray = (v: unknown): string[] | undefined =>
  Array.isArray(v) && v.every((x) => typeof x === "string") ? v : undefined;

function readyWritingSystemList(raw: unknown): ReadyWritingSystem[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return raw.flatMap((item): ReadyWritingSystem[] => {
    if (!isObj(item) || typeof item.tag !== "string") return [];
    const exemplar = optStringArray(item.exemplar);
    const auxiliary = optStringArray(item.auxiliary);
    const punctuation = optStringArray(item.punctuation);
    return [
      {
        tag: item.tag,
        ...(item.direction === "ltr" || item.direction === "rtl"
          ? { direction: item.direction }
          : {}),
        ...(typeof item.defaultFont === "string" ? { defaultFont: item.defaultFont } : {}),
        ...(typeof item.default === "boolean" ? { default: item.default } : {}),
        ...(exemplar !== undefined ? { exemplar } : {}),
        ...(auxiliary !== undefined ? { auxiliary } : {}),
        ...(punctuation !== undefined ? { punctuation } : {}),
      },
    ];
  });
}

function readyWritingSystems(raw: unknown): ReadyWritingSystems | undefined {
  if (!isObj(raw)) return undefined;
  const vernacular = readyWritingSystemList(raw.vernacular);
  const analysis = readyWritingSystemList(raw.analysis);
  if (!vernacular || !analysis) return undefined;
  return { vernacular, analysis };
}

function readyDictionaries(raw: unknown): ReadyDictionary[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out = raw.flatMap((d): ReadyDictionary[] =>
    isObj(d) &&
    typeof d.language === "string" &&
    typeof d.sourceId === "string" &&
    typeof d.sourceSha256 === "string" &&
    typeof d.version === "string" &&
    typeof d.licence === "string"
      ? [
          {
            language: d.language,
            sourceId: d.sourceId,
            sourceSha256: d.sourceSha256,
            version: d.version,
            licence: d.licence,
          },
        ]
      : [],
  );
  return out.length > 0 ? out : undefined;
}

function readySpellingMarks(raw: unknown): ReadySpellingMarks[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out = raw.flatMap((m): ReadySpellingMarks[] =>
    isObj(m) &&
    typeof m.language === "string" &&
    typeof m.sourceSha256 === "string" &&
    Number.isInteger(m.correct) &&
    (m.correct as number) >= 0 &&
    Number.isInteger(m.incorrect) &&
    (m.incorrect as number) >= 0
      ? [
          {
            language: m.language,
            sourceSha256: m.sourceSha256,
            correct: m.correct as number,
            incorrect: m.incorrect as number,
            ...(typeof m.projectGuid === "string" ? { projectGuid: m.projectGuid } : {}),
          },
        ]
      : [],
  );
  return out.length > 0 ? out : undefined;
}

function readyGrammars(raw: unknown): ReadyGrammar[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out = raw.flatMap((g): ReadyGrammar[] => {
    if (!isObj(g) || typeof g.grammarId !== "string") return [];
    const writingSystems = readyWritingSystems(g.writingSystems);
    const diagnostics = readyDiagnostics(g.diagnostics);
    return [
      {
        grammarId: g.grammarId,
        ...(isObj(g.grammarIdParts)
          ? {
              grammarIdParts: pickStrings(g.grammarIdParts, [
                "semantic",
                "writingSystems",
                "engineBuild",
              ]),
            }
          : {}),
        ...(Array.isArray(g.languages)
          ? { languages: g.languages.filter((l): l is string => typeof l === "string") }
          : {}),
        ...(typeof g.default === "boolean" ? { default: g.default } : {}),
        ...(typeof g.configHash === "string" ? { configHash: g.configHash } : {}),
        ...(typeof g.inputsStamp === "string" ? { inputsStamp: g.inputsStamp } : {}),
        ...(writingSystems ? { writingSystems } : {}),
        ...(typeof g.hasScriptInventory === "boolean"
          ? { hasScriptInventory: g.hasScriptInventory }
          : {}),
        ...(diagnostics.length > 0 ? { diagnostics } : {}),
      },
    ];
  });
  return out.length > 0 ? out : undefined;
}

/** Reads the identity fields of `ready`. Absent or mistyped fields are left out, never defaulted. */
export function readyInfo(ready: ServeReady): ReadyInfo {
  const out: ReadyInfo = {};
  if (typeof ready.grammarId === "string") {
    out.grammar = {
      grammarId: ready.grammarId,
      cacheable: !ready.grammarId.endsWith("+unknown"),
      ...(typeof ready.configHash === "string" ? { configHash: ready.configHash } : {}),
    };
  }
  if (isObj(ready.grammarIdParts)) {
    out.grammarIdParts = pickStrings(ready.grammarIdParts, [
      "semantic",
      "writingSystems",
      "engineBuild",
    ]);
  }
  if (Array.isArray(ready.capabilities)) {
    out.capabilities = ready.capabilities.filter((c): c is string => typeof c === "string");
  }
  if (isObj(ready.suggestStaging)) {
    const { firstAnswerMs: first, timeoutMs: last } = ready.suggestStaging;
    // Both must be whole milliseconds with room between them (1..timeoutMs-1); anything else is not an advertisement.
    if (
      Number.isInteger(first) &&
      Number.isInteger(last) &&
      (first as number) >= 1 &&
      (first as number) < (last as number)
    )
      out.suggestStaging = { firstAnswerMs: first as number, timeoutMs: last as number };
  }
  if (isObj(ready.engine)) out.engine = pickStrings(ready.engine, ["version", "build"]);
  const diagnostics = readyDiagnostics(ready.diagnostics);
  if (diagnostics.length > 0) out.diagnostics = diagnostics;
  if (isObj(ready.limits)) {
    out.limits = Object.fromEntries(
      Object.entries(ready.limits).filter((e): e is [string, number] => typeof e[1] === "number"),
    );
  }
  const writingSystems = readyWritingSystems(ready.writingSystems);
  const dictionaries = readyDictionaries(ready.dictionaries);
  const spellingMarks = readySpellingMarks(ready.spellingMarks);
  const grammars = readyGrammars(ready.grammars);
  return {
    ...out,
    ...(typeof ready.inputsStamp === "string" ? { inputsStamp: ready.inputsStamp } : {}),
    ...(typeof ready.hasScriptInventory === "boolean"
      ? { hasScriptInventory: ready.hasScriptInventory }
      : {}),
    ...(writingSystems ? { writingSystems } : {}),
    ...(dictionaries ? { dictionaries } : {}),
    ...(spellingMarks ? { spellingMarks } : {}),
    ...(grammars ? { grammars } : {}),
  };
}

export interface ServeResult {
  id: string;
  type: "result";
  [key: string]: unknown;
}

/** A `partial` frame: a first answer to a request that asked for one, before its final `result` or `error`. Same body as a result. */
export type ServePartial = Omit<ServeResult, "type"> & { type: "partial" };

/** Request fields serve accepts, per op that vern sends. An op not listed is not checked. */
const KNOWN_FIELDS: Record<string, readonly string[]> = {
  parse: ["word", "traceDetails", "ruleTrace", "ruleCosts", "analyses", "morphSpans", "casePolicy"],
  check: ["checks", "languages", "casePolicy"],
  classify: ["words", "languages", "casePolicy", "includeSummary", "similarity", "timeoutMs"],
  suggest: [
    "word",
    "languages",
    "maxSuggestions",
    "maxEdits",
    "timeoutMs",
    "firstAnswerMs",
    "costTable",
    "documentId",
  ],
  documentStats: [
    "documentId",
    "edits",
    "replace",
    "close",
    "language",
    "grammarId",
    "include",
    "maxChecks",
    "maxWork",
    "wordTimeoutMs",
    "maxMemMib",
  ],
  segment: ["mode", "lang", "chars", "text", "spans", "offsetMap", "hyphens"],
  screen: ["words", "queries", "casePolicy"],
  stems: ["words", "limit", "timeoutMs", "word", "stem", "class", "groupByStem", "wordCounts"],
  lexicon: ["document"],
  lexiconSuppliedRoots: [
    "class",
    "gloss",
    "grammarId",
    "language",
    "maxWork",
    "wordTimeoutMs",
    "maxMemMib",
  ],
  lexiconEntry: [
    "entryIds",
    "senseIds",
    "msaIds",
    "glossWs",
    "maxWork",
    "wordTimeoutMs",
    "maxMemMib",
  ],
  lexiconSearch: [
    "query",
    "kind",
    "category",
    "slot",
    "glossWs",
    "entryGuids",
    "senseGuids",
    "msaGuids",
    "matchCase",
    "wholeWord",
    "limit",
    "costTable",
    "maxWork",
    "wordTimeoutMs",
    "maxMemMib",
  ],
  wordLists: ["mode", "document", "path", "language", "edits"],
  textPolicy: ["mode", "document", "path", "language", "edits"],
  keyboardCostTable: ["layout", "language", "kmx", "keyboardId", "keyboardVersion"],
  templates: ["pos", "maxWork", "wordTimeoutMs", "maxMemMib"],
  generate: [
    "request",
    "trace",
    "maxSeeds",
    "maxTraceSteps",
    "maxWork",
    "wordTimeoutMs",
    "maxMemMib",
    "attestedWords",
    "attestedWordsFile",
  ],
};

/** serve discards a request line longer than this (newline excluded) and answers `request_too_large` with a null id. */
export const MAX_REQUEST_LINE_BYTES = 1_048_576;

/**
 * Fields of the objects nested in a request, by op and path (`[]` is an array item): no narrower than
 * PanGloss v0.54.0's pangloss-service.schema.json (CheckItem, CheckRun, ScreenQuery, ScreenQueryObject, Generate,
 * WordListEdit, TextPolicyEdit, EquivalenceRule).
 * Only these paths are walked, so a `suggest` costTable is never visited. Add a path when vern sends a new one.
 */
const NESTED_FIELDS: Record<string, readonly string[]> = {
  "check.checks[]": ["word", "runs", "languages", "detectedLanguage"],
  "check.checks[].runs[]": ["text", "language"],
  "screen.queries[]": ["name", "objects"],
  "screen.queries[].objects[]": ["kind", "id", "mayBeAbsent"],
  "generate.request": ["schemaVersion", "root", "morphemes"],
  "generate.request.root": ["entryGuid", "msaGuid", "msaClass", "formGuid"],
  "generate.request.morphemes[]": ["entryGuid", "msaGuid", "msaClass", "formGuid"],
  "wordLists.edits[]": ["op", "list", "words", "onConflict"],
  "textPolicy.edits[]": ["op", "key", "value", "list", "values", "rule", "id"],
  "textPolicy.edits[].rule": ["id", "from", "to", "note"],
  "documentStats.edits[]": ["added", "removed"],
};

/** The nested fields serve refuses when empty (`bad_request`), by path. */
const NON_EMPTY: Record<string, readonly string[]> = {
  "screen.queries[]": ["name"],
  "screen.queries[].objects[]": ["id"],
};

/** The first unknown field or empty id/name under `path`, walking only the paths in NESTED_FIELDS. */
function nestedViolation(path: string, value: unknown): string | undefined {
  if (Array.isArray(value)) {
    for (const item of value) {
      const v = nestedViolation(`${path}[]`, item);
      if (v) return v;
    }
    return undefined;
  }
  const known = NESTED_FIELDS[path];
  if (!known || typeof value !== "object" || value === null) return undefined;
  const mustHave = NON_EMPTY[path] ?? [];
  for (const [k, v] of Object.entries(value)) {
    if (!known.includes(k)) return `unknown request field ${k} in ${path}`;
    if (mustHave.includes(k) && v === "") return `empty ${k} in ${path}`;
    const inner = nestedViolation(`${path}.${k}`, v);
    if (inner) return inner;
  }
  return undefined;
}

function unknownFields(op: string, params: Record<string, unknown>): string | undefined {
  if (op === "") return "empty op";
  const known = KNOWN_FIELDS[op];
  const bad = known ? Object.keys(params).filter((k) => !known.includes(k)) : [];
  if (bad.length) return `unknown request field ${bad.join(", ")} for ${op}`;
  if (params.id === "") return `empty id for ${op}`;
  for (const [k, v] of Object.entries(params)) {
    const inner = nestedViolation(`${op}.${k}`, v);
    if (inner) return inner;
  }
  return undefined;
}

/** A serve `error` line as a ServeError, keeping `reason`, `supported`, `language`, and TOML `line`/`column`. */
function errorOf(msg: Record<string, unknown>): ServeError {
  return new ServeError(String(msg.code), String(msg.message), {
    ...(typeof msg.reason === "string" ? { reason: msg.reason } : {}),
    ...(typeof msg.supported === "number" ? { supported: msg.supported } : {}),
    ...(typeof msg.language === "string" ? { language: msg.language } : {}),
    ...(typeof msg.line === "number" && Number.isInteger(msg.line) && msg.line >= 1
      ? { line: msg.line }
      : {}),
    ...(typeof msg.column === "number" && Number.isInteger(msg.column) && msg.column >= 1
      ? { column: msg.column }
      : {}),
  });
}

export class ServeError extends Error {
  readonly code: string;
  /** The language a `fatal` bad_request is about (a refused dictionary pack), when serve names one. */
  readonly language?: string;
  /** The refusal's `reason` field, when it sent one. */
  readonly reason: string | undefined;
  /** The refusal's `supported` field (the schema version a `lexicon_schema_unsupported` reads). */
  readonly supported: number | undefined;
  /** 1-based line of a refused TOML document (`wordLists`, `textPolicy`, `suggestWeights`; PanGloss #1586). */
  readonly line?: number;
  /** 1-based Unicode scalar column of a refused TOML document (PanGloss #1586). */
  readonly column?: number;
  constructor(
    code: string,
    message: string,
    details: {
      language?: string;
      reason?: string;
      supported?: number;
      line?: number;
      column?: number;
    } = {},
  ) {
    super(message);
    this.name = "ServeError";
    this.code = code;
    if (details.language !== undefined) this.language = details.language;
    this.reason = details.reason;
    this.supported = details.supported;
    if (details.line !== undefined) this.line = details.line;
    if (details.column !== undefined) this.column = details.column;
  }
}

export interface ServeClientOptions {
  command: string;
  args: string[];
  /** Milliseconds to wait for `ready`. Loading a large project takes 7-9 s. */
  readyTimeoutMs?: number;
  /** Milliseconds to wait for each request. */
  requestTimeoutMs?: number;
  /** Milliseconds `dispose` waits for a cancelled request in flight before killing the server. Default 5000. */
  disposeGraceMs?: number;
  /** Receives each stderr line (logs). */
  onLog?: (line: string) => void;
}

interface Job {
  id: string;
  line: string;
  resolve: (r: ServeResult) => void;
  reject: (e: Error) => void;
  onFrame?: (frame: ServePartial) => void;
  timer?: NodeJS.Timeout;
  /** Removes the abort listener once the job is settled. */
  detach?: () => void;
}

export interface RequestOptions {
  /** `interactive` (default) is sent before any queued `background` request; FIFO inside a lane (#437). */
  lane?: "interactive" | "background";
  /** Aborting stops the request: a queued one is dropped, one in flight is cancelled in serve (`cancel` op). */
  signal?: AbortSignal;
  /** Called with each `partial` frame serve sends for this request, before the request settles. Nothing else reads them. */
  onFrame?: (frame: ServePartial) => void;
}

type Child = ChildProcessByStdio<Writable, Readable, Readable>;

/**
 * One `pangloss serve` child. Serve is serial, so requests go out one at a time and stdin stays open
 * until every reply is in (serve abandons queued requests on EOF, PanGloss #896). If the child dies
 * or a request times out, every pending request fails with a ServeError and `start()` may be called
 * again.
 */
export class ServeClient {
  #child: Child | undefined;
  #gen = 0;
  #nextId = 1;
  #nextCancel = 1;
  // Ids of the `cancel` requests sent; their replies are not a job's.
  #cancelIds = new Set<string>();
  // One queue per lane: serve is serial, so the order they leave in is the order the person feels.
  #queue: Job[] = [];
  #background: Job[] = [];
  #inflight: Job | undefined;
  #idleWaiters: (() => void)[] = [];
  #exited: Error | undefined;
  #ready: ServeReady | undefined;
  #stderrTail: string[] = [];
  readonly #opts: ServeClientOptions;

  constructor(opts: ServeClientOptions) {
    this.#opts = opts;
  }

  get ready(): ServeReady | undefined {
    return this.#ready;
  }

  /** True while a child is running (after `start()`, until it exits or is disposed). */
  get alive(): boolean {
    return this.#child !== undefined && this.#exited === undefined;
  }

  /** Spawn the server and wait for `ready`. Rejects with ServeError on `fatal`, exit or timeout. */
  start(): Promise<ServeReady> {
    if (this.alive) return Promise.reject(new ServeError("already_started", "server is running"));
    const { command, args, readyTimeoutMs = 60_000, onLog } = this.#opts;
    const gen = ++this.#gen;
    this.#exited = undefined;
    this.#ready = undefined;
    this.#stderrTail = [];
    this.#cancelIds.clear();
    const child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"] });
    this.#child = child;

    return new Promise<ServeReady>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new ServeError("ready_timeout", `no ready line within ${readyTimeoutMs} ms`));
        this.#fail(gen, new ServeError("ready_timeout", "server did not become ready"));
        child.kill();
      }, readyTimeoutMs);
      const settle =
        <T>(fn: (v: T) => void) =>
        (v: T) => {
          clearTimeout(timer);
          fn(v);
        };
      const onReady = settle(resolve);
      const onFatal = settle(reject);
      this.#onStartupFailure = onFatal;

      createInterface({ input: child.stdout }).on("line", (line) => {
        if (gen === this.#gen) this.#onLine(line, onReady, onFatal);
      });
      createInterface({ input: child.stderr }).on("line", (line) => {
        this.#stderrTail.push(line);
        if (this.#stderrTail.length > 5) this.#stderrTail.shift();
        onLog?.(line);
      });
      child.stdin.on("error", () => {
        // The close handler reports the failure.
      });
      child.on("error", (err) => this.#fail(gen, new ServeError("spawn_failed", err.message)));
      // `close`, not `exit`: stdout is drained first, so a `fatal` line wins over the exit.
      child.on("close", (code, signal) => {
        const tail = this.#stderrTail.length ? `: ${this.#stderrTail.join(" | ")}` : "";
        this.#fail(
          gen,
          new ServeError("exited", `server exited (code ${code}, signal ${signal})${tail}`),
        );
      });
    });
  }

  #onStartupFailure: (e: Error) => void = () => {};

  #onLine(line: string, onReady: (r: ServeReady) => void, onFatal: (e: Error) => void): void {
    if (line.trim() === "") return;
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(line) as Record<string, unknown>;
    } catch {
      this.#opts.onLog?.(`unparseable protocol line: ${line}`);
      return;
    }
    switch (msg.type) {
      case "ready": {
        const ready = msg as unknown as ServeReady;
        if (ready.schema !== SERVE_SCHEMA || ready.schemaVersion !== SERVE_SCHEMA_VERSION) {
          onFatal(
            new ServeError(
              "schema_mismatch",
              `expected ${SERVE_SCHEMA} ${SERVE_SCHEMA_VERSION}, got ${ready.schema} ${ready.schemaVersion}`,
            ),
          );
          this.#child?.kill();
          return;
        }
        this.#ready = ready;
        onReady(ready);
        this.#pump();
        return;
      }
      case "fatal":
        onFatal(
          new ServeError(
            String(msg.code),
            String(msg.message),
            typeof msg.language === "string" ? { language: msg.language } : {},
          ),
        );
        return;
      case "partial": {
        const job = this.#inflight;
        if (!job || job.id !== String(msg.id)) {
          this.#opts.onLog?.(`partial for unknown request: ${line.slice(0, 200)}`);
          return;
        }
        try {
          job.onFrame?.(msg as unknown as ServePartial);
        } catch (e) {
          this.#opts.onLog?.(`partial handler failed: ${String(e)}`);
        }
        return;
      }
      case "result":
      case "error": {
        if (typeof msg.id === "string" && this.#cancelIds.delete(msg.id)) {
          // `cancel` answers at once with its state; the target answers separately.
          if (msg.type === "error") this.#opts.onLog?.(`cancel refused: ${String(msg.message)}`);
          return;
        }
        const job = this.#inflight;
        if (msg.type === "error" && msg.id === null && job) {
          // serve discards a line it cannot read (`malformed_json`, `request_too_large`), so the
          // request in flight gets no reply of its own.
          this.#finish(job);
          job.reject(new ServeError(String(msg.code), String(msg.message)));
          return;
        }
        if (!job || job.id !== String(msg.id)) {
          this.#opts.onLog?.(`reply for unknown request: ${line.slice(0, 200)}`);
          return;
        }
        this.#finish(job);
        if (msg.type === "error") job.reject(errorOf(msg));
        else job.resolve(msg as unknown as ServeResult);
        return;
      }
    }
  }

  #finish(job: Job): void {
    clearTimeout(job.timer);
    job.detach?.();
    this.#inflight = undefined;
    this.#pump();
    if (!this.#inflight) {
      for (const w of this.#idleWaiters.splice(0)) w();
    }
  }

  /** Child gone or unusable: fail startup and every request, in flight or queued. */
  #fail(gen: number, err: Error): void {
    if (gen !== this.#gen || this.#exited) return;
    this.#exited = err;
    this.#onStartupFailure(err);
    const jobs = [...(this.#inflight ? [this.#inflight] : []), ...this.#queue, ...this.#background];
    this.#inflight = undefined;
    this.#queue = [];
    this.#background = [];
    for (const j of jobs) {
      clearTimeout(j.timer);
      j.detach?.();
      j.reject(err);
    }
    for (const w of this.#idleWaiters.splice(0)) w();
  }

  #pump(): void {
    const child = this.#child;
    if (!child || this.#exited || !this.#ready || this.#inflight) return;
    const job = this.#queue.shift() ?? this.#background.shift();
    if (!job) return;
    this.#inflight = job;
    const { requestTimeoutMs = 120_000 } = this.#opts;
    const gen = this.#gen;
    job.timer = setTimeout(() => {
      // Serve did not answer in time, not even after a cancel: treat the server as stuck.
      const err = new ServeError("request_timeout", `request ${job.id} timed out`);
      if (this.#inflight === job) {
        this.#inflight = undefined;
        job.reject(err);
      }
      this.#fail(gen, new ServeError("exited", "server killed after a request timed out"));
      child.kill();
    }, requestTimeoutMs);
    child.stdin.write(job.line);
  }

  /** Queue one request. Resolves with the `result` line, rejects with ServeError on `error`. */
  request(
    op: string,
    params: Record<string, unknown> = {},
    opts: RequestOptions = {},
  ): Promise<ServeResult> {
    if (!this.#child) return Promise.reject(new ServeError("not_started", "server not started"));
    if (this.#exited) return Promise.reject(this.#exited);
    // PanGloss refuses an empty op, an empty id and any unknown field as bad_request.
    const unknown = unknownFields(op, params);
    if (unknown) return Promise.reject(new ServeError("bad_request", unknown));
    const { signal } = opts;
    if (signal?.aborted) return Promise.reject(new ServeError("cancelled", "request cancelled"));
    const id = String(this.#nextId++);
    const line = `${JSON.stringify({ id, op, ...params })}\n`;
    // Counted before sending: serve would discard the line and answer with a null id.
    if (Buffer.byteLength(line) - 1 > MAX_REQUEST_LINE_BYTES) {
      return Promise.reject(
        new ServeError(
          "request_too_large",
          `the ${op} request is ${Buffer.byteLength(line) - 1} bytes; serve accepts ${MAX_REQUEST_LINE_BYTES}`,
        ),
      );
    }
    return new Promise<ServeResult>((resolve, reject) => {
      const job: Job = {
        id,
        line,
        resolve,
        reject,
        ...(opts.onFrame ? { onFrame: opts.onFrame } : {}),
      };
      const lane = opts.lane === "background" ? this.#background : this.#queue;
      if (signal) {
        const onAbort = () => this.#abort(job);
        signal.addEventListener("abort", onAbort, { once: true });
        job.detach = () => signal.removeEventListener("abort", onAbort);
      }
      lane.push(job);
      this.#pump();
    });
  }

  /** A queued job is dropped; the one in flight is cancelled in serve, which still answers it (`stopReason: "cancelled"`). */
  #abort(job: Job): void {
    const lane = this.#queue.includes(job) ? this.#queue : this.#background;
    const at = lane.indexOf(job);
    if (at >= 0) {
      lane.splice(at, 1);
      job.detach?.();
      job.reject(new ServeError("cancelled", "request cancelled"));
      return;
    }
    const child = this.#child;
    if (this.#inflight !== job || !child || this.#exited) return;
    const cid = `c${this.#nextCancel++}`;
    this.#cancelIds.add(cid);
    child.stdin.write(`${JSON.stringify({ id: cid, op: "cancel", target: job.id })}\n`);
  }

  /**
   * Drop queued requests, cancel the one in flight and wait up to `disposeGraceMs` for its reply, then
   * shut the server down (killed if it will not answer). Safe to call twice or before `start()`.
   */
  async dispose(): Promise<void> {
    const child = this.#child;
    if (!child || this.#exited) {
      this.#child = undefined;
      return;
    }
    const gone = new Promise<void>((resolve) => child.once("close", () => resolve()));
    const err = new ServeError("disposed", "engine disposed");
    for (const j of [...this.#queue.splice(0), ...this.#background.splice(0)]) j.reject(err);
    const inflight = this.#inflight;
    if (inflight) {
      this.#abort(inflight);
      const { disposeGraceMs = 5000, onLog } = this.#opts;
      let grace: NodeJS.Timeout | undefined;
      const answered = new Promise<boolean>((resolve) => {
        this.#idleWaiters.push(() => resolve(true));
        grace = setTimeout(() => resolve(false), disposeGraceMs);
      });
      const done = await answered;
      clearTimeout(grace);
      if (!done) {
        onLog?.(
          `dispose: request ${inflight.id} did not answer a cancel in ${disposeGraceMs} ms; killing the server`,
        );
        child.kill("SIGKILL");
        await gone;
      }
    }
    if (!this.#exited) {
      child.stdin.write(`${JSON.stringify({ id: "bye", op: "shutdown" })}\n`);
      child.stdin.end();
      // SIGKILL: a serve that ignores SIGTERM must not leave dispose, and a project reload, waiting forever.
      const killer = setTimeout(() => child.kill("SIGKILL"), 2000);
      await gone;
      clearTimeout(killer);
    }
    this.#child = undefined;
  }
}
