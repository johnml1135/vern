import { formulaSafe } from "../internal/util.ts";
import { languageBreakdown, wordCharacters } from "../language/breakdown.ts";
import { coverageComplete, coverageText } from "../search/coverage.ts";
import type { SearchCoverage } from "../search/workspace.ts";
import type { WordClass } from "./word-filter.ts";

/** One wordform of one language as the report reads it: its class, token count and where it was found. */
export interface ReportWord {
  word: string;
  cls: WordClass;
  /** Tokens in the scope. */
  count: number;
  /** A few places (0-based line), the first ones found; `count` stays the true total. */
  places: readonly { path: string; line: number }[];
  /** Tokens per file, exact. */
  files: ReadonlyMap<string, number>;
  /** PanGloss's reason for the class (vern#544): its bucket as the Words view words it, its id and rule id. Absent when unknown. */
  reason?: { label: string; bucket: string; ruleId?: string };
}

export interface ReportLanguage {
  /** The project (pool key), or undefined for spans no grammar covers. */
  project: string | undefined;
  /** The language's name as the report shows it. */
  label: string;
  words: readonly ReportWord[];
}

/** The optional "words with morpheme X" section: what a morpheme search over the same scope found. */
export type ReportMorpheme =
  | {
      query: string;
      confirmed: readonly MorphemeWord[];
      undecided: number;
      /** What the search covered: a stopped or cut one makes the section, and the report, partial. */
      coverage: SearchCoverage;
      /** Projects whose grammar refused the query, so none of their words were searched. */
      refused?: readonly { project: string; message: string }[];
    }
  /** The search could not run (no `queryWords`, a refused query); the section says why and the rest stands. */
  | { query: string; skipped: string };

export interface MorphemeWord {
  word: string;
  /** Tokens in the scope. */
  count: number;
  label?: string;
}

/** Where the report's verdicts came from: enough to reproduce it, or to tell a consultant what it was made with (#223). */
export interface ReportProvenance {
  /** One per language grammar that checked words. */
  grammars: readonly {
    name: string;
    grammarId?: string;
    configHash?: string;
    /** PanGloss's version and build, as the serve reports them. */
    engine?: string;
  }[];
  /** The settings and word lists in force, one line each. */
  settings: readonly string[];
}

/** Everything the report reads, already gathered and classified by the host. The builder only formats it. */
export interface ReportInput {
  /** Names the scope in the title: "workspace", a folder or a file path. */
  scope: string;
  /** ISO time shown under the title; left out when absent (golden files). */
  generated?: string;
  /** The files were edited while the report ran: it shows them as read at `scanned`. */
  filesChanged?: boolean;
  /** ISO time the files were read, shown under the title: the scan may be older than the report. */
  scanned?: string;
  languages: readonly ReportLanguage[];
  /** What the scan covered: shown as the headline, so no total reads as the whole corpus when it is not (#220). */
  coverage?: SearchCoverage;
  /**
   * The words total is an upper bound: the wordform limit left words out of a scan of the whole workspace, and
   * some may belong to this folder or file. The headline then says "of up to N".
   */
  coverageWordsAtMost?: boolean;
  provenance?: ReportProvenance;
  /** Distinct wordforms the wordform cap left out; the cap is the workspace's, so a folder or file may be missing some. */
  truncated?: number;
  /** Files with no extractor, files that failed (with the reason) and what the file limits left out. */
  skippedFiles?: readonly string[];
  readErrors?: readonly { path: string; message: string }[];
  omittedFiles?: number;
  /** The run was cancelled or failed part-way: the report says it covers only what was done. */
  incomplete?: string;
  morpheme?: ReportMorpheme;
  /** Words PanGloss has not answered for yet (checks cut short), counted with the words that carry no reason. */
  unchecked?: number;
}

export interface ReportOptions {
  /** Rows in each top-words list; default 20. */
  topWords?: number;
  /** Unknown words listed per language; default 200. */
  maxUnknown?: number;
  /** Places listed per unknown word; default 3. */
  maxPlaces?: number;
  /** Morpheme words listed; default 200. */
  maxMorphemeWords?: number;
}

const CLASSES: readonly { key: WordClass; label: string }[] = [
  { key: "accepted", label: "Accepted" },
  { key: "unknown", label: "Unknown" },
  { key: "other-language", label: "Other language" },
  { key: "ignored", label: "Ignored" },
  { key: "undecided", label: "Not decided" },
];

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const cell = (s: string) => s.replaceAll("|", "\\|").replaceAll("\n", " ");
/** A code span that survives backticks in the text. */
function code(s: string): string {
  const run = Math.max(0, ...[...s.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = "`".repeat(run + 1);
  return `${fence}${run > 0 ? " " : ""}${s}${run > 0 ? " " : ""}${fence}`;
}
const byCountThenWord = (a: ReportWord, b: ReportWord) =>
  b.count - a.count || (a.word < b.word ? -1 : a.word > b.word ? 1 : 0);

function tokens(words: readonly ReportWord[], cls?: WordClass): number {
  let n = 0;
  for (const w of words) if (cls === undefined || w.cls === cls) n += w.count;
  return n;
}

/** Words and tokens per PanGloss reason, biggest word count first then label; shared by the total and per-language tables. */
function reasonRows(words: readonly ReportWord[]): [string, number, number][] {
  const reasons = new Map<string, { words: number; tokens: number }>();
  for (const w of words) {
    if (!w.reason) continue;
    const r = reasons.get(w.reason.label) ?? { words: 0, tokens: 0 };
    r.words += 1;
    r.tokens += w.count;
    reasons.set(w.reason.label, r);
  }
  return [...reasons]
    .sort((a, b) => b[1].words - a[1].words || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([label, r]) => [label, r.words, r.tokens]);
}

const noReasonLine = (n: number) =>
  `${plural(n, "word")} ha${n === 1 ? "s" : "ve"} no reason yet (not checked, or PanGloss gave no verdict).`;

function table(
  head: readonly string[],
  rows: readonly (readonly (string | number)[])[],
  left: readonly number[] = [0],
): string[] {
  return [
    `| ${head.join(" | ")} |`,
    `|${head.map((_, i) => (left.includes(i) ? " --- " : " ---: ")).join("|")}|`,
    ...rows.map(
      (r) => `| ${r.map((c) => (typeof c === "number" ? String(c) : cell(c))).join(" | ")} |`,
    ),
  ];
}

/**
 * The primary language line, by the one rule of the status bar (`languageBreakdown`): shares are by word
 * characters (`wordCharacters`) of the accepted word tokens, `PRIMARY_MIN_SHARE` or more makes a language primary.
 */
export function primaryLanguage(
  languages: readonly ReportLanguage[],
):
  | { kind: "none" }
  | { kind: "primary"; label: string; percent: number }
  | { kind: "multilingual"; shares: { label: string; percent: number }[] } {
  const spans = languages
    .map((l) => ({
      start: 0,
      end: 0,
      chars: l.words.reduce(
        (n, w) => n + (w.cls === "accepted" ? wordCharacters(w.word) * w.count : 0),
        0,
      ),
      language: l.label,
      source: "default" as const,
    }))
    .filter((s) => s.chars > 0);
  const b = languageBreakdown(spans);
  if (!b.primary) return { kind: "none" };
  const pct = (share: number) => Math.round(share * 1000) / 10;
  if (!b.multilingual)
    return { kind: "primary", label: b.primary, percent: pct(b.shares[0]?.share ?? 1) };
  return {
    kind: "multilingual",
    shares: b.shares.map((x) => ({ label: x.language, percent: pct(x.share) })),
  };
}

/**
 * The Markdown word report (#25), pure over what the host gathered: per-language totals, the primary language
 * (or "multilingual" with percentages, from accepted word characters), a per-file table, unknown words with places, top
 * words and an optional morpheme section. No clock, no I/O; the same input gives the same text.
 */
export function buildWordReport(input: ReportInput, opts: ReportOptions = {}): string {
  const topN = opts.topWords ?? 20;
  const maxUnknown = opts.maxUnknown ?? 200;
  const maxPlaces = opts.maxPlaces ?? 3;
  const out: string[] = [`# Word report: ${input.scope}`, ""];
  if (input.generated || input.scanned)
    out.push(
      [
        input.generated ? `Generated ${input.generated}.` : "",
        input.scanned ? `Files read ${input.scanned}.` : "",
      ]
        .filter(Boolean)
        .join(" "),
      "",
    );
  if (input.filesChanged)
    out.push("> Files changed while the report ran; it shows them as they were when read.", "");
  if (input.incomplete) out.push(`> Incomplete: ${input.incomplete}`, "");
  const searched = input.morpheme && !("skipped" in input.morpheme) ? input.morpheme : undefined;
  const refused = searched?.refused ?? [];
  if (searched?.coverage.stopped)
    out.push(
      "> Incomplete: the morpheme search was cancelled, so its section covers only part of the words.",
      "",
    );
  if (refused.length > 0)
    out.push(
      `> Incomplete: the morpheme search did not search ${refused.map((r) => r.project).join(", ")}; the grammar refused the query.`,
      "",
    );
  const sectionPartial =
    searched !== undefined && (refused.length > 0 || !coverageComplete(searched.coverage));

  if (input.coverage) {
    const said = coverageText(input.coverage, { wordsAtMost: input.coverageWordsAtMost === true });
    out.push(`**${said}.**`);
    const partial = said.startsWith("Partial");
    out.push(
      partial
        ? "Every total below covers only those words and files; the notes at the end say which limits cut it."
        : sectionPartial
          ? "Every total below covers all of them, except in the morpheme section, which is partial."
          : "Every total below covers all of them.",
      "",
    );
  }
  if (input.provenance) {
    out.push("## Provenance", "");
    for (const g of input.provenance.grammars)
      out.push(
        `- Grammar ${code(g.name)}${g.grammarId ? `, id ${code(g.grammarId)}` : ""}${
          g.configHash ? `, config ${code(g.configHash)}` : ""
        }${g.engine ? `, PanGloss ${g.engine}` : ""}.`,
      );
    for (const line of input.provenance.settings) out.push(`- ${line}`);
    out.push("");
  }

  const all = input.languages.flatMap((l) => l.words);
  out.push("## Summary", "");
  const p = primaryLanguage(input.languages);
  if (p.kind === "none") out.push("- Primary language: none (no accepted words).");
  else if (p.kind === "primary")
    out.push(`- Primary language: ${p.label} (${p.percent}% of accepted word characters).`);
  else
    out.push(
      `- Multilingual: ${p.shares.map((s) => `${s.label} ${s.percent}%`).join(", ")} of accepted word characters.`,
    );
  out.push(`- ${plural(all.length, "distinct word")}, ${plural(tokens(all), "token")}.`, "");

  out.push("## Languages", "");
  const langRows = input.languages.map((l) => [
    l.label,
    l.words.length,
    tokens(l.words),
    ...CLASSES.map((c) => tokens(l.words, c.key)),
  ]);
  out.push(
    ...table(["Language", "Words", "Tokens", ...CLASSES.map((c) => `${c.label} tokens`)], langRows),
    "",
  );

  // Words and tokens per PanGloss reason, from the verdicts the host holds (vern#544, #555); none are worked out here.
  const totalReasons = reasonRows(all);
  const noReason = all.filter((w) => !w.reason).length + (input.unchecked ?? 0);
  if (totalReasons.length > 0) {
    out.push("## Reasons", "");
    out.push(
      "PanGloss's reason for each word's place. The counts are words and tokens.",
      "",
      ...table(["Reason", "Words", "Tokens"], totalReasons),
      "",
    );
    if (noReason > 0) out.push(noReasonLine(noReason), "");
    // Show each language separately only when there is more than one, so a single-language report does not repeat the table.
    if (input.languages.length > 1) {
      for (const l of input.languages) {
        const rows = reasonRows(l.words);
        const langNoReason = l.words.filter((w) => !w.reason).length;
        if (rows.length === 0 && langNoReason === 0) continue;
        out.push(`### ${l.label}`, "");
        if (rows.length > 0) out.push(...table(["Reason", "Words", "Tokens"], rows), "");
        if (langNoReason > 0) out.push(noReasonLine(langNoReason), "");
      }
    }
  }

  // Per file, from each word's exact per-file counts.
  const files = new Map<string, Map<WordClass, number>>();
  for (const w of all)
    for (const [path, n] of w.files) {
      const f = files.get(path) ?? new Map<WordClass, number>();
      f.set(w.cls, (f.get(w.cls) ?? 0) + n);
      files.set(path, f);
    }
  out.push("## Files", "");
  if (files.size === 0) out.push("No files had words.", "");
  else {
    const rows = [...files]
      .map(([path, m]) => ({ path, m, total: [...m.values()].reduce((a, b) => a + b, 0) }))
      .sort((a, b) => b.total - a.total || (a.path < b.path ? -1 : 1))
      .map((f) => [f.path, f.total, ...CLASSES.map((c) => f.m.get(c.key) ?? 0)]);
    out.push(...table(["File", "Tokens", ...CLASSES.map((c) => c.label)], rows), "");
  }

  out.push("## Unknown words", "");
  const withUnknown = input.languages.filter((l) => l.words.some((w) => w.cls === "unknown"));
  if (withUnknown.length === 0) out.push("None.", "");
  for (const l of withUnknown) {
    const unknown = l.words.filter((w) => w.cls === "unknown").sort(byCountThenWord);
    out.push(`### ${l.label}`, "");
    out.push(
      `${plural(unknown.length, "word")}, ${plural(tokens(unknown), "token")}. The grammar rejects these and no other language accepts them.`,
      "",
    );
    for (const w of unknown.slice(0, maxUnknown)) {
      const places = w.places
        .slice(0, maxPlaces)
        .map((o) => `${o.path}:${o.line + 1}`)
        .join(", ");
      const more = w.count > Math.min(maxPlaces, w.places.length) ? ", ..." : "";
      out.push(`- ${code(w.word)} (${w.count})${places ? `: ${places}${more}` : ""}`);
    }
    if (unknown.length > maxUnknown)
      out.push(
        `- ... ${unknown.length - maxUnknown} more not listed (the counts TSV has every word).`,
      );
    out.push("");
  }

  out.push("## Top words", "");
  for (const l of input.languages) {
    const top = [...l.words].sort(byCountThenWord).slice(0, topN);
    if (top.length === 0) continue;
    out.push(`### ${l.label}`, "");
    out.push(
      ...table(
        ["Word", "Tokens", "Status", ...(totalReasons.length > 0 ? ["Reason"] : [])],
        top.map((w) => [
          code(w.word),
          w.count,
          CLASSES.find((c) => c.key === w.cls)?.label ?? w.cls,
          ...(totalReasons.length > 0 ? [w.reason?.label ?? ""] : []),
        ]),
        [0, 2, 3],
      ),
      "",
    );
  }

  const m = input.morpheme;
  if (m) {
    out.push(`## Words with morpheme ${code(m.query)}`, "");
    if ("skipped" in m) out.push(`Skipped: ${m.skipped}`, "");
    else {
      const words = [...m.confirmed].sort(
        (a, b) => b.count - a.count || (a.word < b.word ? -1 : 1),
      );
      const max = opts.maxMorphemeWords ?? 200;
      if (!coverageComplete(m.coverage))
        out.push(
          `**${coverageText(m.coverage)}.** The counts in this section cover only what was searched.`,
          "",
        );
      for (const r of m.refused ?? []) out.push(`Not searched: ${r.project} (${r.message})`, "");
      out.push(
        `${plural(words.length, "confirmed word")}, ${plural(
          words.reduce((a, w) => a + w.count, 0),
          "token",
        )}${m.undecided > 0 ? `; ${plural(m.undecided, "more word")} could not be decided and ${m.undecided === 1 ? "is" : "are"} not listed` : ""}.`,
        "",
      );
      for (const w of words.slice(0, max))
        out.push(`- ${code(w.word)} (${w.count})${w.label ? `, ${w.label}` : ""}`);
      if (words.length > max) out.push(`- ... ${words.length - max} more not listed.`);
      out.push("");
    }
  }

  const notes: string[] = [];
  if (input.truncated)
    notes.push(
      `${plural(input.truncated, "distinct word")} left out (the workspace wordform limit)${
        input.scope === "workspace" ? "" : "; words of this scope may be among them"
      }.`,
    );
  if (input.omittedFiles)
    notes.push(`${plural(input.omittedFiles, "file")} left out (the file limits).`);
  for (const f of input.skippedFiles ?? []) notes.push(`Skipped, no extractor or unreadable: ${f}`);
  for (const e of input.readErrors ?? []) notes.push(`Could not read ${e.path}: ${e.message}`);
  if (notes.length > 0) out.push("## Notes", "", ...notes.map((n) => `- ${n}`), "");
  return `${out.join("\n").trimEnd()}\n`;
}

const tsvCell = (v: string | number) => formulaSafe(String(v)).replace(/[\t\r\n]+/g, " ");

/**
 * Every word of every language with its status, tokens and files, then PanGloss's reason, bucket and rule id (appended in vern#544 so older readers of the first five columns keep working), one row each (#223): the full counts the
 * Markdown cuts to a few lines. Language by language, most frequent first.
 */
export function buildWordCountsTsv(input: Pick<ReportInput, "languages">): string {
  const rows: (string | number)[][] = [
    ["language", "word", "status", "tokens", "files", "reason", "bucket", "rule id"],
  ];
  for (const l of input.languages)
    for (const w of [...l.words].sort(byCountThenWord))
      rows.push([
        l.label,
        w.word,
        w.cls,
        w.count,
        w.files.size,
        w.reason?.label ?? "",
        w.reason?.bucket ?? "",
        w.reason?.ruleId ?? "",
      ]);
  return `${rows.map((r) => r.map(tsvCell).join("\t")).join("\n")}\n`;
}
