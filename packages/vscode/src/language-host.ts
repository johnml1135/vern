import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import type { LanguageSources } from "@vern/engine";
import {
  type ConfigFileSystem,
  type LanguageFile,
  type LanguageSettings,
  languageSourcesFor,
  projectDefaultLanguage,
  type ResolvedLanguages,
  resolveConfig,
  resolveFileSpanLanguages,
} from "@vern/engine";
import type { Span } from "@vern/extract";
import type { ProjectIndex } from "@vern/fieldworks";
import * as vscode from "vscode";

const nodeFs: ConfigFileSystem = {
  async readFile(path) {
    try {
      return await readFile(path, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw e;
    }
  },
};

/**
 * The host's one answer to "what language is this span?" (#20, L21). Every feature that needs a
 * span's language (search, later spell checking and the word report) calls `resolve` or
 * `sourcesFor`; none assembles sources itself.
 */
export interface LanguageHost {
  /** The merged config and project default, read fresh; undefined when no project is open. */
  settings(): Promise<LanguageSettings | undefined>;
  /** `path` is relative to the workspace folder. */
  sourcesFor(file: LanguageFile): Promise<LanguageSources | undefined>;
  resolve(
    file: LanguageFile,
    span: Pick<Span, "languages">,
  ): Promise<ResolvedLanguages | undefined>;
}

export function createLanguageHost(deps: { index(): ProjectIndex | undefined }): LanguageHost {
  async function settings(): Promise<LanguageSettings | undefined> {
    const projectDefault = projectDefaultLanguage(deps.index()?.ws() ?? []);
    if (!projectDefault) return undefined;
    // Merged `.pangloss/pangloss.config.json` of the user and the first workspace folder (the
    // machine scope has no location yet); problems in a file come back as diagnostics and the
    // remaining scopes still apply. Read per call: the files are tiny and may change at any time.
    const workspace = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    const { config } = await resolveConfig(nodeFs, {
      user: homedir(),
      ...(workspace ? { workspace } : {}),
    });
    return { config, projectDefault };
  }
  return {
    settings,
    async sourcesFor(file) {
      const s = await settings();
      return s && languageSourcesFor(s, file);
    },
    async resolve(file, span) {
      const s = await settings();
      return s && resolveFileSpanLanguages(s, file, span);
    },
  };
}
