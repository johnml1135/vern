import { describe, expect, it } from "vitest";
import { isListRefusal, WordListRefusals } from "./word-list-refusals.ts";

const path = "/w/.pangloss/word-lists.ta.toml";

function make() {
  const shown: string[] = [];
  return { shown, refusals: new WordListRefusals((message) => shown.push(message)) };
}

describe("WordListRefusals", () => {
  it("shows PanGloss's reason and the file once while the file stays refused", () => {
    const { shown, refusals } = make();
    refusals.refused(path, "/p", "one", "not a single word");
    refusals.refused(path, "/p", "one", "not a single word");
    expect(shown).toEqual([
      "Vern: PanGloss did not take .pangloss/word-lists.ta.toml, so words in it may be marked until it is corrected: not a single word",
    ]);
    refusals.refused(path, "/p", "two", "given twice");
    expect(shown).toHaveLength(1);
    expect(refusals.list()).toEqual([{ path, reason: "given twice" }]);
    refusals.taken(path, "/p");
    expect(refusals.list()).toEqual([]);
    refusals.refused(path, "/p", "three", "no");
    expect(shown).toHaveLength(2);
  });

  it("tells again when the person acts on the file, and forgets a file PanGloss then takes", () => {
    const { shown, refusals } = make();
    refusals.refused(path, "/p", "one", "no");
    refusals.refused(path, "/p", "one", "no", true);
    expect(shown).toHaveLength(2);
    expect(refusals.holds(path, "one")).toBe(true);
    expect(refusals.holds(path, "two")).toBe(false);
    refusals.taken(path, "/p");
    expect(refusals.holds(path, "one")).toBe(false);
  });

  it("counts only PanGloss refusing the list", () => {
    expect(
      ["bad_request", "request_too_large", "cancelled", "internal"].map(isListRefusal),
    ).toEqual([true, true, false, false]);
  });

  it("keeps one grammar's refusal when another takes the list (#598)", () => {
    const { shown, refusals } = make();
    refusals.refused(path, "/a", "one", "no");
    refusals.taken(path, "/b");
    expect(refusals.list()).toEqual([{ path, reason: "no" }]);
    refusals.refused(path, "/b", "one", "nor this");
    expect(refusals.list()).toEqual([
      { path, reason: "no" },
      { path, reason: "nor this" },
    ]);
    expect(shown).toHaveLength(1);
    refusals.forget("/b");
    expect(refusals.list()).toEqual([{ path, reason: "no" }]);
    refusals.taken(path, "/a");
    expect(refusals.list()).toEqual([]);
  });

  it("leaves out the grammars that are not open, and has them again when they are", () => {
    const { refusals } = make();
    refusals.refused(path, "/a", "one", "no");
    expect(refusals.list(["/b"])).toEqual([]);
    expect(refusals.list(["/a", "/b"])).toEqual([{ path, reason: "no" }]);
  });

  it("warns once when a switch brings a grammar that refuses what a hidden one refused (#602)", () => {
    const shown: string[] = [];
    let open = ["/a"];
    const refusals = new WordListRefusals((m) => shown.push(m), { open: () => open });
    refusals.refused(path, "/a", "one", "no");
    open = ["/b"];
    refusals.refused(path, "/b", "one", "no");
    refusals.refused(path, "/b", "two", "no");
    expect(shown).toHaveLength(2);
  });

  it("names the grammar in the warning and the list only when told to (#602)", () => {
    const shown: string[] = [];
    let two = false;
    const refusals = new WordListRefusals((m) => shown.push(m), {
      grammar: (_path, project) => (two ? project.slice(1) : undefined),
    });
    refusals.refused(path, "/tam", "one", "no");
    expect(shown[0]).toContain("did not take .pangloss/word-lists.ta.toml, so");
    expect(refusals.list()).toEqual([{ path, reason: "no" }]);
    two = true;
    refusals.refused(path, "/tam", "two", "no", true);
    expect(shown[1]).toContain("did not take .pangloss/word-lists.ta.toml for tam, so");
    expect(refusals.list()).toEqual([{ path, reason: "no", grammar: "tam" }]);
  });

  it("names every open grammar that refused a file, in the list and in one warning (#606)", () => {
    const shown: string[] = [];
    const refusals = new WordListRefusals((m) => shown.push(m), {
      open: () => ["/tam", "/swh"],
      grammar: (_path, project) => project.slice(1),
    });
    const release = refusals.hold(path);
    refusals.refused(path, "/swh", "one", "no");
    refusals.refused(path, "/tam", "one", "no");
    expect(shown).toEqual([]);
    release();
    expect(shown).toEqual([
      "Vern: PanGloss did not take .pangloss/word-lists.ta.toml for tam and swh, so words in it may be marked until it is corrected: no",
    ]);
    expect(refusals.list(["/tam", "/swh"])).toEqual([
      { path, reason: "no", grammar: "tam and swh" },
    ]);
    refusals.refused(path, "/swh", "two", "nor this", true);
    expect(shown[1]).toContain("for tam and swh, so");
    expect(shown[1]).toContain("corrected: tam: no; swh: nor this");
  });

  it("changes what is shown at once when a hidden grammar holds the latest refusal (#606)", () => {
    let open = ["/a", "/b"];
    const refusals = new WordListRefusals(() => {}, { open: () => open });
    let changes = 0;
    refusals.onChange(() => changes++);
    refusals.refused(path, "/a", "one", "no");
    refusals.refused(path, "/b", "one", "no");
    refusals.refused(path, "/gone", "one", "later");
    open = ["/a"];
    changes = 0;
    refusals.taken(path, "/a");
    expect(changes).toBe(1);
    expect(refusals.list(open)).toEqual([]);
  });

  const held = () => {
    const shown: string[] = [];
    const state = { open: ["/tam", "/swh"] };
    const refusals = new WordListRefusals((m) => shown.push(m), {
      open: () => state.open,
      grammar: (_path, project) => project.slice(1),
    });
    return { shown, state, refusals };
  };

  it("does not name a project removed while the warning waited (#606)", () => {
    const { shown, state, refusals } = held();
    const release = refusals.hold(path);
    // The removed one refuses first: it is the one that asked for the warning.
    refusals.refused(path, "/swh", "one", "nor this");
    refusals.refused(path, "/tam", "one", "no");
    state.open = ["/tam"];
    release();
    expect(shown).toEqual([
      "Vern: PanGloss did not take .pangloss/word-lists.ta.toml for tam, so words in it may be marked until it is corrected: no",
    ]);
  });

  it("warns once, when the last of two overlapping holds is released (#606)", () => {
    const { shown, refusals } = held();
    const first = refusals.hold(path);
    const second = refusals.hold(path);
    refusals.refused(path, "/tam", "one", "no");
    first();
    expect(shown).toEqual([]);
    refusals.refused(path, "/swh", "one", "no");
    second();
    expect(shown).toHaveLength(1);
    expect(shown[0]).toContain("for tam and swh, so");
  });

  it("tracks and updates line/column even when the toast is suppressed, and picks the first defined pair (#587)", () => {
    const shown: { message: string; path: string; location?: { line: number; column?: number } }[] =
      [];
    const refusals = new WordListRefusals(
      (message, p, location) => shown.push({ message, path: p, ...(location ? { location } : {}) }),
      {
        open: () => ["/a", "/b"],
        grammar: (_path, project) => project.slice(1),
      },
    );
    let changes = 0;
    refusals.onChange(() => changes++);
    refusals.refused(path, "/a", "one", "bad syntax", false, { line: 2, column: 8 });
    expect(shown[0]?.location).toEqual({ line: 2, column: 8 });
    expect(refusals.list(["/a", "/b"])).toEqual([
      { path, reason: "bad syntax", grammar: "a", line: 2, column: 8 },
    ]);
    // Autosave updates the location with the same reason: toast stays suppressed, list updates and notifies.
    changes = 0;
    refusals.refused(path, "/a", "two", "bad syntax", false, { line: 5, column: 3 });
    expect(shown).toHaveLength(1);
    expect(changes).toBe(1);
    expect(refusals.list(["/a", "/b"])).toEqual([
      { path, reason: "bad syntax", grammar: "a", line: 5, column: 3 },
    ]);
    // Multiple grammars refusing with the same reason: first defined pair wins.
    refusals.refused(path, "/b", "two", "bad syntax", false, { line: 9, column: 1 });
    expect(refusals.list(["/a", "/b"])).toEqual([
      { path, reason: "bad syntax", grammar: "a and b", line: 5, column: 3 },
    ]);
    // First grammar has no location: fall through to second grammar's pair.
    refusals.refused(path, "/a", "three", "bad syntax");
    expect(refusals.list(["/a", "/b"])).toEqual([
      { path, reason: "bad syntax", grammar: "a and b", line: 9, column: 1 },
    ]);
  });
});
