/**
 * Typing hold-back (Q14a, ADR 0005 §4): hides a finding's squiggle and marks only while a word is being
 * actively edited (from an edit touching that word until the caret leaves it via space, punctuation, Enter,
 * arrowing out, or clicking elsewhere). Pure: no `vscode`.
 */

export interface LinePosition {
  readonly line: number;
  readonly character: number;
}

export interface HoldbackDocument {
  lineAt(line: number): {
    readonly text: string;
    readonly range: { readonly start: LinePosition; readonly end: LinePosition };
  };
  offsetAt(position: LinePosition): number;
  positionAt(offset: number): LinePosition;
}

export interface HoldbackChange {
  readonly rangeOffset: number;
  readonly rangeLength: number;
  readonly text: string;
}

export interface HoldbackSelection {
  readonly active: LinePosition;
  readonly isEmpty: boolean;
}

export interface HeldWord {
  readonly start: number;
  readonly end: number;
  /** Pre-edit end offset when a deletion/replacement shortened a word, so stale pre-recheck findings hide too. */
  readonly preEditEnd: number;
}

const WORD_CHAR = /[\p{L}\p{M}\p{N}]/u;
const JOINER = (cp: number) =>
  cp === 0x2d ||
  cp === 0x2010 ||
  cp === 0x2011 ||
  cp === 0x27 ||
  cp === 0x2019 ||
  cp === 0x200d ||
  cp === 0x200c;

function hasWordOrJoiner(text: string): boolean {
  for (const ch of text) {
    const cp = ch.codePointAt(0);
    if (cp !== undefined && (WORD_CHAR.test(ch) || JOINER(cp))) return true;
  }
  return false;
}

function prevCodePointStart(text: string, index: number): number {
  if (index <= 0) return 0;
  const lo = text.charCodeAt(index - 1);
  if (lo >= 0xdc00 && lo <= 0xdfff && index >= 2) {
    const hi = text.charCodeAt(index - 2);
    if (hi >= 0xd800 && hi <= 0xdbff) return index - 2;
  }
  return index - 1;
}

function nextCodePointEnd(text: string, index: number): number {
  if (index >= text.length) return text.length;
  const cp = text.codePointAt(index);
  return cp !== undefined && cp > 0xffff ? index + 2 : index + 1;
}

function isWordCodePoint(text: string, index: number): boolean {
  const cp = text.codePointAt(index);
  if (cp === undefined) return false;
  return WORD_CHAR.test(String.fromCodePoint(cp));
}

function isInternalJoinerLeft(text: string, index: number): boolean {
  const cp = text.codePointAt(index);
  if (cp === undefined || !JOINER(cp) || index === 0) return false;
  return isWordCodePoint(text, prevCodePointStart(text, index));
}

function isInternalJoinerRight(text: string, index: number): boolean {
  const cp = text.codePointAt(index);
  if (cp === undefined || !JOINER(cp)) return false;
  const next = nextCodePointEnd(text, index);
  return next < text.length && isWordCodePoint(text, next);
}

/** Finds the `[startChar, endChar)` word span touching `cursorChar` in `lineText`. */
function wordBoundsInLine(lineText: string, cursorChar: number): [number, number] | undefined {
  let start = cursorChar;
  while (start > 0) {
    const prev = prevCodePointStart(lineText, start);
    if (isWordCodePoint(lineText, prev) || isInternalJoinerLeft(lineText, prev)) start = prev;
    else break;
  }
  let end = cursorChar;
  while (end < lineText.length) {
    if (isWordCodePoint(lineText, end) || isInternalJoinerRight(lineText, end))
      end = nextCodePointEnd(lineText, end);
    else break;
  }
  if (start === end) return undefined;
  // Trim any edge joiner if cursor sat next to one that has no word char on the other side.
  while (start < end && !isWordCodePoint(lineText, start))
    start = nextCodePointEnd(lineText, start);
  while (end > start) {
    const prev = prevCodePointStart(lineText, end);
    if (isWordCodePoint(lineText, prev)) break;
    end = prev;
  }
  return start < end ? [start, end] : undefined;
}

/**
 * Tracks the single actively-edited word per open document.
 * Does not activate when moving onto a word without editing it.
 */
export class TypingHoldback {
  readonly #held = new Map<string, HeldWord>();
  /** An edit made in a Rich editor that waits for its caret: the changed spans in the new text. */
  readonly #pending = new Map<string, { spans: [number, number][]; removed: number }>();

  heldOf(docKey: string): HeldWord | undefined {
    return this.#held.get(docKey);
  }

  /**
   * Updates hold-back on a document edit. Returns `true` if the held range changed (added, moved, or cleared).
   */
  onEdit(docKey: string, doc: HoldbackDocument, changes: readonly HoldbackChange[]): boolean {
    const prev = this.#held.get(docKey);
    if (changes.length === 0) return false;
    this.#pending.delete(docKey);
    if (changes.length > 1) {
      this.#held.delete(docKey);
      return prev !== undefined;
    }
    const c = changes[0] as HoldbackChange;
    // Whitespace, newlines, or pure non-joiner punctuation typed into text ends any active word edit.
    if (c.text.length > 0 && (/\s/u.test(c.text) || !hasWordOrJoiner(c.text))) {
      this.#held.delete(docKey);
      return prev !== undefined;
    }
    const caretOffset = c.rangeOffset + c.text.length;
    const pos = doc.positionAt(caretOffset);
    const line = doc.lineAt(pos.line);
    const bounds = wordBoundsInLine(line.text, pos.character);
    if (!bounds) {
      this.#held.delete(docKey);
      return prev !== undefined;
    }
    const lineStart = doc.offsetAt(line.range.start);
    // Keep caret after a freshly typed trailing joiner (e.g. "ng'", "rata-") inside the held span
    // so the matching selection update does not drop hold-back before the next letter arrives.
    const heldEnd = lineStart + Math.max(bounds[1], c.text.length > 0 ? pos.character : bounds[1]);
    const next: HeldWord = {
      start: lineStart + bounds[0],
      end: heldEnd,
      preEditEnd: Math.max(heldEnd, c.rangeOffset + c.rangeLength),
    };
    this.#held.set(docKey, next);
    return (
      prev === undefined ||
      prev.start !== next.start ||
      prev.end !== next.end ||
      prev.preEditEnd !== next.preEditEnd
    );
  }

  /**
   * An edit made in a Rich editor. Its changes may be wider than what was typed, or several, so which word is held is
   * only known from the caret the editor reports next (`onRichSelection`).
   */
  onRichEdit(docKey: string, changes: readonly HoldbackChange[]): void {
    if (changes.length === 0) return;
    let delta = 0;
    let removed = 0;
    const spans = [...changes]
      .sort((a, b) => a.rangeOffset - b.rangeOffset)
      .map((c): [number, number] => {
        const start = c.rangeOffset + delta;
        delta += c.text.length - c.rangeLength;
        removed += c.rangeLength - c.text.length;
        return [start, start + c.text.length];
      });
    this.#pending.set(docKey, { spans, removed: Math.max(0, removed) });
  }

  /** `onSelection` for a Rich editor's caret: the first after an edit holds the word it is typing in. */
  onRichSelection(
    docKey: string,
    doc: HoldbackDocument,
    selections: readonly HoldbackSelection[],
  ): boolean {
    const edit = this.#pending.get(docKey);
    if (!edit) return this.onSelection(docKey, doc, selections);
    this.#pending.delete(docKey);
    const prev = this.#held.get(docKey);
    this.#held.delete(docKey);
    const [selection] = selections;
    if (selections.length !== 1 || !selection?.isEmpty) return prev !== undefined;
    const pos = selection.active;
    const caret = doc.offsetAt(pos);
    // A caret elsewhere means the edit was not typed there (a quick fix, another editor, a reload).
    if (!edit.spans.some(([start, end]) => start <= caret && caret <= end))
      return prev !== undefined;
    const line = doc.lineAt(pos.line);
    const bounds = wordBoundsInLine(line.text, pos.character);
    // Text put in just before a word (a space, a new line) does not edit that word.
    if (!bounds || (edit.removed === 0 && bounds[0] === pos.character)) return prev !== undefined;
    const lineStart = doc.offsetAt(line.range.start);
    const end = lineStart + Math.max(bounds[1], pos.character);
    const next = { start: lineStart + bounds[0], end, preEditEnd: end + edit.removed };
    this.#held.set(docKey, next);
    return (
      prev === undefined ||
      prev.start !== next.start ||
      prev.end !== next.end ||
      prev.preEditEnd !== next.preEditEnd
    );
  }

  /**
   * Checks whether the caret moved out of the actively-edited word. Never activates hold-back by itself.
   * Returns `true` if hold-back ended (caller should redraw immediately).
   */
  onSelection(
    docKey: string,
    doc: Pick<HoldbackDocument, "offsetAt">,
    selections: readonly HoldbackSelection[],
  ): boolean {
    const held = this.#held.get(docKey);
    if (!held) return false;
    if (selections.length !== 1 || !selections[0]?.isEmpty) {
      this.#held.delete(docKey);
      return true;
    }
    const caret = doc.offsetAt(selections[0].active);
    if (caret < held.start || caret > held.end) {
      this.#held.delete(docKey);
      return true;
    }
    return false;
  }

  /** Whether `finding` overlaps the actively-edited word for `docKey`. */
  isHeld(
    docKey: string,
    finding: { readonly start: number; readonly end: number },
    stale = false,
  ): boolean {
    const held = this.#held.get(docKey);
    if (!held) return false;
    const end = stale ? held.preEditEnd : held.end;
    return finding.start < end && finding.end > held.start;
  }

  onClose(docKey: string): void {
    this.#held.delete(docKey);
    this.#pending.delete(docKey);
  }

  clear(): void {
    this.#held.clear();
    this.#pending.clear();
  }
}
