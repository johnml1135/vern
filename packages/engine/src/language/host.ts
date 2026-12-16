import { isFwmdFile } from "@vern/extract";
import type { ResolvedConfig } from "../config/types.ts";
import { fileLanguages } from "./file.ts";
import { type LanguageSources, lookupFolderLanguages } from "./resolve.ts";

/** What a host knows once, for every file: the merged `pangloss.config` and the open project. */
export interface LanguageSettings {
  /** The merged config (#29); absent when none was resolved. */
  config?: Pick<ResolvedConfig, "languages" | "languageMap">;
  /** The project default (L21): the FieldWorks project's default vernacular writing system. */
  projectDefault: string;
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
  const file_ = fileLanguages(file.path, file.text);
  const folder = settings.config
    ? lookupFolderLanguages(settings.config.languageMap, file.path)
    : undefined;
  return {
    ...(file_ ? { file: file_ } : {}),
    ...(folder ? { folder } : {}),
    ...(settings.config?.languages.length ? { config: settings.config.languages } : {}),
    // An fwmd file's unmarked text is in no language; the project default is not guessed for it.
    ...(isFwmdFile(file.path, file.text) ? {} : { default: settings.projectDefault }),
  };
}
