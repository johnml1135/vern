import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { relative, resolve, sep } from "node:path";
import {
  type ConfigFileSystem,
  type LanguageSettings,
  type LanguageSources,
  languageSourcesFor,
  projectDefaultLanguage,
  type ResolvedLanguages,
  resolveConfig,
  resolveSpanLanguages,
} from "@vern/engine";
import type { Span } from "@vern/extract";
import type { ProjectIndex } from "@vern/fieldworks";

export const nodeFs: ConfigFileSystem = {
  async readFile(path) {
    try {
      return await readFile(path, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw e; // resolveConfig reports it as a diagnostic and keeps the other scopes
    }
  },
};

/** A file by its absolute path. */
export interface HostFile {
  path: string;
  text: string;
}

/**
 * The host's one answer to "what language is this span?" (#20, L21). Every feature that needs a
 * span's language (search, later spell checking and the word report) calls this; none assembles
 * sources itself. Config is resolved per owning workspace folder, and the language map is looked up
 * by the path inside that folder.
 */
export interface LanguageHost {
  /**
   * Reads every folder's merged config once and keeps the answer until `invalidate()`; the returned
   * function is synchronous. Undefined when no project is open. A failed read is not kept.
   */
  sourcesResolver(): Promise<((file: HostFile) => LanguageSources) | undefined>;
  /** Forgets the resolver: a config file, a workspace folder or the project changed, so the next call reads them again. */
  invalidate(): void;
  resolve(file: HostFile, span: Pick<Span, "languages">): Promise<ResolvedLanguages | undefined>;
}

export interface LanguageHostDeps {
  index(): ProjectIndex | undefined;
  /** Absolute paths of the workspace folders. */
  folders(): readonly string[];
  /** Where the user-scope `.pangloss/` is; default the home directory. */
  userRoot?: string;
}

const norm = (p: string) => (process.platform === "win32" ? p.toLowerCase() : p);

export function createLanguageHost(deps: LanguageHostDeps): LanguageHost {
  const userRoot = deps.userRoot ?? homedir();

  let cached: ReturnType<typeof readSources> | undefined;
  function sourcesResolver() {
    const mine = cached ?? readSources();
    cached = mine;
    // A rejection is not kept: the next call reads again (unless invalidate() already replaced it).
    mine.catch(() => {
      if (cached === mine) cached = undefined;
    });
    return mine;
  }

  async function readSources() {
    const ws = deps.index()?.ws() ?? [];
    const projectDefault = projectDefaultLanguage(ws);
    if (!projectDefault) return undefined;
    const projectAnalysis = projectDefaultLanguage(ws, "analysis");
    const base = { projectDefault, ...(projectAnalysis ? { projectAnalysis } : {}) };
    const folders = deps.folders().map((f) => resolve(f));
    const settings = new Map<string, LanguageSettings>();
    for (const f of folders) {
      const { config } = await resolveConfig(nodeFs, { user: userRoot, workspace: f });
      settings.set(f, { ...base, config });
    }
    // A file outside every folder gets the user scope only.
    const { config: outside } = await resolveConfig(nodeFs, { user: userRoot });
    const none: LanguageSettings = { ...base, config: outside };
    return (file: HostFile): LanguageSources => {
      const abs = resolve(file.path);
      let owner: string | undefined;
      for (const f of folders) {
        if (
          (norm(abs) === norm(f) || norm(abs).startsWith(norm(f) + sep)) &&
          (!owner || f.length > owner.length)
        )
          owner = f;
      }
      if (!owner) return languageSourcesFor(none, { path: abs, text: file.text });
      const s = settings.get(owner) as LanguageSettings;
      return languageSourcesFor(s, { path: relative(owner, abs), text: file.text });
    };
  }
  return {
    sourcesResolver,
    invalidate: () => {
      cached = undefined;
    },
    async resolve(file, span) {
      const sources = (await sourcesResolver())?.(file);
      return sources && resolveSpanLanguages(span, sources);
    },
  };
}
