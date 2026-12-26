import { createHash } from "node:crypto";
import { DOCUMENT_STATS_MAX_ID_BYTES, type PanGlossEngine, supportsOp } from "@vern/engine";

/** Conservative payload cap below ServeClient's 1 MiB JSON-line limit so escaping stays within bounds. */
export const DEFAULT_MAX_DOC_STATS_BYTES = 900 * 1024;
/** Matches PanGloss v0.55.0's default `limits.maxDocs` (8) while also adapting downward to server-reported limits. */
export const DEFAULT_MAX_OPEN_DOC_STATS = 8;

const SHA_HEX_LEN = 64;

/** Truncates `s` on Unicode code-point boundaries so its UTF-8 byte length is at most `maxBytes`. */
function truncateUtf8(s: string, maxBytes: number): string {
  let bytes = 0;
  let end = 0;
  for (const ch of s) {
    const size = Buffer.byteLength(ch, "utf8");
    if (bytes + size > maxBytes) break;
    bytes += size;
    end += ch.length;
  }
  return s.slice(0, end);
}

/**
 * Deterministic `documentId` within PanGloss's 256-byte UTF-8 limit.
 * URIs already within 256 bytes are used verbatim; longer URIs keep a readable prefix plus a SHA-256 hex digest.
 */
export function documentIdForUri(uri: string): string {
  if (Buffer.byteLength(uri, "utf8") <= DOCUMENT_STATS_MAX_ID_BYTES) return uri;
  const hash = createHash("sha256").update(uri, "utf8").digest("hex");
  const prefixBudget = DOCUMENT_STATS_MAX_ID_BYTES - SHA_HEX_LEN - 1;
  return `${truncateUtf8(uri, prefixBudget)}:${hash}`;
}

interface SyncedDoc {
  version: number;
  documentId: string;
}

interface EngineSyncState {
  /** Insertion order is LRU order (oldest first, most recently used last). */
  docs: Map<string, SyncedDoc>;
  /** Strict FIFO promise chain per `docKey`, keeping replace/close/evict in exact dispatch order. */
  queues: Map<string, Promise<unknown>>;
  /** Bumped on `closeDocument`/`closeAll` so an in-flight `ensureSynced` returns `undefined` instead of a closing id. */
  closeGens: Map<string, number>;
  /** Stable WeakRef reused across `closeAll()` cycles so re-syncing on the same pooled handle re-registers cleanly. */
  readonly ref: WeakRef<PanGlossEngine>;
  /** Server-reported session limits from the latest `documentStats` reply. */
  limits?: { maxBytes: number; maxDocs: number };
}

export interface DocumentStatsSyncOptions {
  /** Maximum UTF-8 bytes sent in `replace`; defaults to 900 KiB. */
  maxBytes?: number;
  /** Maximum open documents retained per engine; defaults to 8. */
  maxOpenDocs?: number;
}

/**
 * Lazy per-`(engine, docKey)` open-document sync for PanGloss v0.55.0 `documentStats` (`maxChecks: 0`).
 *
 * Syncs only when suggestions are requested (zero IPC on keystrokes), serializes operations per
 * `(engine, docKey)`, dedupes by document version, bounds open docs via LRU eviction with `close: true`,
 * and degrades quietly to `undefined` on any failure or unsupported engine so `suggest` is never blocked.
 */
export class DocumentStatsSync {
  readonly #maxBytes: number;
  readonly #maxOpenDocs: number;
  readonly #byEngine = new WeakMap<PanGlossEngine, EngineSyncState>();
  readonly #engines = new Set<WeakRef<PanGlossEngine>>();

  constructor(opts: DocumentStatsSyncOptions = {}) {
    this.#maxBytes = opts.maxBytes ?? DEFAULT_MAX_DOC_STATS_BYTES;
    this.#maxOpenDocs = Math.max(1, opts.maxOpenDocs ?? DEFAULT_MAX_OPEN_DOC_STATS);
  }

  #stateOf(engine: PanGlossEngine): EngineSyncState {
    let state = this.#byEngine.get(engine);
    if (!state) {
      state = {
        docs: new Map(),
        queues: new Map(),
        closeGens: new Map(),
        ref: new WeakRef(engine),
      };
      this.#byEngine.set(engine, state);
    }
    if (!this.#engines.has(state.ref)) this.#engines.add(state.ref);
    return state;
  }

  /** Serializes `fn` behind any in-flight operation for `(engine, docKey)`. */
  #enqueue<T>(state: EngineSyncState, docKey: string, fn: () => Promise<T>): Promise<T> {
    const prev = state.queues.get(docKey);
    const run = prev ? prev.then(fn, fn) : fn();
    const tail = run
      .then(
        () => undefined,
        () => undefined,
      )
      .finally(() => {
        if (state.queues.get(docKey) === tail) state.queues.delete(docKey);
      });
    state.queues.set(docKey, tail);
    return run;
  }

  /** Calls `documentStats({ close: true })` synchronously (no extra microtask deferral) and swallows errors. */
  #sendClose(engine: PanGlossEngine, documentId: string): Promise<void> {
    const fn = engine.documentStats;
    if (typeof fn !== "function") return Promise.resolve();
    try {
      return Promise.resolve(fn.call(engine, { documentId, close: true })).then(
        () => undefined,
        () => undefined,
      );
    } catch {
      return Promise.resolve();
    }
  }

  /** Evicts least-recently-used entries down to `limit`, awaiting queued closes only when any were evicted. */
  #evictTo(
    engine: PanGlossEngine,
    state: EngineSyncState,
    limit: number,
    keepKey?: string,
  ): Promise<void> | undefined {
    const pending: Promise<void>[] = [];
    while (state.docs.size > limit) {
      let victimKey: string | undefined;
      for (const k of state.docs.keys()) {
        if (k !== keepKey) {
          victimKey = k;
          break;
        }
      }
      if (victimKey === undefined) break;
      const victim = state.docs.get(victimKey);
      state.docs.delete(victimKey);
      if (victim) {
        state.closeGens.set(victimKey, (state.closeGens.get(victimKey) ?? 0) + 1);
        pending.push(
          this.#enqueue(state, victimKey, () => this.#sendClose(engine, victim.documentId)),
        );
      }
    }
    return pending.length > 0 ? Promise.all(pending).then(() => undefined) : undefined;
  }

  /**
   * Ensures `docKey` at `version` is open and current on `engine` using `documentStats { replace, maxChecks: 0 }`.
   * Returns the bounded `documentId` to pass to `suggest`, or `undefined` to omit `documentId`.
   * Returning `undefined` from `getText` skips syncing cleanly (for example, if the document closed while queued).
   */
  async ensureSynced(
    engine: PanGlossEngine,
    docKey: string,
    version: number,
    getText: () => string | undefined,
    signal?: AbortSignal,
  ): Promise<string | undefined> {
    if (signal?.aborted) return undefined;
    if (!supportsOp(engine, "documentStats") || typeof engine.documentStats !== "function") {
      return undefined;
    }

    const state = this.#stateOf(engine);
    return this.#enqueue(state, docKey, async () => {
      const closeGen = state.closeGens.get(docKey) ?? 0;
      if (signal?.aborted) return undefined;
      if (!supportsOp(engine, "documentStats") || typeof engine.documentStats !== "function") {
        return undefined;
      }

      const existing = state.docs.get(docKey);
      if (existing && existing.version === version) {
        state.docs.delete(docKey);
        state.docs.set(docKey, existing);
        return existing.documentId;
      }

      if (state.limits && (state.limits.maxBytes === 0 || state.limits.maxDocs === 0)) {
        return undefined;
      }

      const text = getText();
      if (text === undefined || signal?.aborted) return undefined;

      const maxBytes = state.limits
        ? Math.min(this.#maxBytes, state.limits.maxBytes)
        : this.#maxBytes;
      if (Buffer.byteLength(text, "utf8") > maxBytes) {
        if (existing) {
          state.docs.delete(docKey);
          await this.#sendClose(engine, existing.documentId);
        }
        return undefined;
      }

      const documentId = existing?.documentId ?? documentIdForUri(docKey);
      const maxOpenDocs = state.limits
        ? Math.min(this.#maxOpenDocs, state.limits.maxDocs)
        : this.#maxOpenDocs;
      if (!existing) {
        const evicting = this.#evictTo(engine, state, Math.max(0, maxOpenDocs - 1), docKey);
        if (evicting) await evicting;
        if (signal?.aborted || (state.closeGens.get(docKey) ?? 0) !== closeGen) return undefined;
      }

      let r: Awaited<ReturnType<NonNullable<PanGlossEngine["documentStats"]>>>;
      try {
        r = await engine.documentStats({
          documentId,
          replace: text,
          maxChecks: 0,
          ...(signal ? { signal } : {}),
        });
      } catch {
        // A failed/aborted resync must close any previously open entry so PanGloss does not leak a slot.
        if (existing) {
          state.docs.delete(docKey);
          await this.#sendClose(engine, existing.documentId);
        }
        return undefined;
      }

      if (!r.ok) {
        if (existing) {
          state.docs.delete(docKey);
          await this.#sendClose(engine, existing.documentId);
        }
        return undefined;
      }

      state.limits = r.value.limits;
      if ((state.closeGens.get(docKey) ?? 0) !== closeGen) {
        // Closed while replace was in flight; the queued close right behind this task frees it on PanGloss.
        return undefined;
      }
      state.docs.delete(docKey);
      state.docs.set(docKey, { version, documentId });
      const nextMaxDocs = Math.min(this.#maxOpenDocs, r.value.limits.maxDocs);
      const evicting = this.#evictTo(engine, state, nextMaxDocs, docKey);
      if (evicting) await evicting;
      return (state.closeGens.get(docKey) ?? 0) === closeGen ? documentId : undefined;
    });
  }

  /**
   * Drops a document from local tracking when PanGloss reports `document_unknown`, without sending `close: true`
   * (PanGloss already does not hold it).
   */
  forgetDocumentId(engine: PanGlossEngine, documentId: string): void {
    const state = this.#byEngine.get(engine);
    if (!state) return;
    for (const [docKey, entry] of state.docs) {
      if (entry.documentId === documentId) {
        state.docs.delete(docKey);
      }
    }
  }

  /** Closes `docKey` on every live engine that synced it, queued strictly behind/ahead of `ensureSynced`. */
  closeDocument(docKey: string): void {
    for (const ref of this.#engines) {
      const engine = ref.deref();
      if (!engine) {
        this.#engines.delete(ref);
        continue;
      }
      const state = this.#byEngine.get(engine);
      if (!state) continue;
      const entry = state.docs.get(docKey);
      const hasQueue = state.queues.has(docKey);
      if (!entry && !hasQueue) continue;
      const documentId = entry?.documentId ?? documentIdForUri(docKey);
      state.closeGens.set(docKey, (state.closeGens.get(docKey) ?? 0) + 1);
      state.docs.delete(docKey);
      void this.#enqueue(state, docKey, async () => {
        state.docs.delete(docKey);
        await this.#sendClose(engine, documentId);
      });
    }
  }

  /**
   * Closes all tracked documents on every live engine and clears local tracking state.
   * Keeps per-engine queues in `#byEngine` so an immediate `ensureSynced` after `closeAll()` still waits for
   * pending closes and re-registers the engine handle cleanly.
   */
  closeAll(): void {
    for (const ref of this.#engines) {
      const engine = ref.deref();
      if (!engine) continue;
      const state = this.#byEngine.get(engine);
      if (!state) continue;
      const keys = new Set([...state.docs.keys(), ...state.queues.keys()]);
      for (const docKey of keys) {
        const entry = state.docs.get(docKey);
        const documentId = entry?.documentId ?? documentIdForUri(docKey);
        state.closeGens.set(docKey, (state.closeGens.get(docKey) ?? 0) + 1);
        void this.#enqueue(state, docKey, async () => {
          state.docs.delete(docKey);
          await this.#sendClose(engine, documentId);
        });
      }
      state.docs.clear();
      delete state.limits;
    }
    this.#engines.clear();
  }

  dispose(): void {
    this.closeAll();
  }
}
