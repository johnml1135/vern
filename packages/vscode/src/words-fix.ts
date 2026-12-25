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

/** One letter PanGloss swapped, as it gave it (code points are worked out from the letters only to word them). */
export interface FixChange {
  from: string;
  to: string;
  fromScript: string;
  toScript: string;
}

/** The swaps in evidence.fix.changes that carry all four fields; malformed entries are left out. */
export function scriptChangesOf(v: WordVerdict): FixChange[] {
  const fix = v.evidence?.fix;
  if (!isObj(fix) || !Array.isArray(fix.changes)) return [];
  const out: FixChange[] = [];
  for (const c of fix.changes) {
    if (!isObj(c)) continue;
    const { from, to, fromScript, toScript } = c;
    if (
      typeof from === "string" &&
      typeof to === "string" &&
      typeof fromScript === "string" &&
      typeof toScript === "string"
    )
      out.push({ from, to, fromScript, toScript });
  }
  return out;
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
  /** Exact token counts per file from the scan, so files past the 100-place cap can be rescanned on demand (#561). */
  perFile?: ReadonlyMap<string, number>;
  /** The swaps in words (`describeChanges`), for the preview's title; PanGloss's data, nothing worked out here. */
  changesText?: string;
}

/** The places to change for one word: every kept occurrence, by file and position. */
export function planFix(
  word: string,
  replacement: string,
  found: WordformOccurrences,
  changesText?: string,
): FixPlan {
  const sites = [...found.occurrences].sort(
    (a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0) || a.start - b.start,
  );
  return {
    word,
    replacement,
    sites,
    unlisted: Math.max(0, found.count - found.occurrences.length),
    files: new Set(sites.map((s) => s.path)).size,
    ...(found.perFile ? { perFile: new Map(found.perFile) } : {}),
    ...(changesText ? { changesText } : {}),
  };
}

export interface PreviewNode {
  filePath: string;
  isFileHeader?: true;
}

/** Groups already-sorted sites by their `path`, preserving order (#561). */
export function groupSitesByFile<T extends { path: string }>(
  sites: readonly T[],
): { path: string; sites: T[] }[] {
  const out: { path: string; sites: T[] }[] = [];
  for (const site of sites) {
    const last = out.at(-1);
    if (last?.path === site.path) last.sites.push(site);
    else out.push({ path: site.path, sites: [site] });
  }
  return out;
}

/** File paths whose kept `sites` are fewer than the exact count recorded in `plan.perFile` (#561). */
export function filesNeedingRescan(plan: FixPlan): string[] {
  if (!plan.perFile || plan.unlisted <= 0) return [];
  const kept = new Map<string, number>();
  for (const s of plan.sites) kept.set(s.path, (kept.get(s.path) ?? 0) + 1);
  const missing: string[] = [];
  for (const [path, expected] of plan.perFile) {
    if ((kept.get(path) ?? 0) < expected) missing.push(path);
  }
  return missing;
}

/** Formats a file header's place count: "3 places" when all are selected, "2 of 3 places" otherwise (#561). */
export function fileHeaderCount(selected: number, total: number): string {
  const unit = total === 1 ? "place" : "places";
  return selected === total ? `${total} ${unit}` : `${selected} of ${total} ${unit}`;
}

/**
 * Keeps file header rows and their child place rows in sync during a live QuickPick selection change (#561).
 * Toggling a file header selects or clears every place in that file; toggling individual places keeps the header
 * ticked if and only if every place in that file is selected.
 */
export function reconcilePreviewSelection<T extends PreviewNode>(
  allItems: readonly T[],
  prevSelected: readonly T[],
  nextSelected: readonly T[],
): T[] {
  const prev = new Set(prevSelected);
  const next = new Set(nextSelected);
  const byFile = new Map<string, { header?: T; children: T[] }>();
  for (const item of allItems) {
    let g = byFile.get(item.filePath);
    if (!g) {
      g = { children: [] };
      byFile.set(item.filePath, g);
    }
    if (item.isFileHeader) g.header = item;
    else g.children.push(item);
  }
  const result = new Set(next);
  for (const g of byFile.values()) {
    const h = g.header;
    if (!h) continue;
    const wasHeader = prev.has(h);
    const nowHeader = next.has(h);
    if (wasHeader && !nowHeader) {
      for (const c of g.children) result.delete(c);
    } else if (!wasHeader && nowHeader) {
      for (const c of g.children) result.add(c);
    } else {
      const allChildren = g.children.every((c) => result.has(c));
      if (allChildren) result.add(h);
      else result.delete(h);
    }
  }
  return allItems.filter((item) => result.has(item));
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
