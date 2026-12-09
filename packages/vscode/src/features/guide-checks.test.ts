import { FakeEngine } from "@vern/engine";
import type { Entry } from "@vern/fieldworks";
import { parse } from "@vern/fwmd";
import { describe, expect, test } from "vitest";
import { formIds, guideChecksReply, runGuideChecks } from "./guide-checks.ts";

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
  const e = new FakeEngine({ analyses: { membaca }, known: [] });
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

  test("stops when the working copy is no longer current", async () => {
    const r = await runGuideChecks(DOC, {
      engine: await engine(),
      index: index(LEX),
      isCurrent: () => false,
    });
    expect(r.state).toBe("cancelled");
  });
});

describe("guideChecksReply", () => {
  const shown = { document: DOC, revision: 3, uri: "file:///a.fw.md" };
  const live =
    (version = 3, uri = "file:///a.fw.md") =>
    () => ({ uri, version });

  test("answers for the working copy and revision it was shown, with the uri", async () => {
    const e = await engine();
    const r = await guideChecksReply({ revision: 3, uri: shown.uri }, shown, live(), {
      index: index(LEX),
      engine: () => e,
    });
    expect(r).toMatchObject({ revision: 3, uri: shown.uri, checks: { state: "checked" } });
  });

  test("refuses another revision, another working copy or no preview", async () => {
    const e = await engine();
    const deps = { index: index(LEX), engine: () => e };
    expect(
      await guideChecksReply({ revision: 2, uri: shown.uri }, shown, live(), deps),
    ).toBeUndefined();
    expect(
      await guideChecksReply({ revision: 3, uri: shown.uri }, shown, live(4), deps),
    ).toBeUndefined();
    expect(
      await guideChecksReply(
        { revision: 3, uri: shown.uri },
        shown,
        live(3, "file:///b.fw.md"),
        deps,
      ),
    ).toBeUndefined();
    expect(
      await guideChecksReply({ revision: 3, uri: shown.uri }, undefined, live(), deps),
    ).toBeUndefined();
  });

  test("does not ask for the engine when the Guide has no interlinear example", async () => {
    let asked = 0;
    const plain = {
      document: parse('---\nfwmd: 1\nanalysis: "en"\nvernacular: "id"\n---\n\nText.\n'),
      revision: 3,
      uri: shown.uri,
    };
    const r = await guideChecksReply({ revision: 3, uri: shown.uri }, plain, live(), {
      index: index(LEX),
      engine: () => {
        asked++;
        return undefined;
      },
    });
    expect(asked).toBe(0);
    expect(r?.checks.state).toBe("engine-not-loaded");
  });

  test("stops mid-run when the buffer moves on while a word is being analyzed", async () => {
    const two = {
      document: parse(
        '---\nfwmd: 1\nanalysis: "en"\nvernacular: "id"\n---\n\n::: {.interlinear}\nword: [membaca membaca2]{.v}\nmorphemes: [mem-baca mem-baca]{.v}\ngloss: AV-read AV-read\n:::\n',
      ),
      revision: 3,
      uri: shown.uri,
    };
    let version = 3;
    const e = await engine();
    const seen: string[] = [];
    const moving = {
      analyze: async (w: string, o?: Parameters<typeof e.analyze>[1]) => {
        seen.push(w);
        version = 4; // the user types while the first word is parsed
        return e.analyze(w, o);
      },
    };
    const r = await guideChecksReply(
      { revision: 3, uri: shown.uri },
      two,
      () => ({ uri: shown.uri, version }),
      {
        index: index(LEX),
        engine: () => moving,
      },
    );
    expect(r).toBeUndefined();
    expect(seen).toEqual(["membaca"]);
  });
});
