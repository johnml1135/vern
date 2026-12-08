import { FakeEngine } from "@vern/engine";
import type { Entry } from "@vern/fieldworks";
import { parse } from "@vern/fwmd";
import { describe, expect, test } from "vitest";
import { lexiconForms, runGuideChecks } from "./guide-checks.ts";

const entry = (id: string, lex: string, allo: string[] = []): Entry =>
  ({
    id,
    headword: { id: lex },
    lexemeForm: { id: lex },
    morphType: {},
    allomorphs: allo.map((a, i) => ({ id: `${id}a${i}`, form: { id: a }, morphType: {} })),
    senses: [],
    entryRefs: [],
  }) as Entry;

const index = (entries: Entry[]) => ({
  entryIds: () => entries.map((e) => e.id),
  entry: (id: string) => entries.find((e) => e.id === id),
});

const DOC = parse(
  '---\nfwmd: 1\nanalysis: "en"\nvernacular: "id"\n---\n\n::: {.interlinear}\nword: [membaca]{.v}\nmorphemes: [mem-baca]{.v}\ngloss: AV-read\n:::\n',
);

describe("lexiconForms", () => {
  test("matches lexeme forms, headwords and allomorphs without markers or case", () => {
    const known = lexiconForms(
      index([entry("1", "-Baca"), entry("2", "meN-", ["mem-", "men-"])]) as never,
    );
    expect(known("baca")).toBe(true);
    expect(known("mem")).toBe(true);
    expect(known("xyz")).toBe(false);
  });
});

describe("runGuideChecks", () => {
  test("combines the lexicon and the engine, and compares engine morphs", async () => {
    const engine = new FakeEngine({
      analyses: {
        membaca: {
          word: "membaca",
          detail: "full",
          status: "ok",
          capped: false,
          guessed: false,
          workSteps: 0,
          elapsedMs: 0,
          analyses: [
            {
              id: "a",
              index: 0,
              surface: "membaca",
              guessed: false,
              morphs: [
                { form: "meⁿ", headword: "meN", gloss: "AV" },
                { form: "baca", headword: "baca", gloss: "read" },
              ],
            },
          ],
        } as never,
      },
      entries: {},
      known: [],
    });
    await engine.loadProject("/tmp/x");
    const r = await runGuideChecks(
      DOC,
      engine,
      index([entry("1", "baca"), entry("2", "meN-", ["mem-"])]) as never,
    );
    expect(r.state).toBe("checked");
    // The example cites the surface allomorph "mem"; the engine reports the underlying "meⁿ".
    expect(r.interlinears[0]?.columns[0]?.status).toBe("morphemes-differ");
    expect(r.interlinears[0]?.columns[0]?.engine[0]?.morphemes).toEqual(["meⁿ", "baca"]);
    expect(r.interlinears[0]?.findings.map((f) => f.code)).toEqual([
      "guide.example-analysis-changed",
    ]);
  });

  test("without an engine reports no-engine and still checks the lexicon", async () => {
    const r = await runGuideChecks(DOC, undefined, index([entry("1", "baca")]) as never);
    expect(r.state).toBe("no-engine");
    expect(r.interlinears[0]?.findings.map((f) => f.code)).toContain(
      "guide.interlinear-unknown-morpheme",
    );
  });
});
