import { FakeEngine, type RoutedWord, SpellEngine } from "@vern/engine";
import { describe, expect, it } from "vitest";
import { findMisspellings, messageOf, NO_SUGGEST, quickFixes } from "./spell-checker.ts";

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
      checkAvailable: true,
      verdicts: async () => ({
        ok: true as const,
        value: new Map([["slow", { status: "incomplete" as const, limits: ["timed_out"] }]]),
      }),
    } as unknown as SpellEngine;
    const some = await findMisspellings([w("slow", 0)], () => stub);
    expect(some?.[0]).toMatchObject({ status: "incomplete", limits: ["timed_out"] });
    expect(messageOf(some?.[0] as never)).toContain("timed_out");
    expect(await findMisspellings([w("slow", 0)], () => stub, { incomplete: "off" })).toEqual([]);
  });

  it("skips a project whose PanGloss lacks check, and says so", async () => {
    const stub = { checkAvailable: false } as unknown as SpellEngine;
    const seen: string[] = [];
    expect(
      await findMisspellings([w("x", 0)], () => stub, { onUnavailable: (p) => seen.push(p) }),
    ).toEqual([]);
    expect(seen).toEqual(["/p"]);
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
        },
        "kitbu",
      ),
    ).toEqual([{ title: 'Change to "kitabu"', replacement: "kitabu" }]);
  });

  it("says why there is no fix when PanGloss lacks suggest", () => {
    expect(quickFixes({ kind: "unavailable" }, "x")).toEqual([
      { title: NO_SUGGEST, disabled: NO_SUGGEST },
    ]);
    expect(NO_SUGGEST).toBe("No suggestions available (PanGloss lacks suggest)");
  });

  it("explains an empty answer and an error", () => {
    expect(
      quickFixes(
        { kind: "ok", outcome: { status: "none", suggestions: [], complete: true } },
        "x",
      )[0]?.disabled,
    ).toMatch(/No suggestions found/);
    expect(
      quickFixes({ kind: "error", error: { code: "internal", message: "boom" } }, "x")[0]?.disabled,
    ).toMatch(/boom/);
  });
});
