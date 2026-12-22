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

  it("keeps hold-back across apostrophes, typed hyphens, and ZWJ/ZWNJ joiners", () => {
    const hb = new TypingHoldback();
    // Swahili-style apostrophe ng'ombe (incremental typing + curly apostrophe).
    const doc = new SimpleDoc("ng");
    expect(hb.onEdit(key, doc, [{ rangeOffset: 1, rangeLength: 0, text: "g" }])).toBe(true);
    expect(hb.heldOf(key)).toEqual({ start: 0, end: 2, preEditEnd: 2 });

    doc.text = "ng'";
    expect(hb.onEdit(key, doc, [{ rangeOffset: 2, rangeLength: 0, text: "'" }])).toBe(true);
    expect(hb.heldOf(key)).toEqual({ start: 0, end: 3, preEditEnd: 3 });
    expect(hb.onSelection(key, doc, [{ active: { line: 0, character: 3 }, isEmpty: true }])).toBe(
      false,
    );

    doc.text = "ng'ombe";
    expect(hb.onEdit(key, doc, [{ rangeOffset: 3, rangeLength: 0, text: "ombe" }])).toBe(true);
    expect(hb.heldOf(key)).toEqual({ start: 0, end: 7, preEditEnd: 7 });

    // Curly apostrophe stops hold-back only on double joiners or after whitespace.
    doc.text = "ng\u2019ombe";
    expect(hb.onEdit(key, doc, [{ rangeOffset: 2, rangeLength: 1, text: "\u2019" }])).toBe(false);
    expect(hb.heldOf(key)).toEqual({ start: 0, end: 7, preEditEnd: 7 });

    // Reduplicated hyphenated word: rata -> rata- -> rata-rata, while "--" or " -" clears.
    doc.text = "rata";
    expect(hb.onEdit(key, doc, [{ rangeOffset: 0, rangeLength: 7, text: "rata" }])).toBe(true);
    doc.text = "rata-";
    expect(hb.onEdit(key, doc, [{ rangeOffset: 4, rangeLength: 0, text: "-" }])).toBe(true);
    expect(hb.heldOf(key)).toEqual({ start: 0, end: 5, preEditEnd: 5 });
    expect(hb.onSelection(key, doc, [{ active: { line: 0, character: 5 }, isEmpty: true }])).toBe(
      false,
    );
    doc.text = "rata-rata";
    expect(hb.onEdit(key, doc, [{ rangeOffset: 5, rangeLength: 0, text: "rata" }])).toBe(true);
    expect(hb.heldOf(key)).toEqual({ start: 0, end: 9, preEditEnd: 9 });

    doc.text = "rata--";
    expect(hb.onEdit(key, doc, [{ rangeOffset: 5, rangeLength: 4, text: "-" }])).toBe(true);
    expect(hb.heldOf(key)).toBeUndefined();

    // Tamil with ZWJ and Devanagari with ZWNJ.
    const tamil = "\u0B95\u0BCD\u200D\u0BB7";
    doc.text = "\u0B95\u0BCD";
    expect(hb.onEdit(key, doc, [{ rangeOffset: 0, rangeLength: 6, text: "\u0B95\u0BCD" }])).toBe(
      true,
    );
    doc.text = "\u0B95\u0BCD\u200D";
    expect(hb.onEdit(key, doc, [{ rangeOffset: 2, rangeLength: 0, text: "\u200D" }])).toBe(true);
    expect(hb.heldOf(key)).toEqual({ start: 0, end: 3, preEditEnd: 3 });
    doc.text = tamil;
    expect(hb.onEdit(key, doc, [{ rangeOffset: 3, rangeLength: 0, text: "\u0BB7" }])).toBe(true);
    expect(hb.heldOf(key)).toEqual({ start: 0, end: tamil.length, preEditEnd: tamil.length });

    const devanagari = "\u0915\u094D\u200C\u0937";
    doc.text = "\u0915\u094D\u200C";
    expect(
      hb.onEdit(key, doc, [
        { rangeOffset: 0, rangeLength: tamil.length, text: "\u0915\u094D\u200C" },
      ]),
    ).toBe(true);
    doc.text = devanagari;
    expect(hb.onEdit(key, doc, [{ rangeOffset: 3, rangeLength: 0, text: "\u0937" }])).toBe(true);
    expect(hb.heldOf(key)).toEqual({
      start: 0,
      end: devanagari.length,
      preEditEnd: devanagari.length,
    });

    // Leading joiner after whitespace clears hold-back.
    doc.text = `${devanagari} -`;
    expect(
      hb.onEdit(key, doc, [{ rangeOffset: devanagari.length + 1, rangeLength: 0, text: "-" }]),
    ).toBe(true);
    expect(hb.heldOf(key)).toBeUndefined();
  });
});

// A Rich editor's change can be wider than what was typed, or several: the caret it reports next says which word (#569).
describe("TypingHoldback in a Rich editor (#569)", () => {
  const key = "file:///doc.fw.md";
  const at = (character: number, line = 0) => [{ active: { line, character }, isEmpty: true }];

  it("holds the word at the reported caret, not at the end of a wide change", () => {
    const hb = new TypingHoldback();
    const doc = new SimpleDoc("alpha betax gamma");
    // "x" typed after "beta", reported as the whole paragraph replaced.
    hb.onRichEdit(key, [{ rangeOffset: 0, rangeLength: 16, text: doc.text }]);
    expect(hb.heldOf(key)).toBeUndefined();
    expect(hb.onRichSelection(key, doc, at(11))).toBe(true);
    expect(hb.heldOf(key)).toEqual({ start: 6, end: 11, preEditEnd: 11 });
    // Leaving the word releases it, as in a text editor.
    expect(hb.onRichSelection(key, doc, at(2))).toBe(true);
    expect(hb.heldOf(key)).toBeUndefined();
  });

  it("finds the caret among several changes", () => {
    const hb = new TypingHoldback();
    const doc = new SimpleDoc("*alpha* betax");
    hb.onRichEdit(key, [
      { rangeOffset: 11, rangeLength: 0, text: "x" },
      { rangeOffset: 5, rangeLength: 0, text: "*" },
      { rangeOffset: 0, rangeLength: 0, text: "*" },
    ]);
    hb.onRichSelection(key, doc, at(13));
    expect(hb.heldOf(key)).toEqual({ start: 8, end: 13, preEditEnd: 13 });
  });

  it("releases on a space typed before the next word", () => {
    const hb = new TypingHoldback();
    const doc = new SimpleDoc("alpha beta");
    hb.onRichEdit(key, [{ rangeOffset: 5, rangeLength: 0, text: " " }]);
    hb.onRichSelection(key, doc, at(6));
    expect(hb.heldOf(key)).toBeUndefined();
  });

  it("holds nothing when the edit was made away from the caret", () => {
    const hb = new TypingHoldback();
    const doc = new SimpleDoc("alpha beta");
    hb.onRichEdit(key, [{ rangeOffset: 0, rangeLength: 3, text: "alpha" }]);
    hb.onRichSelection(key, doc, at(10));
    expect(hb.heldOf(key)).toBeUndefined();
  });
});
