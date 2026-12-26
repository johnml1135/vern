export { CachingEngine, DEFAULT_CACHE_LIMIT } from "./caching-engine.ts";
export * from "./config/index.ts";
export {
  DOCUMENT_STATS_MAX_ID_BYTES,
  mapDocumentStats,
} from "./document-stats.ts";
export {
  type BackgroundOps,
  inBackground,
  type PanGlossEngine,
  type SentLexicon,
  supportsOp,
} from "./engine.ts";
export { FakeEngine, type FakeEngineData, type FakeKeyboard } from "./fake-engine.ts";
export { formulaSafe, yieldToLoop } from "./internal/util.ts";
export { describeHasStemClasses } from "./inventory.ts";
export * from "./keyboard/index.ts";
export * from "./language/index.ts";
export {
  canLexiconEntry,
  entryFromEngine,
  entryFromLexiconItem,
  type LexiconEntryCapable,
} from "./lexicon-entry.ts";
export { mapLexiconSuppliedRoots } from "./lexicon-supplied-roots.ts";
export {
  createRouter,
  DEFAULT_IDLE_MS,
  DEFAULT_MAX_LOADED,
  EnginePool,
  type EnginePoolOptions,
  type EngineRouter,
  type LoadedGrammar,
  type PoolClock,
  type RouteRequest,
  type RouterOptions,
  systemClock,
} from "./pool.ts";
export * from "./roots/index.ts";
export * from "./search/index.ts";
export {
  readyInfo,
  SERVE_SCHEMA,
  SERVE_SCHEMA_VERSION,
  ServeClient,
  type ServeClientOptions,
  ServeError,
  type ServePartial,
  type ServeReady,
  type ServeResult,
} from "./serve-client.ts";
export {
  ServeEngine,
  type ServeEngineOptions,
  versionNumbers,
  versionRefusal,
} from "./serve-engine.ts";
export * from "./spell/index.ts";
export { describeHasStemsBatch, displayMorpheme, formatStemParse } from "./stems.ts";
export { mapFull, mapLight, mapReadings } from "./trace-details.ts";
export * from "./types.ts";
export { utf8ByteLength, utf8OffsetsToUtf16, utf8SpansToUtf16 } from "./utf8-spans.ts";
export * from "./words/index.ts";
export { wsInfoFromReady } from "./writing-systems.ts";
export {
  KEYBOARD_ZIP_LIMITS,
  KeyboardImportError,
  openZip,
  openZipFile,
  type StreamingZip,
  type StreamingZipEntry,
  type ZipEntry,
  type ZipLimits,
} from "./zip.ts";
