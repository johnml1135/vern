export { mapClassify } from "./classify-map.ts";
export * from "./dictionaries.ts";
export { mapCheck, mapCheckReply, mapSuggest } from "./map.ts";
export { utf16Range } from "./positions.ts";
export {
  BACKGROUND_BATCH,
  DEFAULT_BATCH,
  SpellEngine,
  type SpellEngineOptions,
  STEM_CHOICES,
  type StampedClassification,
  type StampedVerdicts,
  type StemClassLookup,
  type StemLookup,
  type SuggestLookup,
} from "./spell-engine.ts";
export * from "./text-policy.ts";
export * from "./text-policy-lists.ts";
export { mapTextPolicy } from "./text-policy-map.ts";
export { mapWordLists } from "./word-lists-map.ts";
export * from "./wordlists.ts";
