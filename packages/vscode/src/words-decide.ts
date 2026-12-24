// Multi-select Ignore Word and This word is fine in the Words view (vern#570).
// Pure helpers for deduplicating rows per language list, grouping writes, and summarizing outcomes.
import { plural } from "./format.ts";
import type { UnknownRow } from "./words-add-roots.ts";

export type WordDecision = "accepted" | "ignored";

export interface DecisionItem {
  word: string;
  project: string;
  lang: string | undefined;
}

export interface DecisionTarget {
  lang: string | undefined;
  words: string[];
}

export interface DecisionOutcome {
  written: number;
  total: number;
  failed: string[];
}

/** Deduplicates selected rows per target language list (`lang ?? ""`), preserving selection order. */
export function dedupeDecisionItems(
  rows: readonly UnknownRow[],
  langOf: (project: string) => string | undefined,
): DecisionItem[] {
  const seen = new Set<string>();
  const out: DecisionItem[] = [];
  for (const r of rows) {
    const lang = langOf(r.project);
    const key = `${lang ?? ""}\0${r.word.normalize("NFC")}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ word: r.word, project: r.project, lang });
  }
  return out;
}

/** Groups picked words by language tag so each `.pangloss/word-lists.<lang>.toml` receives one atomic write. */
export function groupByLanguage(items: readonly DecisionItem[]): DecisionTarget[] {
  const groups = new Map<string, DecisionTarget>();
  for (const item of items) {
    const key = item.lang ?? "";
    const existing = groups.get(key);
    if (existing) {
      if (!existing.words.includes(item.word)) existing.words.push(item.word);
    } else {
      groups.set(key, { lang: item.lang, words: [item.word] });
    }
  }
  return [...groups.values()];
}

/** Plain-English summary message after marking words as fine or ignoring them. */
export function decisionSummary(
  decision: WordDecision,
  written: number,
  total: number,
  failedLanguages: readonly string[],
): string {
  const verb = decision === "accepted" ? "marked" : "ignored";
  const suffix = decision === "accepted" ? " as fine" : "";
  const head =
    written === total
      ? `Vern: ${verb} ${plural(written, "word")}${suffix}.`
      : `Vern: ${verb} ${written} of ${plural(total, "word")}${suffix}.`;
  if (failedLanguages.length === 0) return head;
  return `${head} Could not update word list for: ${failedLanguages.join(", ")}.`;
}
