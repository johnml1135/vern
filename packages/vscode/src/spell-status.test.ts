import type { CheckVerdict, PanGlossEngine, RoutedWord } from "@vern/engine";
import { SpellEngine } from "@vern/engine";
import { stringSource } from "@vern/extract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SEVERITY } from "./spell-checker.ts";
import {
  type PreparedSpellDoc,
  SpellController,
  type SpellDoc,
  type SpellOutcome,
} from "./spell-controller.ts";
import { type SpellStatusFacts, spellStatusView, statusReasonOf } from "./spell-status.ts";

// #225: the status item names why a document is or is not spell checked.

const facts = (over: Partial<SpellStatusFacts> = {}): SpellStatusFacts => ({
  scheme: "file",
  languageId: "plaintext",
  enabled: true,
  hasProject: true,
  vernDocument: true,
  progress: undefined,
  outcome: "on",
  unrouted: undefined,
  readFailed: false,
  ...over,
});
const textOf = (f: SpellStatusFacts) => {
  const r = statusReasonOf(f);
  return r ? spellStatusView(r) : undefined;
};

it("shows no status for Vern's own files, which no document selector makes it check (vern#565)", () => {
  expect(textOf(facts({ vernData: true, vernDocument: false }))).toBeUndefined();
});

interface Doc extends SpellDoc {
  text: string;
}

/** A real controller over a fake engine; `words` is what the document's read gives. */
function run(words: RoutedWord[], opts: { engine?: boolean } = {}) {
  const doc: Doc = { key: "file:///a.txt", version: 1, text: "x".repeat(200) };
  const engine = {
    state: { kind: "idle" },
    check: async (w: string[]) => ({
      ok: true,
      value: w.map(() => ({ status: "accepted" }) as CheckVerdict),
    }),
  } as unknown as PanGlossEngine;
  const spell = new SpellEngine(engine);
  const source = stringSource(doc.text);
  const prepared: PreparedSpellDoc = {
    source,
    outline: {
      format: { kind: "plain" },
      length: doc.text.length,
      blocks: [{ start: 0, end: doc.text.length, key: "b0", definitions: [], openDivs: [] }],
      frontMatterEnd: 0,
      indexAt: (o) => (o >= 0 && o <= doc.text.length ? 0 : -1),
    },
    headText: "",
    routingKey: "test",
    caretBlocks: [0],
    visibleBlocks: [0],
    hasEditors: true,
    isActive: true,
    readBlockWords: async () => ({
      ok: true,
      value: {
        words,
        unrouted: { unrouted: 0, unroutedLanguages: [], noLanguageWords: 0, dictionaryTags: [] },
      },
    }),
  };
  const c = new SpellController<Doc>({
    settings: () => ({ enabled: true, severity: DEFAULT_SEVERITY, debounceMs: 10 }),
    eligible: () => true,
    prepare: async () => prepared,
    spellOf: async () => (opts.engine === false ? undefined : spell),
    publish: () => {},
    clear: () => {},
    log: () => {},
  });
  c.schedule(doc);
  return { c, doc };
}

const w = (text: string, start: number): RoutedWord => ({
  text,
  start,
  end: start + text.length,
  project: "/p",
  lang: "ta",
});

describe("the per-document spell status item (#225)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const outcome = async (words: RoutedWord[], o = {}): Promise<SpellOutcome | undefined> => {
    const t = run(words, o);
    await vi.advanceTimersByTimeAsync(50);
    return t.c.outcomeOf(t.doc.key);
  };

  it("says on for a checked document", async () => {
    const o = await outcome([w("\u0b85\u0b85", 0)]);
    expect(o).toBe("on");
    expect(textOf(facts({ outcome: o }))?.text).toBe("$(check) Spell: on");
  });

  it("says how far a long document is, then on; there is no partial state", () => {
    const v = textOf(facts({ outcome: "on", progress: { done: 120, total: 450 } }));
    expect(v?.text).toBe("$(sync~spin) Spell: checking 120 of about 450 words");
    expect(textOf(facts({ outcome: "on" }))?.text).toBe("$(check) Spell: on");
  });

  it("does not claim every word was checked when some text had no grammar (#238)", () => {
    const some = textOf(facts({ outcome: "on", unrouted: { languages: ["ta"] } }));
    expect(some?.text).toBe("$(check) Spell: on (some text skipped: no grammar for Tamil)");
    expect(some?.tooltip).not.toContain("every word");
    const noLang = textOf(facts({ outcome: "on", unrouted: { languages: [] } }));
    expect(noLang?.text).toBe("$(check) Spell: on (some text skipped: no language)");
  });

  it("names unmarked text and text with no grammar, with the amount, alone and together (#316)", () => {
    const only = textOf(
      facts({ outcome: "on", unrouted: { languages: [], noLanguageWords: 340 } }),
    );
    expect(only?.text).toBe(
      "$(check) Spell: on (some text skipped: 340 words with no language marked)",
    );
    expect(only?.tooltip).toContain("Not checked: 340 words with no language marked.");
    const grammar = textOf(facts({ outcome: "on", unrouted: { languages: ["ar"] } }));
    expect(grammar?.text).toBe("$(check) Spell: on (some text skipped: no grammar for Arabic)");
    const both = textOf(
      facts({ outcome: "on", unrouted: { languages: ["ar"], noLanguageWords: 340 } }),
    );
    expect(both?.text).toBe(
      "$(check) Spell: on (some text skipped: 340 words with no language marked, no grammar for Arabic)",
    );
    expect(both?.tooltip).toContain(
      "Not checked: 340 words with no language marked, no grammar for Arabic.",
    );
    const windowed = textOf(
      facts({
        outcome: "on",
        window: { found: 120, marked: 50 },
        unrouted: { languages: ["ar"], noLanguageWords: 340 },
      }),
    );
    expect(windowed?.text).toBe(
      "$(check) Spell: 120 words not recognized (some text skipped: 340 words with no language marked, no grammar for Arabic)",
    );
    expect(windowed?.tooltip).toContain("Not checked: 340 words with no language marked");
  });

  it("says the true total when VS Code is given only a window of the findings (#283)", () => {
    const v = textOf(facts({ outcome: "on", window: { found: 44_734, marked: 2000 } }));
    expect(v?.text).toBe("$(check) Spell: 44,734 words not recognized");
    expect(v?.tooltip).toContain("44,734");
    expect(v?.tooltip).toContain("2,000 nearest");
    expect(v?.action).toEqual({ kind: "command", id: "vern.spell.nextMisspelling" });
    const some = textOf(
      facts({
        outcome: "on",
        window: { found: 5000, marked: 2000 },
        unrouted: { languages: ["ta"] },
      }),
    );
    expect(some?.text).toBe(
      "$(check) Spell: 5,000 words not recognized (some text skipped: no grammar for Tamil)",
    );
    // Every finding is marked: nothing to explain, the item is as before.
    expect(textOf(facts({ outcome: "on", window: { found: 40, marked: 40 } }))?.text).toBe(
      "$(check) Spell: on",
    );
    // A run still going says how far it is, not the total so far.
    expect(
      textOf(
        facts({
          outcome: "on",
          progress: { done: 1, total: 9 },
          window: { found: 44_734, marked: 2000 },
        }),
      )?.text,
    ).toContain("checking");
  });

  it("says off, and why, for a markdown file outside the selector", () => {
    const v = textOf(facts({ vernDocument: false, languageId: "markdown", outcome: undefined }));
    expect(v?.text).toContain("Spell: off: not a vernacular document");
    expect(v?.tooltip).toContain("markdown");
    expect(v?.action).toEqual({ kind: "setting", id: "vern.analysis.documentSelector" });
  });

  it("names the language that has no grammar, or says no language is set", async () => {
    const o = await outcome([]);
    expect(o).toBe("no-words");
    const none = textOf(facts({ outcome: o, unrouted: { languages: ["ta"] } }));
    expect(none?.text).toBe("$(circle-slash) Spell: off: no grammar for Tamil");
    expect(none?.action).toEqual({ kind: "command", id: "vern.addProject" });
    expect(none?.tooltip).not.toContain("vern.");
    const noLang = textOf(facts({ outcome: o, unrouted: { languages: [] } }));
    expect(noLang?.text).toContain("Spell: off: no language set");
  });

  it("says the engine is not ready when it would not load, or the read failed", async () => {
    const o = await outcome([w("\u0b85\u0b85", 0)], { engine: false });
    expect(o).toBe("engine-unavailable");
    expect(textOf(facts({ outcome: o }))?.text).toContain("Spell: off: the engine is not ready");
    expect(textOf(facts({ outcome: "no-words", readFailed: true }))?.text).toContain(
      "engine is not ready",
    );
  });

  it("says why when spell checking is off, no project is open, and gives no item for other schemes", () => {
    expect(textOf(facts({ enabled: false }))?.text).toContain("turned off in settings");
    expect(textOf(facts({ hasProject: false }))?.text).toContain("no project open");
    expect(textOf(facts({ scheme: "output" }))).toBeUndefined();
  });

  it("shows visible lines only for large files (> 20 MB / > 300k lines) with checkWholeFile command", () => {
    const v = textOf(facts({ outcome: "on", visibleOnly: true }));
    expect(v?.text).toBe("$(check) Spell: visible lines only");
    expect(v?.tooltip).toContain("very large");
    expect(v?.action).toEqual({ kind: "command", id: "vern.spell.checkWholeFile" });
  });
});
