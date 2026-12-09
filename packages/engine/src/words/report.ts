import type { WordClass } from "./word-filter.ts";

/** One wordform of one language as the report reads it: its class, token count and where it was found. */
export interface ReportWord {
  word: string;
  cls: WordClass;
  /** Tokens in the scope. */
  count: number;
  /** Places, 0-based line; may be fewer than `count` when the scan capped them. */
  occurrences: readonly { path: string; line: number }[];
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
  | { query: string; confirmed: readonly MorphemeWord[]; maybe: number }
  /** The search could not run (no `screen`, a refused query); the section says why and the rest stands. */
  | { query: string; skipped: string };

export interface MorphemeWord {
  word: string;
  /** Tokens in the scope. */
  count: number;
  label?: string;
}

/** Everything the report reads, already gathered and classified by the host. The builder only formats it. */
export interface ReportInput {
  /** Names the scope in the title: "workspace", a folder or a file path. */
  scope: string;
  /** ISO time shown under the title; left out when absent (golden files). */
  generated?: string;
  languages: readonly ReportLanguage[];
  /** Distinct wordforms the wordform cap left out. */
  truncated?: number;
  /** Files with no extractor, files that failed (with the reason) and what the file limits left out. */
  skippedFiles?: readonly string[];
  readErrors?: readonly { path: string; message: string }[];
  omittedFiles?: number;
  /** The run was cancelled or failed part-way: the report says it covers only what was done. */
  incomplete?: string;
  morpheme?: ReportMorpheme;
}

export interface ReportOptions {
  /** One language holding at least this share of the accepted tokens is the primary one; default 0.9 (owner O30). */
  primaryShare?: number;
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

/** The primary language line: over accepted tokens, one language at or above the share is primary, else multilingual with percentages. */
export function primaryLanguage(
  languages: readonly ReportLanguage[],
  share = 0.9,
):
  | { kind: "none" }
  | { kind: "primary"; label: string; percent: number }
  | {
      kind: "multilingual";
      shares: { label: string; percent: number }[];
    } {
  const per = languages
    .map((l) => ({ label: l.label, n: tokens(l.words, "accepted") }))
    .filter((l) => l.n > 0)
    .sort((a, b) => b.n - a.n || (a.label < b.label ? -1 : 1));
  const total = per.reduce((a, l) => a + l.n, 0);
  if (total === 0) return { kind: "none" };
  const top = per[0] as { label: string; n: number };
  const pct = (n: number) => Math.round((n / total) * 1000) / 10;
  if (top.n / total >= share) return { kind: "primary", label: top.label, percent: pct(top.n) };
  return {
    kind: "multilingual",
    shares: per.map((l) => ({ label: l.label, percent: pct(l.n) })),
  };
}

/**
 * The Markdown word report (#25), pure over what the host gathered: per-language totals, the primary language
 * (or "multilingual" with percentages, from accepted tokens), a per-file table, unknown words with places, top
 * words and an optional morpheme section. No clock, no I/O; the same input gives the same text.
 */
export function buildWordReport(input: ReportInput, opts: ReportOptions = {}): string {
  const topN = opts.topWords ?? 20;
  const maxUnknown = opts.maxUnknown ?? 200;
  const maxPlaces = opts.maxPlaces ?? 3;
  const out: string[] = [`# Word report: ${input.scope}`, ""];
  if (input.generated) out.push(`Generated ${input.generated}.`, "");
  if (input.incomplete) out.push(`> Incomplete: ${input.incomplete}`, "");

  const all = input.languages.flatMap((l) => l.words);
  out.push("## Summary", "");
  const p = primaryLanguage(input.languages, opts.primaryShare);
  if (p.kind === "none") out.push("- Primary language: none (no accepted words).");
  else if (p.kind === "primary")
    out.push(`- Primary language: ${p.label} (${p.percent}% of accepted tokens).`);
  else
    out.push(
      `- Multilingual: ${p.shares.map((s) => `${s.label} ${s.percent}%`).join(", ")} of accepted tokens.`,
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

  // Per file, from the places each word was found. A capped place list undercounts, which the note says.
  const files = new Map<string, Map<WordClass, number>>();
  let capped = 0;
  for (const w of all) {
    if (w.occurrences.length < w.count) capped++;
    for (const o of w.occurrences) {
      const f = files.get(o.path) ?? new Map<WordClass, number>();
      f.set(w.cls, (f.get(w.cls) ?? 0) + 1);
      files.set(o.path, f);
    }
  }
  out.push("## Files", "");
  if (files.size === 0) out.push("No files had words.", "");
  else {
    const rows = [...files]
      .map(([path, m]) => ({ path, m, total: [...m.values()].reduce((a, b) => a + b, 0) }))
      .sort((a, b) => b.total - a.total || (a.path < b.path ? -1 : 1))
      .map((f) => [f.path, f.total, ...CLASSES.map((c) => f.m.get(c.key) ?? 0)]);
    out.push(...table(["File", "Tokens", ...CLASSES.map((c) => c.label)], rows), "");
    if (capped > 0)
      out.push(
        `Per-file counts are lower bounds: ${plural(capped, "word")} had more tokens than places kept.`,
        "",
      );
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
      const places = w.occurrences
        .slice(0, maxPlaces)
        .map((o) => `${o.path}:${o.line + 1}`)
        .join(", ");
      const more = w.count > Math.min(maxPlaces, w.occurrences.length) ? ", ..." : "";
      out.push(`- ${code(w.word)} (${w.count})${places ? `: ${places}${more}` : ""}`);
    }
    if (unknown.length > maxUnknown)
      out.push(`- ... ${unknown.length - maxUnknown} more not listed.`);
    out.push("");
  }

  out.push("## Top words", "");
  for (const l of input.languages) {
    const top = [...l.words].sort(byCountThenWord).slice(0, topN);
    if (top.length === 0) continue;
    out.push(`### ${l.label}`, "");
    out.push(
      ...table(
        ["Word", "Tokens", "Status"],
        top.map((w) => [
          code(w.word),
          w.count,
          CLASSES.find((c) => c.key === w.cls)?.label ?? w.cls,
        ]),
        [0, 2],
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
      out.push(
        `${plural(words.length, "confirmed word")}, ${plural(
          words.reduce((a, w) => a + w.count, 0),
          "token",
        )}${m.maybe > 0 ? `; ${plural(m.maybe, "more word")} may use it and are not listed` : ""}.`,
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
    notes.push(`${plural(input.truncated, "distinct word")} left out (the wordform limit).`);
  if (input.omittedFiles)
    notes.push(`${plural(input.omittedFiles, "file")} left out (the file limits).`);
  for (const f of input.skippedFiles ?? []) notes.push(`Skipped, no extractor or unreadable: ${f}`);
  for (const e of input.readErrors ?? []) notes.push(`Could not read ${e.path}: ${e.message}`);
  if (notes.length > 0) out.push("## Notes", "", ...notes.map((n) => `- ${n}`), "");
  return `${out.join("\n").trimEnd()}\n`;
}
