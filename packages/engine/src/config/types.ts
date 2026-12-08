// The resolved `pangloss.config` document (O14). Hosts discover and merge; the engine receives only
// this document and discovers nothing. PanGloss echoes `configHash`; the host never hashes (O14, O10).

import type { WsId } from "../types.ts";

export const CONFIG_VERSION = 1;

/** Scopes, lowest precedence first. Project is read-only data that travels with the FieldWorks project (O14). */
export const SCOPES = ["machine", "user", "workspace", "project"] as const;
export type ConfigScope = (typeof SCOPES)[number];

/** Case policy of a language (O28, L7). */
export type CasePolicy = "exact" | "lower-on-reject";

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

/** Bounds from O35 (candidate count and time per word). */
export interface ConfigLimits {
  maxCandidates?: number;
  timeoutMs?: number;
}

/** A single scope's file after validation: every field optional. */
export interface PartialConfig {
  languages?: WsId[];
  writingSystems?: Record<WsId, WritingSystemOverride>;
  packs?: string[];
  limits?: ConfigLimits;
}

/** The merged document handed to PanGloss. */
export interface ResolvedConfig {
  version: typeof CONFIG_VERSION;
  /** Priority order (O24): first language wins when several accept a word. */
  languages: WsId[];
  writingSystems: Record<WsId, WritingSystemOverride>;
  packs: string[];
  limits: ConfigLimits;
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

/** Directory per scope that holds `.pangloss/`; a missing scope is skipped. */
export type ScopeRoots = Partial<Record<ConfigScope, string>>;

export interface ResolveResult {
  config: ResolvedConfig;
  /** Files that were read and accepted, lowest precedence first. */
  used: { scope: ConfigScope; path: string }[];
  diagnostics: ConfigDiagnostic[];
}
