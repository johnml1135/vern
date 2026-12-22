import { FakeEngine, type RoutedWord, SpellEngine } from "@vern/engine";
import { describe, expect, it } from "vitest";
import {
  categoryOf,
  DEFAULT_SEVERITY,
  findMisspellings,
  marksOf,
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

  it("sends the ordered language set with every ask, and keeps no verdict (#180)", async () => {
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
          [
            word,
            {
              status: "incomplete" as const,
              limits: ["invalid_shape"],
              foreignLetters: [{ at: 4, letter: "x", script: "Latn" }],
            },
          ],
          ["slow", { status: "incomplete" as const, limits: ["timed_out"] }],
        ]),
      }),
    } as unknown as SpellEngine;
    const words = [{ ...w(word, 0), lang: "ta" }, w("slow", 20)];
    const out = await findMisspellings(words, () => stub);
    // On by default at the misspelled level; the time-bound word stays off.
    expect(out).toHaveLength(1);
    expect(out?.[0]).toMatchObject({
      category: "invalidShape",
      marks: [{ start: 4, end: 5, letter: "x", script: "Latn" }],
    });
    expect(DEFAULT_SEVERITY.invalidShape).toBe(DEFAULT_SEVERITY.misspelled);
    expect(messageOf(out?.[0] as never)).toBe(
      `"${word}" has a letter Tamil does not use: x (Latin).`,
    );
    expect(
      await findMisspellings(words, () => stub, {
        severity: { ...DEFAULT_SEVERITY, invalidShape: "off" },
      }),
    ).toEqual([]);
  });

  it("says a character, not a letter, of a word with no letter in it (#577)", () => {
    const finding = { word: "987654", lang: "ta", category: "invalidShape" } as never;
    expect(messageOf(finding)).toBe('"987654" has a character Tamil does not use.');
  });

  it("places PanGloss's foreignLetters in the document, in UTF-16 units from code points", () => {
    // An astral letter before the foreign one: PanGloss's code point 3 is UTF-16 unit 4.
    const word = "k\u{1d41a}t\u0436bu";
    const marks = marksOf(word, 10, {
      status: "incomplete",
      limits: ["invalid_shape"],
      foreignLetters: [{ at: 3, letter: "\u0436", script: "Cyrl" }],
    });
    expect(marks).toEqual([{ start: 14, end: 15, letter: "\u0436", script: "Cyrl" }]);
    expect(word.slice(4, 5)).toBe("\u0436");
  });

  it("places a wrong-script fix's letters, in a word with combining marks and a surrogate pair", () => {
    // NFD: e + U+0301 counts two code points, the astral letter one, so the Cyrillic \u0430 is code point 4, unit 5.
    const word = "e\u0301\u{1d41a}t\u0430";
    const fix = {
      word: "e\u0301\u{1d41a}ta",
      changes: [{ at: 4, from: "\u0430", to: "a", fromScript: "Cyrl", toScript: "Latn" }],
    };
    expect(marksOf(word, 0, { status: "wrong-script", fix })).toEqual([
      { start: 5, end: 6, letter: "\u0430", script: "Cyrl" },
    ]);
  });

  it("leaves out a letter that is not where PanGloss says, instead of drawing on another letter", () => {
    expect(
      marksOf("kitabu", 0, {
        status: "incomplete",
        foreignLetters: [{ at: 2, letter: "x", script: "Latn" }],
      }),
    ).toEqual([]);
  });

  it("gives a rejected word no marks when PanGloss names no foreign letters", async () => {
    const s = await spell(["kitabu"]);
    const out = await findMisspellings([w("kitbu", 0)], () => s);
    expect(out?.[0]?.marks).toBeUndefined();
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

describe("categoryOf", () => {
  it("draws no squiggle for `ignored` or `other-script`", () => {
    expect(categoryOf({ status: "ignored" })).toBeUndefined();
    expect(categoryOf({ status: "other-script" })).toBeUndefined();
    expect(categoryOf({ status: "misspelled" })).toBe("notRecognized");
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
        fix: {
          word: "kitabu",
          changes: [{ at: 3, from: "\u0430", to: "a", fromScript: "Cyrl", toScript: "Latn" }],
        },
      }),
    );
    expect(m).toBe('"kit\u0430bu": Cyrillic \u0430 in a Latin word.');
  });
  it("puts the script suggestion first, as PanGloss sent it, and says what it swaps", () => {
    const changes = [{ at: 3, from: "\u0430", to: "a", fromScript: "Cyrl", toScript: "Latn" }];
    const fixes = quickFixes(
      {
        kind: "ok",
        slow: false,
        outcome: {
          status: "suggestions",
          complete: true,
          suggestions: [
            { word: "kitabu", kind: "script", edits: 0, changes },
            { word: "kiabu", kind: "edit", edits: 1, changes },
          ],
        },
      },
      "kit\u0430bu",
    );
    expect(fixes).toEqual([
      { title: 'Change to "kitabu" (Cyrillic \u0430 to Latin a)', replacement: "kitabu" },
      { title: 'Change to "kiabu"', replacement: "kiabu" },
    ]);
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
          screen: "building",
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
