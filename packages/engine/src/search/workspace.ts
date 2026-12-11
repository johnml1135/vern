import type { PanGlossEngine } from "../engine.ts";
import type { CatalogProject, LanguageSources } from "../language/index.ts";
import type { Result, SearchHit } from "../types.ts";
import type { ReadError, SourceFile } from "../words/index.ts";
import type { FileOmissions } from "./files.ts";
import type { Occurrence } from "./occurrences.ts";
import type { Lexicon, ResolvedToken } from "./resolve.ts";
import type { SearchCounts, SearchDeps } from "./search.ts";

export interface WorkspaceDeps extends SearchDeps {
  lexicon: Lexicon;
  /** Also finds the words of the files (`segment`), with the grammar's own writing systems. */
  engine: Pick<PanGlossEngine, "analyze" | "screen" | "state" | "segment">;
}

export interface WorkspaceHit extends SearchHit {
  /** Set by `searchWorkspaceRouted`: the project whose grammar answered. */
  project?: string;
  occurrences: Occurrence[];
  /** Occurrences in all, of which `occurrences` keeps the first few. */
  occurrenceCount: number;
  /** `lowercase`: the word as written got `no`, and its lowercase form's answer stands for it. */
  via?: "lowercase";
}

export interface WorkspaceOutcome {
  /** Confirmed first, then maybe, then undecided; input order within each. */
  hits: WorkspaceHit[];
  counts: SearchCounts;
  /** Words left `undecided` (reason `deadline`) because even a one-word screen hit the serve deadline. */
  deadlineSettled: number;
  /** Files searched, files with no extractor, distinct wordforms found, and wordforms not searched. */
  files: number;
  skipped: string[];
  /** Files with a reader that failed (grammar load, extractor throw); never silent. */
  readErrors: ReadError[];
  /** Files whose extractor reported problems; the host narrows this to those it did not show itself. */
  problemFiles: string[];
  wordforms: number;
  truncated: number;
  /** Files the limits left out; zero everywhere when none were. */
  omitted: FileOmissions;
  /** What a gloss or category in the query resolved to. */
  resolved: ResolvedToken[];
  /** Streaming search only: word tokens the script prescreen dropped (no letter in the project's scripts). */
  prescreened?: number;
  /** Streaming search only: the limits in force, so a message can name the setting and its value. */
  limits?: SearchLimits;
}

/** The limits of a streaming search; each is a `vern.search.*` setting in the extension. */
export interface SearchLimits {
  maxFiles: number;
  maxFileBytes: number;
  maxWordforms: number;
  maxConfirm: number;
}

/** Lowercase by the vernacular's own casing rules (Turkish İ and I), composed to NFC; a tag the runtime rejects means no locale. */
export function lowerCase(w: string, tag: string | undefined): string {
  let l: string;
  try {
    l = tag ? w.toLocaleLowerCase(tag) : w.toLowerCase();
  } catch {
    l = w.toLowerCase();
  }
  return l.normalize("NFC");
}

export const DEFAULT_MAX_WORDFORMS = 20_000;

export const ORDER = { confirmed: 0, maybe: 1, undecided: 2, no: 3 } as const;

export interface RoutedSearchDeps {
  /** The projects a span may go to, with their vernacular writing systems. */
  catalog: readonly CatalogProject[];
  defaultProject?: string;
  /** The declared language sources of a file (the host's `LanguageHost`). */
  sources(file: SourceFile): LanguageSources;
  /** Engine, screen and lexicon for one project; loads it on first use, so only projects with spans are asked. */
  depsFor(project: string): Promise<Result<WorkspaceDeps>>;
}
