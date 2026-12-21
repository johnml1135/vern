import type { Occurrence, WordformOccurrences, WordVerdict } from "@vern/engine";

/**
 * The one-click fix for a wrong-script word (vern#538). PanGloss decides whether there is a fix and what the word becomes
 * (`evidence.fix`, serve-protocol "Wrong-script letters"); this only reads it and lists the places to change. No `vscode`
 * here, so it is tested without a window. Nothing is transliterated or tested for script on vern's side (ADR 0002).
 */

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** What the word becomes, from PanGloss's fix in the verdict's evidence; undefined when it carries none (then nothing is offered). */
export function scriptFixOf(v: WordVerdict): string | undefined {
  const fix = v.evidence?.fix;
  if (!isObj(fix)) return undefined;
  const fixed = fix.word;
  if (typeof fixed !== "string" || fixed === "") return undefined;
  if (!Array.isArray(fix.changes) || fix.changes.length === 0) return undefined;
  return fixed;
}

export interface FixPlan {
  /** The word as the scan found it, and what it becomes. */
  word: string;
  replacement: string;
  /** The places the scan kept, in file then position order. */
  sites: Occurrence[];
  /** Tokens of the word the scan counted but did not keep a place for (a word has at most so many kept places). */
  unlisted: number;
  files: number;
}

/** The places to change for one word: every kept occurrence, by file and position. */
export function planFix(word: string, replacement: string, found: WordformOccurrences): FixPlan {
  const sites = [...found.occurrences].sort(
    (a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0) || a.start - b.start,
  );
  return {
    word,
    replacement,
    sites,
    unlisted: Math.max(0, found.count - found.occurrences.length),
    files: new Set(sites.map((s) => s.path)).size,
  };
}

/** Whether the text now at a place is still the word (NFC either way: a file may hold it decomposed). */
export function stillTheWord(text: string, word: string): boolean {
  return text.normalize("NFC") === word.normalize("NFC");
}

/** A FieldWorks project's own data is read only, whatever the scan holds (AGENTS.md): never a place to write. */
export function isFieldWorksData(path: string): boolean {
  const p = path.replace(/\\/g, "/").toLowerCase();
  return /\.(fwdata|fwbackup)$/.test(p) || p.includes("/sil/fieldworks/projects/");
}
