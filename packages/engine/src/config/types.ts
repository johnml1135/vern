// The resolved `pangloss.config` document (O14). Hosts discover and merge; the engine receives only
// this document and discovers nothing. PanGloss echoes `configHash`; the host never hashes (O14, O10).

import type { WsId } from "../types.ts";
import type { VernacularAppearance } from "./vernacular.ts";

export const CONFIG_VERSION = 1;

/**
 * Scopes, lowest precedence first (lead decision on O14/O17). Project is read-only (O14): it has
 * no config file and contributes only values derived from the FieldWorks project through a
 * provider. The other three each read `.pangloss/pangloss.config.json` (O17); the workspace file
 * is the one vern writes. Multi-root workspaces: one resolved config per workspace folder.
 */
export const SCOPES = ["project", "machine", "user", "workspace"] as const;
export type ConfigScope = (typeof SCOPES)[number];
/** Scopes that read a file; project does not. */
export type FileScope = Exclude<ConfigScope, "project">;

/** Case policy of a language (O28, L7). */
export type CasePolicy = "exact" | "written-then-lower";

/** Per-language overrides that follow the span's language (O28). */
export interface WritingSystemOverride {
  /** Segmentation profile id; PanGloss owns segmentation. */
  segmentation?: string;
  casePolicy?: CasePolicy;
  /** Packs active for this language, in priority order. Replaces the global list for the language. */
  packs?: string[];
  /** Font and direction apply in vern webviews only (O28). */
  font?: string;
  direction?: "ltr" | "rtl";
}

/**
 * Bounds (O35). Names are PanGloss's `limits` request fields (design-909-dispatcher.md,
 * serve-protocol.md). PROVISIONAL: every other field name in this file (languages, writingSystems,
 * packs, casePolicy, segmentation) is ours until PanGloss publishes the `pangloss.config` schema.
 */
export interface ConfigLimits {
  workSteps?: number;
  timeMs?: number;
  memMib?: number;
}

/** A single scope's file after validation: every field optional. */
export interface PartialConfig {
  languages?: WsId[];
  /**
   * The language map (L21, O18, spellcheck-multilingual D2): workspace-relative folder prefix to
   * its ordered languages. Prefixes now, globs later. Not the packs map of the architecture
   * doc ("language map (glob or WS id to packs)"), which is a different thing.
   */
  languageMap?: Record<string, WsId[]>;
  writingSystems?: Record<WsId, WritingSystemOverride>;
  packs?: string[];
  limits?: ConfigLimits;
  /** How vernacular text is marked in the editor; host-only, never sent to PanGloss. */
  vernacular?: VernacularAppearance;
}

/** The merged document handed to PanGloss. */
export interface ResolvedConfig {
  version: typeof CONFIG_VERSION;
  /** Priority order (O24): first language wins when several accept a word. */
  languages: WsId[];
  /** Language map, see `lookupFolderLanguages` (longest folder prefix wins). */
  languageMap: Record<string, WsId[]>;
  writingSystems: Record<WsId, WritingSystemOverride>;
  packs: string[];
  limits: ConfigLimits;
  /** Host-only, see `PartialConfig.vernacular`; a later layer's field overrides an earlier one's. */
  vernacular: VernacularAppearance;
}

export interface ConfigDiagnostic {
  severity: "error" | "warning";
  scope: ConfigScope;
  /** File path when the diagnostic concerns a file. */
  path: string;
  message: string;
}

/** The only file-system access discovery gets; inject a fake in tests. */
export interface ConfigFileSystem {
  /** File text, or `undefined` when the file does not exist. Other failures throw. */
  readFile(path: string): Promise<string | undefined>;
}

/** Directory per file scope that holds `.pangloss/`; a missing scope is skipped. */
export type ScopeRoots = Partial<Record<FileScope, string>>;

/**
 * Project scope (O14): values derived from the read-only FieldWorks project, such as writing-system
 * definitions and the vernacular and analysis languages. May throw; resolveConfig reports it.
 */
export interface ProjectConfigProvider {
  derive(): Promise<PartialConfig | undefined>;
}

export interface ResolveResult {
  config: ResolvedConfig;
  /** Files that were read and accepted, lowest precedence first. */
  used: { scope: ConfigScope; path: string }[];
  diagnostics: ConfigDiagnostic[];
}
