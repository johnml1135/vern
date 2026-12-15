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
  '---\nfwmd: 1\nanalysis: "en"\nvernacular: "id"\n---\n\n```{.gloss}\n\\tx  membaca\n\\mb  mem-baca\n\\ge  AV-read\n```\n',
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

/** A scope that is never cancelled: the checks need one, these tests do not cancel. */
const NEVER = new AbortController().signal;
const P = "/cache/ind.fwdata";
type Eng = Pick<FakeEngine, "analyze">;
/** One project (Indonesian) open, with this engine loaded (or not) and this index. */
const one = (e: Eng | undefined, ix: ReturnType<typeof index> | undefined) => ({
  catalog: [{ project: P, vernacular: ["id"] }],
  defaultProject: P,
  loadedEngine: () => e,
  signal: NEVER,
  indexOf: () => ix,
});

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
    const r = await runGuideChecks(DOC, one(await engine(), index(LEX)));
    expect(r.state).toBe("checked");
    expect(r.interlinears[0]?.columns[0]?.status).toBe("agrees");
    expect(r.interlinears[0]?.findings).toEqual([]);
  });

  test("without a loaded engine it says so and still checks the lexicon", async () => {
    const r = await runGuideChecks(DOC, one(undefined, index([entry("e1", "baca")])));
    expect(r.state).toBe("engine-not-loaded");
    expect(r.interlinears[0]?.findings.map((f) => f.code)).toEqual([
      "guide.interlinear-unknown-morpheme",
    ]);
    expect((await runGuideChecks(DOC, { ...one(undefined, undefined), catalog: [] })).state).toBe(
      "no-project",
    );
  });

  test("stops when the working copy is no longer current", async () => {
    const r = await runGuideChecks(DOC, {
      ...one(await engine(), index(LEX)),
      isCurrent: () => false,
    });
    expect(r.state).toBe("cancelled");
  });
});

describe("runGuideChecks signal", () => {
  test("the signal reaches every engine call, so an abort cancels the request", async () => {
    const seen: (AbortSignal | undefined)[] = [];
    const real = await engine();
    const spy = {
      analyze: (w: string, o?: { signal?: AbortSignal }) => {
        seen.push(o?.signal);
        return real.analyze(w, o);
      },
    };
    const c = new AbortController();
    const r = await runGuideChecks(DOC, { ...one(spy as never, index(LEX)), signal: c.signal });
    expect(r.state).toBe("checked");
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((s) => s === c.signal)).toBe(true);
  });
});

describe("guideChecksReply", () => {
  const shown = { document: DOC, revision: 3, uri: "file:///a.fw.md" };
  const live =
    (version = 3, uri = "file:///a.fw.md") =>
    () => ({ uri, version });

  test("answers for the working copy and revision it was shown, with the uri", async () => {
    const e = await engine();
    const r = await guideChecksReply(
      { revision: 3, uri: shown.uri },
      shown,
      live(),
      one(e, index(LEX)),
    );
    expect(r).toMatchObject({ revision: 3, uri: shown.uri, checks: { state: "checked" } });
  });

  test("refuses another revision, another working copy or no preview", async () => {
    const e = await engine();
    const deps = one(e, index(LEX));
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

  test("does not ask for an engine when the Guide has no interlinear example", async () => {
    let asked = 0;
    const plain = {
      document: parse('---\nfwmd: 1\nanalysis: "en"\nvernacular: "id"\n---\n\nText.\n'),
      revision: 3,
      uri: shown.uri,
    };
    const r = await guideChecksReply({ revision: 3, uri: shown.uri }, plain, live(), {
      ...one(undefined, index(LEX)),
      loadedEngine: () => {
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
        '---\nfwmd: 1\nanalysis: "en"\nvernacular: "id"\n---\n\n```{.gloss}\n\\tx  membaca membaca2\n\\mb  mem-baca mem-baca\n\\ge  AV-read AV-read\n```\n',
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
      one(moving, index(LEX)),
    );
    expect(r).toBeUndefined();
    expect(seen).toEqual(["membaca"]);
  });
});

describe("an example is checked against the project for its language (#95)", () => {
  const IND = "/cache/ind.fwdata";
  const SWH = "/cache/swh.fwdata";
  const two = (asked: string[], loaded: string[] = [IND, SWH]) => {
    const engines = new Map<string, Eng>();
    for (const p of [IND, SWH])
      engines.set(p, {
        analyze: async (w, o) => {
          asked.push(`${p}:${w}`);
          return (await engine()).analyze(w, o);
        },
      });
    return {
      catalog: [
        { project: IND, vernacular: ["id"] },
        { project: SWH, vernacular: ["swh"] },
      ],
      defaultProject: IND,
      loadedEngine: (p: string) => (loaded.includes(p) ? engines.get(p) : undefined),
      signal: NEVER,
      indexOf: (p: string) => (p === IND ? index(LEX) : index([])),
    };
  };
  const example = (lang: string) =>
    parse(
      `---\nfwmd: 1\nanalysis: "en"\nvernacular: "${lang}"\n---\n\n\`\`\`{.gloss}\n\\tx  membaca\n\\mb  mem-baca\n\\ge  AV-read\n\`\`\`\n`,
    );

  test("an Indonesian example goes to the Indonesian project and a Swahili one to the Swahili project", async () => {
    const asked: string[] = [];
    const deps = two(asked);
    const id = await runGuideChecks(example("id"), deps);
    const sw = await runGuideChecks(example("swh"), deps);
    expect(asked).toEqual([`${IND}:membaca`, `${SWH}:membaca`]);
    expect(id.interlinears[0]?.columns[0]?.status).toBe("agrees");
    // The Swahili project's lexicon has none of the cited morphemes.
    expect(sw.interlinears[0]?.findings.map((f) => f.code)).toContain(
      "guide.interlinear-unknown-morpheme",
    );
  });

  test("an example in a language no project has is not parsed by the open project", async () => {
    const asked: string[] = [];
    const r = await runGuideChecks(example("fr"), two(asked));
    expect(asked).toEqual([]);
    expect(r.state).toBe("no-grammar");
    expect(r.interlinears[0]?.columns[0]?.reason).toMatch(/no Vern project/);
  });

  test("a project whose engine is not loaded is reported, never started", async () => {
    const asked: string[] = [];
    const r = await runGuideChecks(example("swh"), two(asked, [IND]));
    expect(asked).toEqual([]);
    expect(r.state).toBe("engine-not-loaded");
  });

  test("one Guide with both languages checks each example under its own project, not sharing a word", async () => {
    const asked: string[] = [];
    const both = parse(
      '---\nfwmd: 1\nanalysis: "en"\nvernacular: "id"\n---\n\n```{.gloss}\n\\tx  membaca\n\\mb  mem-baca\n\\ge  AV-read\n```\n\n```{.gloss}\n\\tx-swh  membaca\n\\mb-swh  mem-baca\n\\ge  AV-read\n```\n',
    );
    await runGuideChecks(both, two(asked));
    expect(asked.sort()).toEqual([`${IND}:membaca`, `${SWH}:membaca`]);
  });

  test("each example carries its own state in a mixed Guide", async () => {
    const mixed = parse(
      '---\nfwmd: 1\nanalysis: "en"\nvernacular: "id"\n---\n\n```{.gloss}\n\\tx  membaca\n\\mb  mem-baca\n\\ge  AV-read\n```\n\n```{.gloss}\n\\tx-fr  livre\n\\mb-fr  livre\n\\ge  book\n```\n\n```{.gloss}\n\\tx-swh  kitabu\n\\mb-swh  kitabu\n\\ge  book\n```\n',
    );
    const r = await runGuideChecks(mixed, two([], [IND]));
    expect(r.state).toBe("checked");
    expect(r.interlinears.map((c) => c.state)).toEqual([
      "checked",
      "no-grammar",
      "engine-not-loaded",
    ]);
  });
});
