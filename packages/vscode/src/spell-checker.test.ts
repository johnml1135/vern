import { FakeEngine, type RoutedWord, SpellEngine } from "@vern/engine";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_SEVERITY,
  findMisspellings,
  foreignLetters,
  messageOf,
  PREPARING_LABEL,
  quickFixes,
  type SpellFinding,
} from "./spell-checker.ts";

const w = (text: string, start: number, project = "/p"): RoutedWord => ({
  text,
  start,
  end: start + text.length,
  project,
});

async function spell(known: string[], suggestions?: Record<string, string[]>) {
  const e = new FakeEngine({ analyses: {}, known, ...(suggestions ? { suggestions } : {}) });
  await e.loadProject("/p");
  return new SpellEngine(e);
}

describe("findMisspellings", () => {
  it("reports each accepted occurrence with the language of its group", async () => {
    const s = await spell(["kitabu"]);
    const seen: [string, string | undefined][] = [];
    await findMisspellings(
      [{ ...w("kitabu", 0), lang: "swh" }, { ...w("kitbu", 7), lang: "swh" }, w("kitabu", 13)],
      () => s,
      { onAccepted: (word, verdict) => seen.push([word.text, verdict.language ?? word.lang]) },
    );
    expect(seen.map(([t]) => t)).toEqual(["kitabu", "kitabu"]);
    expect(seen[0]?.[1]).toBe("swh");
  });

  it("flags a word FieldWorks marks incorrect as misspelled, with the FieldWorks wording (#1113)", async () => {
    const stub = {
      verdicts: async (ws: string[]) => ({
        ok: true as const,
        value: new Map(
          ws.map((x) => [
            x,
            x === "ga"
              ? { status: "misspelled" as const, source: "fieldworks" as const, form: "written" }
              : { status: "misspelled" as const, source: "grammar" as const },
          ]),
        ),
      }),
    } as unknown as SpellEngine;
    const found = await findMisspellings([w("ga", 0), w("zq", 3)], () => stub, {});
    expect(found?.map((f) => [f.word, f.category, f.source])).toEqual([
      ["ga", "misspelled", "fieldworks"],
      ["zq", "notRecognized", undefined],
    ]);
    expect(messageOf(found?.[0] as SpellFinding)).toBe('"ga" is marked incorrect in FieldWorks.');
  });

  it("sends PanGloss the span's ordered languages, grouped on that order (#180)", async () => {
    const sent: (readonly string[] | undefined)[] = [];
    const stub = {
      verdicts: async (ws: string[], _s: unknown, languages?: readonly string[]) => {
        sent.push(languages);
        return {
          ok: true as const,
          value: new Map(ws.map((x) => [x, { status: "accepted" as const }])),
        };
      },
    } as unknown as SpellEngine;
    const span = (t: string, s: number, languages?: string[]): RoutedWord => ({
      ...w(t, s),
      lang: "swh",
      ...(languages ? { languages } : {}),
    });
    await findMisspellings(
      [
        span("a", 0, ["swh", "en"]),
        span("b", 2, ["swh", "en"]),
        span("c", 4, ["en", "swh"]),
        span("d", 6),
      ],
      () => stub,
    );
    expect(sent).toEqual([["swh", "en"], ["en", "swh"], ["swh"]]);
  });

  it("keys the verdict cache on the ordered language set (#180)", async () => {
    const seen: (readonly string[] | undefined)[] = [];
    const engine = {
      state: {
        kind: "ready",
        project: "/p",
        grammar: { cacheable: true, grammarId: "g", configHash: "h" },
      },
      check: async (ws: string[], o?: { languages?: string[] }) => {
        seen.push(o?.languages);
        return { ok: true as const, value: ws.map(() => ({ status: "accepted" as const })) };
      },
    };
    const real = new SpellEngine(engine as never);
    await real.verdicts(["x"], undefined, ["swh", "en"]);
    await real.verdicts(["x"], undefined, ["swh", "en"]);
    await real.verdicts(["x"], undefined, ["en", "swh"]);
    expect(seen).toEqual([
      ["swh", "en"],
      ["en", "swh"],
    ]);
  });

  it("returns the unaccepted words in text order with their ranges", async () => {
    const s = await spell(["kitabu"]);
    const out = await findMisspellings([w("kitabu", 0), w("kitbu", 7), w("kitbu", 13)], () => s);
    expect(out?.map((f) => [f.word, f.start, f.end, f.status])).toEqual([
      ["kitbu", 7, 12, "misspelled"],
      ["kitbu", 13, 18, "misspelled"],
    ]);
  });

  it("shows an incomplete word as incomplete, or leaves it out when set off", async () => {
    const stub = {
      verdicts: async () => ({
        ok: true as const,
        value: new Map([["slow", { status: "incomplete" as const, limits: ["timed_out"] }]]),
      }),
    } as unknown as SpellEngine;
    const some = await findMisspellings([w("slow", 0)], () => stub, {
      severity: { ...DEFAULT_SEVERITY, incomplete: "hint" },
    });
    expect(some?.[0]).toMatchObject({ status: "incomplete", limits: ["timed_out"] });
    expect(messageOf(some?.[0] as never)).toContain("timed_out");
    expect(
      await findMisspellings([w("slow", 0)], () => stub, { severity: DEFAULT_SEVERITY }),
    ).toEqual([]);
  });

  it("reports a letter outside the alphabet as its own finding, naming the letter (#219)", async () => {
    const word = "செல்x";
    const stub = {
      verdicts: async () => ({
        ok: true as const,
        value: new Map([
          [word, { status: "incomplete" as const, limits: ["invalid_shape"] }],
          ["slow", { status: "incomplete" as const, limits: ["timed_out"] }],
        ]),
      }),
    } as unknown as SpellEngine;
    const words = [{ ...w(word, 0), lang: "ta" }, w("slow", 20)];
    const out = await findMisspellings(words, () => stub);
    // On by default at the misspelled level; the time-bound word stays off.
    expect(out).toHaveLength(1);
    expect(out?.[0]).toMatchObject({ category: "invalidShape", letters: ["x"] });
    expect(DEFAULT_SEVERITY.invalidShape).toBe(DEFAULT_SEVERITY.misspelled);
    expect(messageOf(out?.[0] as never)).toBe(`"${word}" has a letter Tamil does not use: x.`);
    expect(
      await findMisspellings(words, () => stub, {
        severity: { ...DEFAULT_SEVERITY, invalidShape: "off" },
      }),
    ).toEqual([]);
  });

  it("names letters from the language's script, never from the words checked with it (#238)", () => {
    expect(foreignLetters("செல்x", "ta")).toEqual(["x"]);
    // A word wholly in the language's script names none: the alphabet is not guessed from other words.
    expect(foreignLetters("செல்", "ta")).toEqual([]);
    // A word wholly outside it names every letter.
    expect(foreignLetters("abcb", "ta")).toEqual(["a", "b", "c"]);
    // A Latin-script language cannot name an unused Latin letter, but names a foreign-script one.
    expect(foreignLetters("kitxbu", "sw")).toEqual([]);
    expect(foreignLetters("kit\u0436bu", "sw")).toEqual(["\u0436"]);
    // No language: the script most letters are in.
    expect(foreignLetters("செல்x")).toEqual(["x"]);
    // Tags whose likely script is Hans, Hant, Jpan or Kore are not Unicode scripts; they must not throw (#238 batch).
    for (const lang of ["zh", "yue", "ja", "ko"]) {
      expect(() => foreignLetters("abc", lang), lang).not.toThrow();
      expect(foreignLetters("abc", lang), lang).toEqual(["a", "b", "c"]);
    }
    expect(foreignLetters("你好x", "zh")).toEqual(["x"]);
    expect(foreignLetters("你好x", "yue")).toEqual(["x"]);
    expect(foreignLetters("ひカ字x", "ja")).toEqual(["x"]);
    expect(foreignLetters("한글x", "ko")).toEqual(["x"]);
  });

  it("skips a project whose PanGloss lacks check, and says so", async () => {
    const stub = {
      verdicts: async () => ({
        ok: false as const,
        error: { code: "unsupported_op", message: "no check" },
      }),
    } as unknown as SpellEngine;
    const seen: string[] = [];
    expect(
      await findMisspellings([w("x", 0)], () => stub, { onUnavailable: (p) => seen.push(p) }),
    ).toEqual([]);
    expect(seen).toEqual(["/p"]);
  });

  it("leaves skipped, mixed and unknown-language words alone", async () => {
    const stub = {
      verdicts: async () => ({
        ok: true as const,
        value: new Map([
          ["a", { status: "skipped" as const }],
          ["b", { status: "mixed" as const }],
          ["c", { status: "unknown-language" as const }],
        ]),
      }),
    } as unknown as SpellEngine;
    expect(await findMisspellings([w("a", 0), w("b", 2), w("c", 4)], () => stub)).toEqual([]);
  });

  it("returns undefined when cancelled and skips a project with no engine", async () => {
    const s = await spell([]);
    const ac = new AbortController();
    ac.abort();
    expect(await findMisspellings([w("x", 0)], () => s, { signal: ac.signal })).toBeUndefined();
    expect(await findMisspellings([w("x", 0)], () => undefined)).toEqual([]);
  });
});

describe("quickFixes", () => {
  it("offers one fix per suggestion", async () => {
    const s = await spell(["kitabu"], { kitbu: ["kitabu", "kibu"] });
    const fixes = quickFixes(await s.suggestions("kitbu"), "kitbu");
    expect(fixes.map((f) => f.replacement)).toEqual(["kitabu", "kibu"]);
    expect(
      quickFixes(
        {
          kind: "ok",
          outcome: {
            status: "suggestions",
            complete: true,
            suggestions: [
              { word: "kitabu", kind: "edit", edits: 1 },
              { word: "kitbu", kind: "case", edits: 0 },
            ],
          },
          slow: false,
        },
        "kitbu",
      ),
    ).toEqual([{ title: 'Change to "kitabu"', replacement: "kitabu" }]);
  });

  it("offers nothing when PanGloss lacks suggest, found nothing, or failed (the failure is logged)", () => {
    const log: string[] = [];
    expect(quickFixes({ kind: "unavailable" }, "x")).toEqual([]);
    expect(
      quickFixes(
        { kind: "ok", outcome: { status: "none", suggestions: [], complete: true }, slow: false },
        "x",
      ),
    ).toEqual([]);
    expect(
      quickFixes({ kind: "error", error: { code: "internal", message: "boom" } }, "x", (l) =>
        log.push(l),
      ),
    ).toEqual([]);
    expect(log[0]).toMatch(/boom/);
  });
});

describe("wording per category", () => {
  const f = (
    category: SpellFinding["category"],
    extra: Partial<SpellFinding> = {},
  ): SpellFinding => ({
    start: 0,
    end: 5,
    word: "kitbu",
    project: "/p",
    status: category === "incomplete" ? "incomplete" : "misspelled",
    category,
    ...extra,
  });
  it("suggests for the grammar and states for a dictionary", () => {
    expect(messageOf(f("notRecognized"))).toBe('"kitbu" is not recognized by the grammar.');
    expect(messageOf(f("misspelled"))).toBe('"kitbu" is misspelled.');
    expect(messageOf(f("incomplete", { limits: ["capped"] }))).toBe(
      'The grammar could not decide "kitbu" (capped).',
    );
  });
  it("names the scripts of a wrong-script word", () => {
    const m = messageOf(
      f("wrongScript", {
        status: "wrong-script",
        word: "kit\u0430bu",
        fix: { word: "kitabu", changes: [{ at: 3, from: "\u0430", to: "a" }] },
      }),
    );
    expect(m).toBe('"kit\u0430bu": Cyrillic \u0430 in a Latin word.');
  });
  it("labels a quick fix made in slow mode", () => {
    const out = quickFixes(
      {
        kind: "ok",
        slow: true,
        outcome: {
          status: "suggestions",
          complete: true,
          suggestions: [{ word: "kitabu", kind: "edit", edits: 1 }],
        },
      },
      "kitbu",
    );
    expect(out[0]?.title).toBe('Change to "kitabu" (slow mode: edit-1 only)');
  });
});

describe("a screen still building", () => {
  it("labels a quick fix as preparing, not as slow mode", () => {
    const out = quickFixes(
      {
        kind: "ok",
        slow: false,
        preparing: true,
        outcome: {
          status: "suggestions",
          complete: true,
          screen: "unavailable",
          suggestions: [{ word: "kitabu", kind: "edit", edits: 1 }],
        },
      },
      "kitbu",
    );
    expect(out[0]?.title).toBe(`Change to "kitabu" (${PREPARING_LABEL})`);
  });
});

describe("degraded verdicts are not silent", () => {
  it("logs a malformed wrong-script verdict and still shows the word", async () => {
    const stub = {
      verdicts: async () => ({
        ok: true as const,
        value: new Map([
          ["x", { status: "misspelled" as const, degraded: "malformed-wrong-script-fix" as const }],
        ]),
      }),
    } as unknown as SpellEngine;
    const log: string[] = [];
    const out = await findMisspellings([w("x", 0)], () => stub, { log: (l) => log.push(l) });
    expect(out).toHaveLength(1);
    expect(log[0]).toMatch(/wrong-script verdict without a usable fix/);
  });
});
