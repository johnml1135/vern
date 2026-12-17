import { describe, expect, it } from "vitest";
import { type HoldbackDocument, TypingHoldback } from "./typing-holdback.ts";

class SimpleDoc implements HoldbackDocument {
  text: string;
  constructor(text: string) {
    this.text = text;
  }
  private starts(): number[] {
    const s = [0];
    for (let i = 0; i < this.text.length; i++) {
      if (this.text[i] === "\n") s.push(i + 1);
    }
    return s;
  }
  lineAt(line: number) {
    const s = this.starts();
    const start = s[line] ?? this.text.length;
    const next = line + 1 < s.length ? (s[line + 1] as number) - 1 : this.text.length;
    return {
      text: this.text.slice(start, next),
      range: {
        start: { line, character: 0 },
        end: { line, character: next - start },
      },
    };
  }
  offsetAt(p: { line: number; character: number }): number {
    const s = this.starts();
    return Math.min(this.text.length, (s[p.line] ?? 0) + p.character);
  }
  positionAt(offset: number): { line: number; character: number } {
    const s = this.starts();
    let line = 0;
    for (let i = 1; i < s.length; i++) {
      if ((s[i] as number) <= offset) line = i;
      else break;
    }
    return { line, character: offset - (s[line] as number) };
  }
}

describe("TypingHoldback (Q14a)", () => {
  const key = "file:///doc.txt";

  it("activates on word edit and stays active while caret remains inside [wordStart, wordEnd]", () => {
    const hb = new TypingHoldback();
    const doc = new SimpleDoc("k");
    expect(hb.onEdit(key, doc, [{ rangeOffset: 0, rangeLength: 0, text: "k" }])).toBe(true);
    expect(hb.heldOf(key)).toEqual({ start: 0, end: 1, preEditEnd: 1 });

    doc.text = "kitbu";
    expect(hb.onEdit(key, doc, [{ rangeOffset: 1, rangeLength: 0, text: "itbu" }])).toBe(true);
    expect(hb.heldOf(key)).toEqual({ start: 0, end: 5, preEditEnd: 5 });
    expect(hb.isHeld(key, { start: 0, end: 5 })).toBe(true);

    // Arrowing within the word keeps hold-back active.
    expect(hb.onSelection(key, doc, [{ active: { line: 0, character: 2 }, isEmpty: true }])).toBe(
      false,
    );
    expect(hb.isHeld(key, { start: 0, end: 5 })).toBe(true);
  });

  it("ends immediately on typing space, punctuation, Enter, arrowing out, or clicking elsewhere", () => {
    const hb = new TypingHoldback();
    const doc = new SimpleDoc("kitbu next");
    hb.onEdit(key, doc, [{ rangeOffset: 4, rangeLength: 0, text: "u" }]);
    expect(hb.isHeld(key, { start: 0, end: 5 })).toBe(true);

    // Arrowing past end ends hold-back and returns true (redraw needed).
    expect(hb.onSelection(key, doc, [{ active: { line: 0, character: 6 }, isEmpty: true }])).toBe(
      true,
    );
    expect(hb.heldOf(key)).toBeUndefined();

    // Typing space after a word ends hold-back.
    hb.onEdit(key, doc, [{ rangeOffset: 5, rangeLength: 0, text: "" }]);
    doc.text = "kitbu  next";
    expect(hb.onEdit(key, doc, [{ rangeOffset: 5, rangeLength: 0, text: " " }])).toBe(true);
    expect(hb.heldOf(key)).toBeUndefined();

    // Typing punctuation ends hold-back.
    doc.text = "kitbu";
    hb.onEdit(key, doc, [{ rangeOffset: 4, rangeLength: 0, text: "u" }]);
    doc.text = "kitbu.";
    expect(hb.onEdit(key, doc, [{ rangeOffset: 5, rangeLength: 0, text: "." }])).toBe(true);
    expect(hb.heldOf(key)).toBeUndefined();

    // Pressing Enter ends hold-back.
    doc.text = "kitbu";
    hb.onEdit(key, doc, [{ rangeOffset: 4, rangeLength: 0, text: "u" }]);
    doc.text = "kitbu\n";
    expect(hb.onEdit(key, doc, [{ rangeOffset: 5, rangeLength: 0, text: "\n" }])).toBe(true);
    expect(hb.heldOf(key)).toBeUndefined();
  });

  it("ignores pure whitespace or punctuation edits outside words", () => {
    const hb = new TypingHoldback();
    const doc = new SimpleDoc("bad   ok");
    expect(hb.onEdit(key, doc, [{ rangeOffset: 4, rangeLength: 0, text: " " }])).toBe(false);
    expect(hb.heldOf(key)).toBeUndefined();
    expect(hb.onEdit(key, doc, [{ rangeOffset: 4, rangeLength: 0, text: "," }])).toBe(false);
    expect(hb.heldOf(key)).toBeUndefined();
  });

  it("never activates when clicking or arrowing onto an existing misspelling without editing", () => {
    const hb = new TypingHoldback();
    const doc = new SimpleDoc("bad ok");
    expect(hb.onSelection(key, doc, [{ active: { line: 0, character: 1 }, isEmpty: true }])).toBe(
      false,
    );
    expect(hb.heldOf(key)).toBeUndefined();
    expect(hb.isHeld(key, { start: 0, end: 3 })).toBe(false);
  });

  it("handles backspace inside a word, full word deletion, astral characters, and close", () => {
    const hb = new TypingHoldback();
    const doc = new SimpleDoc("kitbu");
    // Backspace deletes 'u' -> "kitb", preEditEnd=5 hides stale [0, 5) finding too.
    doc.text = "kitb";
    expect(hb.onEdit(key, doc, [{ rangeOffset: 4, rangeLength: 1, text: "" }])).toBe(true);
    expect(hb.heldOf(key)).toEqual({ start: 0, end: 4, preEditEnd: 5 });
    expect(hb.isHeld(key, { start: 0, end: 5 }, true)).toBe(true);

    // Deleting the entire word clears hold-back.
    doc.text = "";
    expect(hb.onEdit(key, doc, [{ rangeOffset: 0, rangeLength: 4, text: "" }])).toBe(true);
    expect(hb.heldOf(key)).toBeUndefined();

    // Astral letter word.
    const astral = "k\u{1d41a}t";
    doc.text = astral;
    expect(hb.onEdit(key, doc, [{ rangeOffset: 1, rangeLength: 0, text: "\u{1d41a}" }])).toBe(true);
    expect(hb.heldOf(key)).toEqual({ start: 0, end: astral.length, preEditEnd: astral.length });

    hb.onClose(key);
    expect(hb.heldOf(key)).toBeUndefined();
  });
});
