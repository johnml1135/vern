import { describe, expect, it } from "vitest";
import type { TextChange } from "../open-documents.ts";
import type { GuideOutline } from "./guide-outline.ts";
import { adoptOutline, newGuideState, noteEdit } from "./guide-state.ts";

const at = (line: number, character = 0) => ({ line, character });
const newLine = (line: number): TextChange => ({
  start: at(line),
  end: at(line),
  text: "\n",
  offset: 0,
  length: 0,
});
const heading = (name: string, line: number): GuideOutline => ({
  symbols: [
    {
      name,
      detail: "",
      kind: "heading",
      line,
      endLine: line,
      endCharacter: 1,
      lineLength: 1,
      children: [],
    },
  ],
  folds: [],
});
const lineOf = (o: GuideOutline | undefined) => o?.symbols[0]?.line;
const keep = <T>(l: T[]): T[] => l;

describe("an outline read for an older version (#468)", () => {
  it("is carried through the edits made since, so the outline refreshes during continuous typing", () => {
    const st = newGuideState();
    st.outline = heading("old", 3);
    // Two Enter presses above the heading, while a read of version 1 was running.
    noteEdit(st, 2, [newLine(0)], keep);
    noteEdit(st, 3, [newLine(0)], keep);
    expect(lineOf(st.outline)).toBe(5);
    // The read made for version 1 sees the heading at line 3, and a heading "new" that was already there.
    const shown = adoptOutline(st, { outline: heading("new", 3), version: 1 }, 3);
    expect(shown?.symbols[0]?.name).toBe("new");
    expect(lineOf(shown)).toBe(5);
    expect(st.outlineVersion).toBe(1);
    // Edits before version 1 are no longer kept.
    expect(st.edits.map((e) => e.version)).toEqual([2, 3]);
  });

  it("a read of the current version is shown as it is", () => {
    const st = newGuideState();
    noteEdit(st, 2, [newLine(0)], keep);
    const o = heading("fresh", 4);
    expect(adoptOutline(st, { outline: o, version: 2 }, 2)).toBe(o);
    expect(st.edits).toEqual([]);
  });

  it("a read older than the outline already shown does not replace it", () => {
    const st = newGuideState();
    noteEdit(st, 2, [newLine(0)], keep);
    noteEdit(st, 3, [newLine(0)], keep);
    adoptOutline(st, { outline: heading("b", 3), version: 2 }, 3);
    const before = st.outline;
    expect(adoptOutline(st, { outline: heading("a", 3), version: 1 }, 3)).toBe(before);
    expect(st.outlineVersion).toBe(2);
  });

  it("with an edit missing between the read and now, the lines would not be this text's: the outline on screen stays", () => {
    const st = newGuideState();
    st.outline = heading("shown", 1);
    noteEdit(st, 3, [newLine(0)], keep); // version 2's edit was never seen
    expect(adoptOutline(st, { outline: heading("read", 1), version: 1 }, 3)?.symbols[0]?.name).toBe(
      "shown",
    );
  });
});
