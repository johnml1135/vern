import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  compileQuery,
  FakeEngine,
  type Morph,
  morphMatches,
  type PanGlossEngine,
  type Query,
  type ScreenResult,
  type ScreenRow,
  ServeEngine,
  searchMorphemes,
} from "../src/index.ts";

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const fakeServe = here("../src/fake-pangloss.ts");
const transcript = here("./fixtures/witness.transcript.jsonl");

// From the witness transcript (an MIT conformance witness): taga = ta- (entry 2d3a..., msa 00bf...) + ga (entry 949b...).
const ROOT_BACA = "949b5f1e-7bdb-4516-8559-fd35f7360972";
const AFFIX_MEN = "00bf0487-2e7c-4b3d-9bec-ba254b70d24b";

const morphQuery = (...morphs: string[]): Query => ({
  version: "motif.query.v2",
  from: "wordforms",
  where:
    morphs.length === 1
      ? { morph: morphs[0] as string }
      : { or: morphs.map((morph) => ({ morph })) },
});

describe("compileQuery", () => {
  it("maps entry: to root and msa: to affix, ORed", () => {
    expect(compileQuery(morphQuery(`entry:${ROOT_BACA}`, `msa:${AFFIX_MEN}`))).toEqual({
      ok: true,
      value: [
        { kind: "root", id: ROOT_BACA },
        { kind: "affix", id: AFFIX_MEN },
      ],
    });
  });

  it.each([
    ["no where", { version: "motif.query.v2", from: "wordforms" }],
    ["from uses", { version: "motif.query.v2", from: "uses", where: { morph: "entry:x" } }],
    ["not", { version: "motif.query.v2", from: "wordforms", where: { not: { morph: "entry:x" } } }],
    [
      "and",
      { version: "motif.query.v2", from: "wordforms", where: { and: [{ morph: "entry:x" }] } },
    ],
    [
      "gloss field",
      {
        version: "motif.query.v2",
        from: "wordforms",
        where: { field: "gloss", op: "eq", value: "AV" },
      },
    ],
    ["bare guid", { version: "motif.query.v2", from: "wordforms", where: { morph: ROOT_BACA } }],
    ["form:", { version: "motif.query.v2", from: "wordforms", where: { morph: "form:x" } }],
    ["class token", { version: "motif.query.v2", from: "wordforms", where: { morph: "CAUS" } }],
    ["empty id", { version: "motif.query.v2", from: "wordforms", where: { morph: "entry:" } }],
    ["empty or", { version: "motif.query.v2", from: "wordforms", where: { or: [] } }],
  ])("refuses %s as unsupported_query", (_n, q) => {
    expect(compileQuery(q)).toMatchObject({ ok: false, error: { code: "unsupported_query" } });
  });

  it.each([
    ["wrong version", { version: "motif.query.v1", from: "wordforms" }],
    ["not an object", "entry:x"],
  ])("refuses %s as bad_request", (_n, q) => {
    expect(compileQuery(q)).toMatchObject({ ok: false, error: { code: "bad_request" } });
  });
});

describe("searchMorphemes", () => {
  const engines: ServeEngine[] = [];
  afterEach(() => Promise.all(engines.splice(0).map((e) => e.dispose())));
  async function witness(): Promise<ServeEngine> {
    const e = new ServeEngine({
      command: process.execPath,
      prefixArgs: [fakeServe],
      readyTimeoutMs: 10_000,
      requestTimeoutMs: 5_000,
    });
    engines.push(e);
    expect(await e.loadProject(transcript)).toEqual({ ok: true, value: undefined });
    return e;
  }
  /** The witness serve's `analyze`, with the screen under test. */
  const withScreen = (e: ServeEngine, screen: PanGlossEngine["screen"]) => ({
    get state() {
      return e.state;
    },
    analyze: e.analyze.bind(e),
    screen,
  });
  const canned =
    (
      rows: ScreenRow[],
      status: ScreenResult["status"] = { state: "followed", members: [] },
    ): PanGlossEngine["screen"] =>
    async () => ({ ok: true, value: { rows, status } });

  const rows: ScreenRow[] = [
    { index: 0, wordform: "ga", answer: "maybe" },
    { index: 1, wordform: "taga", answer: "maybe" },
    { index: 2, wordform: "da", answer: "no" },
    { index: 3, wordform: "bacaan", answer: "undecided", reason: "construct.phonology-rules" },
  ];
  const words = ["ga", "taga", "da", "bacaan"];

  it("screens and confirms on the one serve, as recorded", async () => {
    // The recorded exchanges: screen (root ga) over ga taga tada da, then a parse of ga and taga and tada.
    const e = await witness();
    const r = await searchMorphemes({ engine: e }, morphQuery(`entry:${ROOT_BACA}`), [
      "ga",
      "taga",
      "tada",
      "da",
    ]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.hits.map((h) => [h.wordform, h.answer])).toEqual([
      ["ga", "confirmed"],
      ["taga", "confirmed"],
    ]);
    expect(r.value.counts).toEqual({ confirmed: 2, maybe: 0, no: 2, undecided: 0 });
  });

  it("calls a word the screen keeps and no analysis uses no", async () => {
    // The recorded affix query keeps tada (the FST accepts it), and its recorded parse has no analysis.
    const e = await witness();
    const r = await searchMorphemes({ engine: e }, morphQuery(`msa:${AFFIX_MEN}`), [
      "ga",
      "taga",
      "tada",
    ]);
    expect(r.ok && r.value.hits.map((h) => [h.wordform, h.answer])).toEqual([
      ["taga", "confirmed"],
    ]);
    expect(r.ok && r.value.counts).toEqual({ confirmed: 1, maybe: 0, no: 2, undecided: 0 });
  });

  it("errors, and parses nothing, when the screen refused the query's ids", async () => {
    // Recorded: a root id the grammar does not hold is `mark.unknown-id` and every row `undecided`.
    const e = await witness();
    let analyzed = 0;
    const r = await searchMorphemes(
      {
        engine: {
          analyze: async (...a) => {
            analyzed++;
            return e.analyze(...a);
          },
          screen: e.screen.bind(e),
        },
      },
      morphQuery("entry:00000000-0000-0000-0000-000000000001"),
      ["ga", "taga"],
    );
    expect(r).toMatchObject({ ok: false, error: { code: "query_refused" } });
    expect(!r.ok && r.error.message).toContain("mark.unknown-id");
    expect(!r.ok && r.error.message).toContain("check the ids");
    expect(analyzed).toBe(0);
  });

  it("says a refused build is the grammar, not the ids", async () => {
    const e = await witness();
    const r = await searchMorphemes(
      {
        engine: withScreen(
          e,
          canned(
            [
              {
                index: 0,
                wordform: "tika",
                answer: "undecided",
                reason: "construct.phonology-rules",
              },
            ],
            {
              state: "refused",
              code: "construct.phonology-rules",
              detail: "not modelled: phonology rules: metathesis rule 0a16445c",
              members: [{ kind: "root", id: ROOT_BACA, status: "followed", matched: 1 }],
            },
          ),
        ),
      },
      morphQuery(`entry:${ROOT_BACA}`),
      ["tika"],
    );
    expect(r).toMatchObject({ ok: false, error: { code: "query_refused" } });
    const message = !r.ok ? r.error.message : "";
    expect(message).toContain("construct.phonology-rules");
    expect(message).toContain("not modelled: phonology rules");
    expect(message).toContain("no wordform was ruled out");
    expect(message).not.toContain("check the ids");
  });

  it("keeps the screen's maybe and undecided, and its no", async () => {
    const e = await witness();
    const r = await searchMorphemes(
      { engine: withScreen(e, canned(rows)) },
      morphQuery(`entry:${ROOT_BACA}`),
      words,
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const byWord = Object.fromEntries(r.value.hits.map((h) => [h.wordform, h]));
    expect(byWord.ga?.answer).toBe("confirmed");
    expect(byWord.da).toBeUndefined();
    // bacaan has no recorded parse: analyze fails, the screen's undecided stands with a reason.
    expect(byWord.bacaan).toMatchObject({ answer: "undecided" });
    expect(byWord.bacaan?.reason).toMatch(/^confirm\./);
    expect(r.value.counts).toEqual({ confirmed: 2, maybe: 0, no: 1, undecided: 1 });
  });

  it("keeps the screen answer past maxConfirm and says so", async () => {
    const e = await witness();
    const r = await searchMorphemes(
      { engine: withScreen(e, canned(rows.slice(0, 1))) },
      morphQuery(`entry:${ROOT_BACA}`),
      ["ga"],
      { maxConfirm: 0 },
    );
    expect(r.ok && r.value.hits).toMatchObject([
      { wordform: "ga", answer: "maybe", reason: "confirm.limit" },
    ]);
  });

  it("errors when every object is absent from the grammar", async () => {
    const e = await witness();
    const r = await searchMorphemes(
      { engine: withScreen(e, canned([], { state: "absent", members: [] })) },
      morphQuery(`entry:${ROOT_BACA}`),
      [],
    );
    expect(r).toMatchObject({ ok: false, error: { code: "query_absent" } });
  });

  it("stops between analyses on abort without parsing the rest", async () => {
    const ac = new AbortController();
    const e = await witness();
    let analyzed = 0;
    const r = await searchMorphemes(
      {
        engine: {
          screen: canned(rows),
          async analyze(w: string, o?: Parameters<ServeEngine["analyze"]>[1]) {
            analyzed++;
            const a = await e.analyze(w, o);
            ac.abort();
            return a;
          },
        },
      },
      morphQuery(`entry:${ROOT_BACA}`),
      words,
      { signal: ac.signal },
    );
    expect(r).toMatchObject({ ok: false, error: { code: "cancelled" } });
    expect(analyzed).toBe(1);
  });

  it("is cancelled when aborted during the last analysis", async () => {
    const ac = new AbortController();
    const e = await witness();
    const r = await searchMorphemes(
      {
        engine: {
          screen: canned(rows.slice(0, 1)),
          async analyze(w: string, o?: Parameters<ServeEngine["analyze"]>[1]) {
            const a = await e.analyze(w, o);
            ac.abort();
            return a;
          },
        },
      },
      morphQuery(`entry:${ROOT_BACA}`),
      ["ga"],
      { signal: ac.signal },
    );
    expect(r).toMatchObject({ ok: false, error: { code: "cancelled" } });
  });

  it("passes the signal to the screen and a screen failure through", async () => {
    const ac = new AbortController();
    const seen: (AbortSignal | undefined)[] = [];
    const e = await witness();
    const r = await searchMorphemes(
      {
        engine: {
          analyze: e.analyze.bind(e),
          screen: async (_o, _w, opts) => {
            seen.push(opts?.signal);
            return { ok: false, error: { code: "unsupported_op", message: "no screen here" } };
          },
        },
      },
      morphQuery("entry:x"),
      ["a"],
      { signal: ac.signal },
    );
    expect(r).toEqual({ ok: false, error: { code: "unsupported_op", message: "no screen here" } });
    expect(seen).toEqual([ac.signal]);
  });

  it("refuses an unsupported query before screening", async () => {
    let called = false;
    const e = await witness();
    const r = await searchMorphemes(
      {
        engine: {
          analyze: e.analyze.bind(e),
          screen: async () => {
            called = true;
            return { ok: true, value: { rows: [], status: { state: "followed", members: [] } } };
          },
        },
      },
      { version: "motif.query.v2" },
      ["a"],
    );
    expect(r.ok).toBe(false);
    expect(called).toBe(false);
  });
});

describe("morphMatches", () => {
  const morph = (over: Partial<Morph>): Morph => ({
    form: "x",
    formWs: "id",
    headword: "x",
    gloss: "",
    glossWs: "en",
    kind: "inflectional",
    guessed: false,
    entryId: "ENTRY",
    formId: "form",
    msaId: "MSA",
    ...over,
  });

  it("matches an affix by its msa or its inflection type, ignoring case", () => {
    const m = morph({ inflTypeId: "INFL-TYPE" });
    expect(morphMatches(m, { kind: "affix", id: "msa" })).toBe(true);
    expect(morphMatches(m, { kind: "affix", id: "infl-type" })).toBe(true);
    expect(morphMatches(m, { kind: "affix", id: "other" })).toBe(false);
    expect(morphMatches(morph({}), { kind: "affix", id: "INFL-TYPE" })).toBe(false);
  });

  it("matches a root by entry only", () => {
    const m = morph({ inflTypeId: "INFL-TYPE" });
    expect(morphMatches(m, { kind: "root", id: "entry" })).toBe(true);
    expect(morphMatches(m, { kind: "root", id: "MSA" })).toBe(false);
    expect(morphMatches(m, { kind: "root", id: "INFL-TYPE" })).toBe(false);
  });
});

describe("searchMorphemes on FakeEngine", () => {
  const morph = (entryId: string): Morph => ({
    form: "ga",
    formWs: "en",
    headword: "ga",
    gloss: "g",
    glossWs: "en",
    kind: "stem",
    guessed: false,
    entryId,
    formId: "f",
    msaId: "m",
  });
  const analysis = (word: string, entryId: string) => ({
    word,
    detail: "full" as const,
    status: "ok" as const,
    analyses: [
      { id: "analysis-0", index: 0, surface: word, morphs: [morph(entryId)], guessed: false },
    ],
    capped: false,
    guessed: false,
    workSteps: 1,
    elapsedMs: 0,
  });

  it("screens then confirms: the word its analysis uses is a hit, the other is no", async () => {
    const e = new FakeEngine({
      analyses: { aa: analysis("aa", ROOT_BACA), bb: analysis("bb", "other-entry") },
      known: ["aa", "bb"],
    });
    await e.loadProject("p");
    const r = await searchMorphemes({ engine: e }, morphQuery(`entry:${ROOT_BACA}`), ["aa", "bb"]);
    expect(r.ok && r.value.hits.map((h) => [h.wordform, h.answer])).toEqual([["aa", "confirmed"]]);
    expect(r.ok && r.value.counts).toMatchObject({ confirmed: 1, no: 1 });
  });

  describe("a screen stopped with deadline", () => {
    const data = (words: string[]) => ({
      analyses: Object.fromEntries(words.map((w) => [w, analysis(w, ROOT_BACA)])),
      known: words,
    });
    /** FakeEngine whose `screen` is refused with `deadline` for any request `refuse` says so; records the sizes asked. */
    const scripted = async (words: string[], refuse: (asked: string[]) => boolean) => {
      const fake = new FakeEngine(data(words));
      await fake.loadProject("p");
      const asked: number[][] = [];
      const engine: Pick<PanGlossEngine, "analyze" | "screen"> = {
        analyze: (w, o) => fake.analyze(w, o),
        screen: async (objects, ws, o) => {
          asked.push([ws.length]);
          if (refuse(ws)) {
            return {
              ok: false,
              error: { code: "deadline", message: "screen stopped early: deadline" },
            };
          }
          return fake.screen(objects, ws, o);
        },
      };
      return { engine, asked };
    };
    const words = ["aa", "bb", "cc", "dd", "ee", "ff", "gg", "hh"];

    it("splits a refused batch in halves and answers every word", async () => {
      const { engine, asked } = await scripted(words, (ws) => ws.length > 4);
      const r = await searchMorphemes({ engine }, morphQuery(`entry:${ROOT_BACA}`), words);
      expect(asked.map((a) => a[0])).toEqual([8, 4, 4]);
      expect(r.ok && r.value.hits.map((h) => h.wordform)).toEqual(words);
      expect(r.ok && r.value.counts.confirmed).toBe(8);
      expect(r.ok && r.value.deadlineSettled).toBe(0);
    });

    it("leaves a single word that still hits the deadline undecided, counted, never a failed search", async () => {
      const { engine } = await scripted(words, (ws) => ws.includes("dd"));
      const r = await searchMorphemes({ engine }, morphQuery(`entry:${ROOT_BACA}`), words);
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.value.deadlineSettled).toBe(1);
      // The word is undecided from the screen, so it is parsed like any undecided word and confirmed or not by that.
      expect(r.value.hits.map((h) => h.wordform)).toEqual(words);
      expect(r.value.counts).toMatchObject({ confirmed: 8, undecided: 0 });
    });

    it("keeps a deadline-settled word undecided when its parse is capped too", async () => {
      const { engine } = await scripted(words, (ws) => ws.includes("dd"));
      const r = await searchMorphemes({ engine }, morphQuery(`entry:${ROOT_BACA}`), words, {
        maxConfirm: 0,
      });
      expect(r.ok && r.value.deadlineSettled).toBe(1);
      expect(r.ok && r.value.counts).toMatchObject({ maybe: 7, undecided: 1 });
    });

    it("stops cleanly when cancelled between halves", async () => {
      const ctl = new AbortController();
      const { engine } = await scripted(words, (ws) => {
        if (ws.length === 4) ctl.abort();
        return ws.length > 4;
      });
      const r = await searchMorphemes({ engine }, morphQuery(`entry:${ROOT_BACA}`), words, {
        signal: ctl.signal,
      });
      expect(r).toMatchObject({ ok: false, error: { code: "cancelled" } });
    });

    it("passes any other screen error through without splitting", async () => {
      const fake = new FakeEngine(data(words));
      await fake.loadProject("p");
      let calls = 0;
      const engine = {
        analyze: fake.analyze.bind(fake),
        screen: async () => {
          calls++;
          return { ok: false as const, error: { code: "work_limit", message: "x" } };
        },
      };
      const r = await searchMorphemes({ engine }, morphQuery(`entry:${ROOT_BACA}`), words);
      expect(r).toMatchObject({ ok: false, error: { code: "work_limit" } });
      expect(calls).toBe(1);
    });

    it("makes one request, no split, and fails with deadline when the stopped build answers nothing", async () => {
      const fake = new FakeEngine(data(words));
      await fake.loadProject("p");
      let calls = 0;
      const engine: Pick<PanGlossEngine, "analyze" | "screen"> = {
        analyze: (w, o) => fake.analyze(w, o),
        screen: async (objects, ws, o) => {
          calls++;
          if (calls === 1) {
            return { ok: false, error: { code: "build_deadline", message: "build stopped" } };
          }
          return fake.screen(objects, ws, o);
        },
      };
      const r = await searchMorphemes({ engine }, morphQuery(`entry:${ROOT_BACA}`), words);
      expect(calls).toBe(1);
      // Nothing was answered, so no status is invented.
      expect(r).toMatchObject({ ok: false, error: { code: "deadline" } });
    });

    it("settles a build_deadline request as undecided deadline rows, never no, when another part answered", async () => {
      const fake = new FakeEngine(data(words));
      await fake.loadProject("p");
      const asked: number[] = [];
      const engine: Pick<PanGlossEngine, "analyze" | "screen"> = {
        analyze: (w, o) => fake.analyze(w, o),
        screen: async (objects, ws, o) => {
          asked.push(ws.length);
          if (ws.length === 8) return { ok: false, error: { code: "deadline", message: "x" } };
          if (ws.includes("aa")) {
            return { ok: false, error: { code: "build_deadline", message: "build stopped" } };
          }
          return fake.screen(objects, ws, o);
        },
      };
      const r = await searchMorphemes({ engine }, morphQuery(`entry:${ROOT_BACA}`), words, {
        maxConfirm: 0,
      });
      // 8 -> 4 (build stopped, settled, not split) -> 4 (answered).
      expect(asked).toEqual([8, 4, 4]);
      expect(r.ok && r.value.deadlineSettled).toBe(4);
      expect(r.ok && r.value.counts).toMatchObject({ no: 0, undecided: 4, maybe: 4 });
    });

    it("fails with deadline, inventing no status, when no part is ever answered", async () => {
      const { engine } = await scripted(["aa"], () => true);
      const r = await searchMorphemes({ engine }, morphQuery(`entry:${ROOT_BACA}`), ["aa"]);
      expect(r).toMatchObject({ ok: false, error: { code: "deadline" } });
    });

    it("stops splitting after a bounded number of requests when every request is refused", async () => {
      const many = Array.from({ length: 2000 }, (_, i) => `w${i}`);
      const { engine, asked } = await scripted(many, () => true);
      const r = await searchMorphemes({ engine }, morphQuery(`entry:${ROOT_BACA}`), many);
      expect(r).toMatchObject({ ok: false, error: { code: "deadline" } });
      expect(asked.length).toBe(2 * 11 + 8);
    });

    it("settles the words left past the cap when some part was answered", async () => {
      const many = Array.from({ length: 2000 }, (_, i) => `w${i}`);
      // Only the first quarter-or-smaller request is answered; everything else is refused.
      const { engine, asked } = await scripted(
        many,
        (ws) => !ws.every((w) => many.indexOf(w) < 100) || ws.length > 50,
      );
      const r = await searchMorphemes({ engine }, morphQuery(`entry:${ROOT_BACA}`), many, {
        maxConfirm: 0,
      });
      expect(asked.length).toBeLessThanOrEqual(2 * 11 + 8);
      expect(r.ok && r.value.deadlineSettled).toBeGreaterThan(0);
      expect(r.ok && r.value.counts.maybe + r.value.counts.undecided + r.value.counts.no).toBe(
        2000,
      );
    });
  });
});
