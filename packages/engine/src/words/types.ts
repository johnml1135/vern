import type { LanguageSources } from "../language/index.ts";
import { vernacularMatcher } from "../language/index.ts";

/** A file the host read: `path` is the host's name for it, kept in every occurrence. */
export interface SourceFile {
  path: string;
  text: string;
  /** The editor's language id for an open buffer; used when the path's extension names no format. */
  languageId?: string;
}

/** A word of a file: its text as decoded, and its raw range (UTF-16 offsets into the file). */
export interface RawWord {
  text: string;
  start: number;
  end: number;
  /** Set when a window cut the word's piece at this edge, so the word may be longer than it looks. */
  cutAtStart?: true;
  cutAtEnd?: true;
  /**
   * Set when the file's text is longer than the word (a letter saved as a code, markup inside it): where each UTF-16
   * unit of `text` is, as `[start, end)` from the word's `start`.
   */
  units?: readonly (readonly [number, number])[];
  /** The languages declared for the word's span, when the run knew the file's language sources. */
  languages?: readonly string[];
}

/**
 * Which spans a search reads: those `accepts` takes, given the span's declared languages (`sources`
 * finds them per file). `tags` are the vernacular writing systems the run's casing rules come from.
 */
export interface VernacularFilter {
  readonly tags: readonly string[];
  readonly sources: (file: SourceFile) => LanguageSources;
  accepts(languages: readonly string[]): boolean;
}

/** One project's vernacular: `chooseGrammar`'s matching, so sr-Latn text is not sr-Cyrl's. */
export const vernacularFilter = (
  tags: readonly string[],
  sources: VernacularFilter["sources"],
): VernacularFilter => ({ tags, sources, accepts: vernacularMatcher(tags) });
