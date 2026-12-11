import type { CheckVerdict, PanGlossEngine, RoutedWord } from "@vern/engine";
import { SpellEngine } from "@vern/engine";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SEVERITY } from "./spell-checker.ts";
import { SpellController, type SpellDoc, type SpellOutcome } from "./spell-controller.ts";
import { type SpellStatusFacts, spellStatusView, statusReasonOf } from "./spell-status.ts";

// #225: the status item names why a document is or is not spell checked.

const facts = (over: Partial<SpellStatusFacts> = {}): SpellStatusFacts => ({
  scheme: "file",
  languageId: "plaintext",
  enabled: true,
  hasProject: true,
  vernDocument: true,
  maxWords: 5000,
  outcome: "on",
  unrouted: undefined,
  readFailed: false,
  ...over,
});
const textOf = (f: SpellStatusFacts) => {
  const r = statusReasonOf(f);
  return r ? spellStatusView(r) : undefined;
};

interface Doc extends SpellDoc {
  text: string;
}

/** A real controller over a fake engine; `words` is what the document's read gives. */
function run(
  words: RoutedWord[],
  maxWords: number,
  opts: { ranged?: boolean; engine?: boolean } = {},
) {
  const doc: Doc = { key: "file:///a.txt", version: 1, text: "x".repeat(200) };
  const engine = {
    state: { kind: "idle" },
    check: async (w: string[]) => ({
      ok: true,
      value: w.map(() => ({ status: "accepted" }) as CheckVerdict),
    }),
  } as unknown as PanGlossEngine;
  const spell = new SpellEngine(engine);
  const c = new SpellController<Doc>({
    settings: () => ({ enabled: true, severity: DEFAULT_SEVERITY, debounceMs: 10, maxWords }),
    eligible: () => true,
    words: async (_d, _s, range) =>
      range ? words.filter((w) => w.start >= range[0] && w.end <= range[1]) : words,
    ...(opts.ranged
      ? { visible: () => [[0, 200] as [number, number]], length: () => 200, checkWholeFirst: true }
      : {}),
    spellOf: async () => (opts.engine === false ? undefined : spell),
    ignored: async () => new Set(),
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

  const outcome = async (
    words: RoutedWord[],
    max: number,
    o = {},
  ): Promise<SpellOutcome | undefined> => {
    const t = run(words, max, o);
    await vi.advanceTimersByTimeAsync(50);
    return t.c.outcomeOf(t.doc.key);
  };

  it("says on for a checked document", async () => {
    const o = await outcome([w("aa", 0)], 100);
    expect(o).toBe("on");
    expect(textOf(facts({ outcome: o }))?.text).toBe("$(check) Spell: on");
  });

  it("says partial (visible lines) for a document over the word limit", async () => {
    const many = Array.from({ length: 8 }, (_, i) => w(`w${i}`, i * 3));
    const o = await outcome(many, 3, { ranged: true });
    expect(o).toBe("partial");
    const v = textOf(facts({ outcome: o, maxWords: 3 }));
    expect(v?.text).toBe("$(eye) Spell: partial (visible lines)");
    expect(v?.tooltip).toContain("more than 3 different words");
    expect(v?.action).toEqual({ kind: "setting", id: "vern.spell.maxWords" });
  });

  it("says off, and why, for a markdown file outside the selector", () => {
    const v = textOf(facts({ vernDocument: false, languageId: "markdown", outcome: undefined }));
    expect(v?.text).toContain("Spell: off: not a vernacular document");
    expect(v?.tooltip).toContain("markdown");
    expect(v?.action).toEqual({ kind: "setting", id: "vern.analysis.documentSelector" });
  });

  it("names the language that has no grammar, or says no language is set", async () => {
    const o = await outcome([], 100);
    expect(o).toBe("no-words");
    const none = textOf(facts({ outcome: o, unrouted: { languages: ["ta"] } }));
    expect(none?.text).toBe("$(circle-slash) Spell: off: no grammar for Tamil");
    expect(none?.action).toEqual({ kind: "setting", id: "vern.grammarProjects" });
    const noLang = textOf(facts({ outcome: o, unrouted: { languages: [] } }));
    expect(noLang?.text).toContain("Spell: off: no language set");
  });

  it("says the engine is not ready when it would not load, or the read failed", async () => {
    const o = await outcome([w("aa", 0)], 100, { engine: false });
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
});
