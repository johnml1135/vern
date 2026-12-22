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
    expect(refusals.list()).toEqual([{ path, reason: "nor this" }]);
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
});
