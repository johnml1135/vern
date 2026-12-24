import type { Extraction } from "@vern/extract";
import type { PanGlossEngine } from "../engine.ts";
import {
  type CatalogProject,
  chooseGrammar,
  type LanguageSources,
  resolveSpanLanguages,
  vernacularTagFor,
} from "../language/index.ts";
import type { Result } from "../types.ts";
import { extractFiles } from "./extract.ts";
import type { WordsOptions } from "./text.ts";
import type { RawWord, SourceFile, VernacularFilter } from "./types.ts";
import { decodedAtOrAfter, isHighSurrogate, WINDOW_PAD, wordsOfExtraction } from "./words.ts";

/** Where a span's words are read and analysed: the projects it may go to and how to reach one's engine. */
export interface WordRouting {
  /** The projects a span may go to, with their vernacular writing systems. */
  catalog: readonly CatalogProject[];
  /** The open project: takes spans with no language and wins a tie. */
  defaultProject?: string;
  /**
   * The declared language sources of a file (the host's `LanguageHost`). Absent when the project has no
   * vernacular writing system to default to. With one project every span then goes to it; with several,
   * routing has nothing to go on and no span is routed (as in routed search), never all to the default.
   */
  sources?(file: SourceFile): LanguageSources;
  /** The segmenter of one project, loaded on first use; only projects with a span at hand are asked. */
  segmenterOf(project: string): Promise<Result<Pick<PanGlossEngine, "segment">>>;
}

/** A word and the project `chooseGrammar` picked for its span (#95). */
export interface RoutedWord extends RawWord {
  project: string;
  /**
   * Set for a word whose span language no grammar project covers but a Hunspell dictionary may (owner 2026-12-09 Q4):
   * `project` is only the project whose segmenter and engine carry it, and `lang` is the dictionary's tag.
   */
  dictionary?: true;
  /** The project's own vernacular tag that the word's span language stands for; absent when the span declares none (the session language then applies). */
  lang?: string;
  /**
   * The span's declared languages in priority order (O24), the project's vernacular tags standing for the ones they
   * cover; present only when the span declares more than one. It orders the groups of suggestions.
   */
  languages?: string[];
}

type RoutedOptions = Pick<WordsOptions, "code" | "signal"> & { routing: WordRouting };

/**
 * Words in a language no project covers (`routedWordsOfText` only; hover and the panel never ask).
 * `tagOf` is the dictionary tag of a span's ordered languages, or undefined when none fits.
 */
export interface DictionaryRouting {
  tagOf(languages: readonly string[]): string | undefined;
  /**
   * Nothing can use dictionaries yet (PanGloss #914): the tags are reported in `dictionaryTags` but no segmenter is
   * asked, so no engine is started for words that will not be checked.
   */
  dormant?: boolean;
}

/** What reading a window of a file found: its words by project, and how many spans no project matches. */
export interface RoutedRead {
  words: RoutedWord[];
  /** Spans in the window that no project's vernacular includes: skipped, never sent to the default project. */
  unrouted: number;
  /** The distinct languages those spans declare, in first-seen order; empty when they declare none. */
  unroutedLanguages: string[];
  /** The words in unrouted spans that declare no language at all (an fwmd file's unmarked text); the amount left unchecked. */
  unroutedNoLanguageWords: number;
  /** The dictionary tags of spans no grammar covers (only when `dictionaries` was asked for), with or without words. */
  dictionaryTags?: string[];
}

// A word joins its hyphens (U+002D, U+2010, U+2011) as PanGloss's `segment` does, so "rata-rata" is one.
const wordCount = (text: string): number =>
  text.match(/[\p{L}\p{M}\p{N}]+(?:[-\u2010\u2011][\p{L}\p{M}\p{N}]+)*/gu)?.length ?? 0;

// Non-empty ranges are half-open [a, b) so touching spans are excluded; point probes [a, a] stay closed.
const overlaps = (span: Extraction["spans"][number], [a, b]: readonly [number, number]) =>
  a < b ? !(span.raw[1] <= a || span.raw[0] >= b) : !(span.raw[1] < a || span.raw[0] > b);

/** Decoded substring of `span` whose raw offsets fall inside half-open `[a, b)`. */
function clippedSpanText(
  span: Extraction["spans"][number],
  [a, b]: readonly [number, number],
): string {
  const text = span.text;
  let from = decodedAtOrAfter(span, a);
  let to = decodedAtOrAfter(span, b);
  if (from > 0 && isHighSurrogate(text.charCodeAt(from - 1))) from--;
  if (to < text.length && isHighSurrogate(text.charCodeAt(to - 1))) to++;
  return from < to ? text.slice(from, to) : "";
}

function plan(
  extraction: Extraction,
  file: SourceFile,
  routing: WordRouting,
  window: readonly [number, number] | undefined,
  dictionaries?: DictionaryRouting,
) {
  const sources = routing.sources?.(file);
  const choose = (languages: readonly string[]) =>
    chooseGrammar(languages, routing.catalog, routing.defaultProject)?.project;
  const projects = new Set<string>();
  const dictionaryTags = new Set<string>();
  let unrouted = 0;
  const unroutedLanguages = new Set<string>();
  let unroutedNoLanguageWords = 0;
  for (const span of extraction.spans) {
    if (window && !overlaps(span, window)) continue;
    const blind = !sources && routing.catalog.length > 1;
    const languages = !blind && sources ? resolveSpanLanguages(span, sources).languages : [];
    // Text no source gives a language (an fwmd file's unmarked text) is not sent to any grammar.
    const p = blind || (sources && languages.length === 0) ? undefined : choose(languages);
    const tag = p || languages.length === 0 ? undefined : dictionaries?.tagOf(languages);
    if (p) projects.add(p);
    else if (tag) dictionaryTags.add(tag);
    else {
      unrouted++;
      for (const l of languages) unroutedLanguages.add(l);
      if (!blind && sources && languages.length === 0) {
        const text = window && window[0] < window[1] ? clippedSpanText(span, window) : span.text;
        unroutedNoLanguageWords += wordCount(text);
      }
    }
  }
  return {
    choose,
    projects: [...projects],
    dictionaryTags: [...dictionaryTags],
    unrouted,
    unroutedLanguages: [...unroutedLanguages],
    unroutedNoLanguageWords,
  };
}

const filterFor = (
  project: string,
  routing: WordRouting,
  choose: (languages: readonly string[]) => string | undefined,
): VernacularFilter | undefined =>
  routing.sources
    ? {
        tags: routing.catalog.find((c) => c.project === project)?.vernacular ?? [],
        sources: routing.sources,
        accepts: (languages) => languages.length > 0 && choose(languages) === project,
      }
    : undefined;

const vernacularOf = (
  project: string,
  routing: WordRouting,
  choose: (languages: readonly string[]) => string | undefined,
) => {
  const vernacular = filterFor(project, routing, choose);
  return vernacular ? { vernacular } : {};
};

/** The extraction of one file: null for a format nothing reads. Callers that read one file in many windows keep it (#238). */
export async function extractSource(
  file: SourceFile,
  opts: Pick<WordsOptions, "code" | "signal">,
): Promise<Result<Extraction | null>> {
  const [e] = await extractFiles([file], {
    ...(opts.code ? { code: opts.code } : {}),
    ...(opts.signal ? { signal: opts.signal } : {}),
  });
  if (!e || "skipped" in e) return { ok: true, value: null };
  if ("error" in e) return { ok: false, error: { code: "unreadable", message: e.error } };
  return { ok: true, value: e.extraction };
}

const toMetaFile = (file: { path: string; headText: string; languageId?: string }): SourceFile => ({
  path: file.path,
  text: file.headText,
  ...(file.languageId ? { languageId: file.languageId } : {}),
});

async function readRoutedExtraction(
  extraction: Extraction,
  file: SourceFile,
  opts: {
    routing: WordRouting;
    range?: readonly [number, number];
    dictionaries?: DictionaryRouting;
    signal?: AbortSignal;
  },
): Promise<Result<RoutedRead>> {
  const { choose, projects, dictionaryTags, unrouted, unroutedLanguages, unroutedNoLanguageWords } =
    plan(extraction, file, opts.routing, opts.range, opts.dictionaries);
  const words: RoutedWord[] = [];
  for (const project of projects) {
    const seg = await opts.routing.segmenterOf(project);
    if (!seg.ok) return seg;
    const { words: found, failed } = await wordsOfExtraction(file, extraction, {
      segmenter: seg.value,
      ...vernacularOf(project, opts.routing, choose),
      ...(opts.range ? { window: opts.range } : {}),
      ...(opts.signal ? { signal: opts.signal } : {}),
    });
    if (failed) return { ok: false, error: { code: "segment_failed", message: failed } };
    const vernacular = opts.routing.catalog.find((c) => c.project === project)?.vernacular ?? [];
    for (const w of found) {
      if (opts.range && !(w.start >= opts.range[0] && w.end <= opts.range[1])) continue;
      const lang = (w.languages ?? [])
        .map((l) => vernacularTagFor(l, vernacular))
        .find((t) => t !== undefined);
      const ordered = [
        ...new Set((w.languages ?? []).map((l) => vernacularTagFor(l, vernacular) ?? l)),
      ];
      words.push({
        text: w.text,
        start: w.start,
        end: w.end,
        ...(w.units ? { units: w.units } : {}),
        project,
        ...(lang ? { lang } : {}),
        ...(ordered.length > 1 ? { languages: ordered } : {}),
      });
    }
  }
  // Spans in a dictionary-only language: found with the default (else first) project's segmenter, one pass per tag.
  const carrier = opts.routing.defaultProject ?? opts.routing.catalog[0]?.project;
  const sources = opts.routing.sources;
  const dictionaries = opts.dictionaries;
  if (carrier && sources && dictionaries && !dictionaries.dormant && dictionaryTags.length > 0) {
    const seg = await opts.routing.segmenterOf(carrier);
    if (!seg.ok) return seg;
    for (const tag of dictionaryTags) {
      const { words: found, failed } = await wordsOfExtraction(file, extraction, {
        segmenter: seg.value,
        vernacular: {
          tags: [tag],
          sources,
          accepts: (languages) =>
            choose(languages) === undefined && dictionaries.tagOf(languages) === tag,
        },
        ...(opts.range ? { window: opts.range } : {}),
        ...(opts.signal ? { signal: opts.signal } : {}),
      });
      if (failed) return { ok: false, error: { code: "segment_failed", message: failed } };
      for (const w of found) {
        if (opts.range && !(w.start >= opts.range[0] && w.end <= opts.range[1])) continue;
        words.push({
          text: w.text,
          start: w.start,
          end: w.end,
          ...(w.units ? { units: w.units } : {}),
          project: carrier,
          dictionary: true,
          lang: tag,
        });
      }
    }
  }
  words.sort((a, b) => a.start - b.start);
  return {
    ok: true,
    value: {
      words,
      unrouted,
      unroutedLanguages,
      unroutedNoLanguageWords,
      ...(opts.dictionaries ? { dictionaryTags } : {}),
    },
  };
}

/**
 * The words of the file (or of `range`, raw offsets), each with the project its span goes to
 * (`chooseGrammar`, the rule search uses). Each project's words are found with that project's own
 * segmenter; a span no project matches yields none and is counted.
 */
export async function routedWordsOfText(
  file: SourceFile,
  opts: RoutedOptions & {
    range?: readonly [number, number];
    dictionaries?: DictionaryRouting;
    /** The file's extraction already made by `extractSource` (null: a format nothing reads); absent: extracted here. */
    extraction?: Extraction | null;
  },
): Promise<Result<RoutedRead>> {
  const got: Result<Extraction | null> =
    opts.extraction !== undefined
      ? { ok: true, value: opts.extraction }
      : await extractSource(file, opts);
  if (!got.ok) return got;
  if (!got.value)
    return {
      ok: true,
      value: { words: [], unrouted: 0, unroutedLanguages: [], unroutedNoLanguageWords: 0 },
    };
  return readRoutedExtraction(got.value, file, opts);
}

/**
 * The routed words of an already-extracted `extraction` (for instance one `BlockReading`), using
 * only `file.path`, `file.headText` (front matter), and optional `file.languageId` for language
 * routing, never the full document text.
 */
export function routedWordsInExtraction(
  extraction: Extraction,
  file: { path: string; headText: string; languageId?: string },
  opts: Pick<RoutedOptions, "routing" | "signal"> & { dictionaries?: DictionaryRouting },
): Promise<Result<RoutedRead>> {
  return readRoutedExtraction(extraction, toMetaFile(file), opts);
}

/**
 * The word at a raw offset within an already-extracted `extraction` (for instance one `BlockReading`)
 * and its project: the span under the offset picks the project, and only that project's segmenter
 * is asked. Only `file.path` and `file.headText` (front matter) are needed for language routing,
 * never the full document text. `unrouted` is set when the span there goes to no project.
 */
export async function routedWordInExtraction(
  extraction: Extraction,
  file: { path: string; headText: string; languageId?: string },
  offset: number,
  opts: Pick<RoutedOptions, "routing" | "signal">,
): Promise<Result<{ word?: RoutedWord; unrouted?: true }>> {
  const window = [offset, offset] as const;
  const metaFile = toMetaFile(file);
  const { choose, projects, unrouted } = plan(extraction, metaFile, opts.routing, window);
  let maxSpan = 0;
  for (const span of extraction.spans) {
    if (overlaps(span, window) && span.text.length > maxSpan) maxSpan = span.text.length;
  }
  for (const project of projects) {
    const seg = await opts.routing.segmenterOf(project);
    if (!seg.ok) return seg;
    // A word cut by the window's edge may be longer than it looks: widen the window and read again.
    for (let pad = WINDOW_PAD; ; pad *= 4) {
      const { words, failed } = await wordsOfExtraction(metaFile, extraction, {
        segmenter: seg.value,
        ...vernacularOf(project, opts.routing, choose),
        window,
        pad,
        ...(opts.signal ? { signal: opts.signal } : {}),
      });
      if (failed) return { ok: false, error: { code: "segment_failed", message: failed } };
      const inside = words.filter((w) => w.start <= offset && offset <= w.end);
      const hit = inside.find((w) => offset < w.end) ?? inside[0];
      if (!hit || !(hit.cutAtStart || hit.cutAtEnd) || pad > maxSpan) {
        if (hit)
          return {
            ok: true,
            value: { word: { text: hit.text, start: hit.start, end: hit.end, project } },
          };
        break;
      }
    }
  }
  return { ok: true, value: unrouted > 0 && projects.length === 0 ? { unrouted: true } : {} };
}
