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
  /** Monotonic per-doc token to discard or clean up stale in-flight `replace` calls after close/eviction. */
  gens: Map<string, number>;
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
 * Syncs only when suggestions are requested (zero IPC on keystrokes), dedupes by document version,
 * bounds open docs via LRU eviction with `close: true`, and degrades quietly to `undefined` on any failure
 * or unsupported engine so `suggest` is never blocked or broken.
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
      state = { docs: new Map(), gens: new Map() };
      this.#byEngine.set(engine, state);
      this.#engines.add(new WeakRef(engine));
    }
    return state;
  }

  #fireClose(engine: PanGlossEngine, documentId: string): void {
    const fn = engine.documentStats;
    if (typeof fn !== "function") return;
    void Promise.resolve()
      .then(() => fn.call(engine, { documentId, close: true }))
      .catch(() => {});
  }

  #bumpGen(state: EngineSyncState, docKey: string): number {
    const next = (state.gens.get(docKey) ?? 0) + 1;
    state.gens.set(docKey, next);
    return next;
  }

  #evictTo(engine: PanGlossEngine, state: EngineSyncState, limit: number, keepKey?: string): void {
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
      this.#bumpGen(state, victimKey);
      if (victim) this.#fireClose(engine, victim.documentId);
    }
  }

  /**
   * Ensures `docKey` at `version` is open and current on `engine` using `documentStats { replace, maxChecks: 0 }`.
   * Returns the bounded `documentId` to pass to `suggest`, or `undefined` to omit `documentId`.
   */
  async ensureSynced(
    engine: PanGlossEngine,
    docKey: string,
    version: number,
    getText: () => string,
    signal?: AbortSignal,
  ): Promise<string | undefined> {
    if (signal?.aborted) return undefined;
    if (!supportsOp(engine, "documentStats") || typeof engine.documentStats !== "function") {
      return undefined;
    }

    const state = this.#stateOf(engine);
    const existing = state.docs.get(docKey);
    if (existing && existing.version === version) {
      // Touch LRU position.
      state.docs.delete(docKey);
      state.docs.set(docKey, existing);
      return existing.documentId;
    }

    if (state.limits && (state.limits.maxBytes === 0 || state.limits.maxDocs === 0)) {
      return undefined;
    }

    const text = getText();
    const maxBytes = state.limits
      ? Math.min(this.#maxBytes, state.limits.maxBytes)
      : this.#maxBytes;
    if (Buffer.byteLength(text, "utf8") > maxBytes) {
      if (existing) {
        state.docs.delete(docKey);
        this.#bumpGen(state, docKey);
        this.#fireClose(engine, existing.documentId);
      }
      return undefined;
    }

    const documentId = existing?.documentId ?? documentIdForUri(docKey);
    const maxOpenDocs = state.limits
      ? Math.min(this.#maxOpenDocs, state.limits.maxDocs)
      : this.#maxOpenDocs;
    if (!existing) {
      // Make room before opening a new document so we stay under PanGloss's maxDocs cap.
      this.#evictTo(engine, state, Math.max(0, maxOpenDocs - 1));
    }

    const gen = this.#bumpGen(state, docKey);
    let r: Awaited<ReturnType<NonNullable<PanGlossEngine["documentStats"]>>>;
    try {
      r = await engine.documentStats({
        documentId,
        replace: text,
        maxChecks: 0,
        ...(signal ? { signal } : {}),
      });
    } catch {
      if (state.gens.get(docKey) === gen) state.docs.delete(docKey);
      return undefined;
    }

    if (!r.ok) {
      if (state.gens.get(docKey) === gen) state.docs.delete(docKey);
      return undefined;
    }

    state.limits = r.value.limits;
    if (state.gens.get(docKey) !== gen) {
      // Closed, evicted, or superseded while the replace IPC was in flight; do not leak an open doc.
      if (!state.docs.has(docKey)) this.#fireClose(engine, documentId);
      return undefined;
    }

    state.docs.delete(docKey);
    state.docs.set(docKey, { version, documentId });
    const nextMaxDocs = Math.min(this.#maxOpenDocs, r.value.limits.maxDocs);
    this.#evictTo(engine, state, nextMaxDocs, docKey);
    return documentId;
  }

  /** Closes `docKey` on every live engine that synced it (fire-and-forget). */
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
      const hadGen = state.gens.has(docKey);
      if (!entry && !hadGen) continue;
      state.docs.delete(docKey);
      if (entry) {
        this.#bumpGen(state, docKey);
        this.#fireClose(engine, entry.documentId);
      } else {
        this.#bumpGen(state, docKey);
      }
    }
  }

  /** Closes all tracked documents on every live engine and clears local tracking state. */
  closeAll(): void {
    for (const ref of this.#engines) {
      const engine = ref.deref();
      if (!engine) continue;
      const state = this.#byEngine.get(engine);
      if (!state) continue;
      for (const [docKey, entry] of state.docs) {
        this.#bumpGen(state, docKey);
        this.#fireClose(engine, entry.documentId);
      }
      for (const docKey of state.gens.keys()) {
        this.#bumpGen(state, docKey);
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
