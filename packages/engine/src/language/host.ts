import type { Span } from "@vern/extract";
import type { ResolvedConfig } from "../config/types.ts";
import { fileLanguages } from "./file.ts";
import {
  type LanguageSources,
  lookupFolderLanguages,
  type ResolvedLanguages,
  resolveSpanLanguages,
} from "./resolve.ts";

/** What a host knows once, for every file: the merged `pangloss.config` and the open project. */
export interface LanguageSettings {
  /** The merged config (#29); absent when none was resolved. */
  config?: Pick<ResolvedConfig, "languages" | "folderLanguages">;
  /** The project default (L21): the FieldWorks project's default vernacular writing system. */
  projectDefault: string;
}

/** A file as the host read it; `path` is relative to the workspace, `/` or `\` separated. */
export interface LanguageFile {
  path: string;
  text: string;
}

/** The project default: its default vernacular writing system, else the first vernacular one. */
export function projectDefaultLanguage(
  ws: readonly { id: string; kind: string; isDefault?: boolean }[],
): string | undefined {
  const vern = ws.filter((w) => w.kind === "vern");
  return (vern.find((w) => w.isDefault) ?? vern[0])?.id;
}

/** Every declared source for one file. The only place the sources are assembled. */
export function languageSourcesFor(
  settings: LanguageSettings,
  file: LanguageFile,
): LanguageSources {
  const file_ = fileLanguages(file.path, file.text);
  const folder = settings.config
    ? lookupFolderLanguages(settings.config.folderLanguages, file.path)
    : undefined;
  return {
    ...(file_ ? { file: file_ } : {}),
    ...(folder ? { folder } : {}),
    ...(settings.config?.languages.length ? { config: settings.config.languages } : {}),
    default: settings.projectDefault,
  };
}

/** The one resolution path for a span: search's vernacular filter, spell checking and the word report all call this. */
export function resolveFileSpanLanguages(
  settings: LanguageSettings,
  file: LanguageFile,
  span: Pick<Span, "languages">,
): ResolvedLanguages {
  return resolveSpanLanguages(span, languageSourcesFor(settings, file));
}
