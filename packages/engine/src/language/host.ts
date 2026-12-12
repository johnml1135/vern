import { isGuideFile } from "@vern/fwmd";
import type { ResolvedConfig } from "../config/types.ts";
import { fileLanguages } from "./file.ts";
import { type LanguageSources, lookupFolderLanguages } from "./resolve.ts";

/** What a host knows once, for every file: the merged `pangloss.config` and the open project. */
export interface LanguageSettings {
  /** The merged config (#29); absent when none was resolved. */
  config?: Pick<ResolvedConfig, "languages" | "languageMap">;
  /** The project default (L21): the FieldWorks project's default vernacular writing system. */
  projectDefault: string;
  /** The project's default analysis writing system: what unmarked text in a `.fw.md` file is. */
  projectAnalysis?: string;
  /** The project's vernacular writing-system tags (see `LanguageSources.vernacular`). */
  projectVernacular?: readonly string[];
}

/** A file as the host read it; `path` is relative to the workspace, `/` or `\` separated. */
export interface LanguageFile {
  path: string;
  text: string;
}

/** A project's default writing system of a kind: the flagged default, else the first. */
export function projectDefaultLanguage(
  ws: readonly { id: string; kind: string; isDefault?: boolean }[],
  kind: "vern" | "analysis" = "vern",
): string | undefined {
  const of = ws.filter((w) => w.kind === kind);
  return (of.find((w) => w.isDefault) ?? of[0])?.id;
}

/** Every declared source for one file. The only place the sources are assembled; hosts reach it through their `LanguageHost`. */
export function languageSourcesFor(
  settings: LanguageSettings,
  file: LanguageFile,
): LanguageSources {
  // Unmarked text in an fwmd file is analysis (fieldworks-markdown.md): without a front-matter
  // `analysis`, the project's analysis language stands for it.
  const analysis =
    isGuideFile(file.path) && settings.projectAnalysis ? [settings.projectAnalysis] : undefined;
  const file_ = fileLanguages(file.path, file.text) ?? analysis;
  const folder = settings.config
    ? lookupFolderLanguages(settings.config.languageMap, file.path)
    : undefined;
  return {
    ...(file_ ? { file: file_ } : {}),
    ...(folder ? { folder } : {}),
    ...(settings.config?.languages.length ? { config: settings.config.languages } : {}),
    ...(settings.projectVernacular?.length ? { vernacular: settings.projectVernacular } : {}),
    default: settings.projectDefault,
  };
}
