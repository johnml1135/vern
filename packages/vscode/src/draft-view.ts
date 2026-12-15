import type { IgnoredLanguage, LanguageRun } from "@vern/extract";

/**
 * The read-only view of a Word or OpenDocument draft (#405, #407, #408): a virtual text document whose uri is the
 * draft's with this scheme, one line per paragraph (the numbering of `readSource`). Vern never writes the draft.
 */
export const DRAFT_SCHEME = "vern-draft";

/** A uri of a Vern draft view. */
export const isDraftView = (uri: { scheme: string }): boolean => uri.scheme === DRAFT_SCHEME;

/** What the provider read for one view: the text shown and the languages the draft declares for ranges of it. */
export interface DraftRead {
  readonly text: string;
  readonly languageRuns: readonly LanguageRun[];
  /** The draft was not read: `text` is the reason, and there is nothing to check. */
  readonly refused?: true;
  /** Runs whose declared language contradicted the script of their text and was not followed. */
  readonly ignored?: readonly IgnoredLanguage[];
}

/** The status line for runs not followed, or undefined when there are none: "2 runs' language ignored: Tamil text marked en-US". */
export function ignoredText(ignored: readonly IgnoredLanguage[] | undefined): string | undefined {
  if (!ignored || ignored.length === 0) return undefined;
  const n = ignored.reduce((a, i) => a + i.count, 0);
  const what = ignored.map((i) => `${i.script} text marked ${i.lang}`).join(", ");
  return `${n} ${n === 1 ? "run's" : "runs'"} language ignored: ${what}`;
}

/** The latest read of each open view, by view uri: spell check asks it for the languages of the text it holds. */
export class DraftReads {
  private readonly reads = new Map<string, DraftRead>();

  set(key: string, read: DraftRead): void {
    this.reads.set(key, read);
  }

  delete(key: string): void {
    this.reads.delete(key);
  }

  /** The view's read; undefined when the view is not open (or never read). */
  get(key: string): DraftRead | undefined {
    return this.reads.get(key);
  }

  /** Whether the view holds a draft's text to check: read, and not a refusal. */
  checkable(key: string): boolean {
    const r = this.reads.get(key);
    return r !== undefined && r.refused !== true;
  }

  /** The declared languages that go with `text`; none when the view now holds other text (a read still on its way). */
  runsFor(key: string, text: string): readonly LanguageRun[] | undefined {
    const r = this.reads.get(key);
    return r !== undefined && r.text === text && r.languageRuns.length > 0
      ? r.languageRuns
      : undefined;
  }
}
