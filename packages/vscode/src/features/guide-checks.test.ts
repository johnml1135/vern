import { FakeEngine } from "@vern/engine";
import type { Entry } from "@vern/fieldworks";
import { parse } from "@vern/fwmd";
import { describe, expect, test } from "vitest";
import { formIds, runGuideChecks, VerdictCache } from "./guide-checks.ts";

const entry = (id: string, lex: string, allo: string[] = []): Entry =>
  ({
    id,
    headword: { id: lex },
    lexemeForm: { id: lex },
    morphType: {},
    allomorphs: allo.map((a, i) => ({ id: `${id}a${i}`, form: { id: a }, morphType: {} })),
    senses: [{ id: `${id}s`, gloss: {}, msaId: `${id}m` }],
    entryRefs: [],
  }) as Entry;

const index = (entries: Entry[]) =>
  ({
    entryIds: () => entries.map((e) => e.id),
    entry: (id: string) => entries.find((e) => e.id === id),
  }) as never;

const DOC = parse(
  '---\nfwmd: 1\nanalysis: "en"\nvernacular: "id"\n---\n\n::: {.interlinear}\nword: [membaca]{.v}\nmorphemes: [mem-baca]{.v}\ngloss: AV-read\n:::\n',
);
const LEX = [entry("e1", "-baca"), entry("e2", "meN-", ["mem-", "men-"])];

const membaca = {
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
        { form: "meⁿ", headword: "meN", gloss: "AV", entryId: "e2", formId: "e2a0", msaId: "e2m" },
        { form: "baca", headword: "baca", gloss: "read", entryId: "e1" },
      ],
    },
  ],
} as never;

const engine = async () => {
  const e = new FakeEngine({ analyses: { membaca }, entries: {}, known: [] });
  await e.loadProject("/tmp/x");
  return e;
};

describe("formIds", () => {
  test("resolves a form without markers or case to its entry, allomorph and MSA ids", () => {
    const ids = formIds(index(LEX));
    expect([...ids("mem")].sort()).toEqual(["e2", "e2a0", "e2m"]);
    expect(ids("baca").has("e1")).toBe(true);
    expect(ids("xyz").size).toBe(0);
  });
});

describe("runGuideChecks", () => {
  test("a cited allomorph agrees with the engine's underlying form of the same entry", async () => {
    const r = await runGuideChecks(DOC, { engine: await engine(), index: index(LEX) });
    expect(r.state).toBe("checked");
    expect(r.interlinears[0]?.columns[0]?.status).toBe("agrees");
    expect(r.interlinears[0]?.findings).toEqual([]);
  });

  test("without a loaded engine it says so and still checks the lexicon", async () => {
    const r = await runGuideChecks(DOC, { engine: undefined, index: index([entry("e1", "baca")]) });
    expect(r.state).toBe("engine-not-loaded");
    expect(r.interlinears[0]?.findings.map((f) => f.code)).toEqual([
      "guide.interlinear-unknown-morpheme",
    ]);
    expect((await runGuideChecks(DOC, { engine: undefined, index: undefined })).state).toBe(
      "no-project",
    );
  });

  test("keeps a verdict per grammar and word, so a second run does not parse again", async () => {
    const e = await engine();
    let calls = 0;
    const counting = {
      analyze: (w: string, o?: Parameters<typeof e.analyze>[1]) => {
        calls++;
        return e.analyze(w, o);
      },
    };
    const cache = new VerdictCache();
    const deps = { engine: counting, index: index(LEX), grammarKey: "/g1", cache };
    await runGuideChecks(DOC, deps);
    await runGuideChecks(DOC, deps);
    expect(calls).toBe(1);
    await runGuideChecks(DOC, { ...deps, grammarKey: "/g2" });
    expect(calls).toBe(2);
    cache.clear();
    await runGuideChecks(DOC, deps);
    expect(calls).toBe(3);
  });

  test("stops when the draft is no longer current", async () => {
    const r = await runGuideChecks(DOC, {
      engine: await engine(),
      index: index(LEX),
      isCurrent: () => false,
    });
    expect(r.state).toBe("cancelled");
  });
});
