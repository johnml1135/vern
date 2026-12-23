import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  compileQuery,
  type Morph,
  morphMatches,
  type PanGlossEngine,
  type Query,
  type ScreenObject,
  type ScreenResult,
  type ScreenRow,
  ServeEngine,
  screenMorphemes,
} from "../src/index.ts";
import { readingUses } from "../src/search/query.ts";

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

describe("screenMorphemes", () => {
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
  const canned =
    (
      rows: ScreenRow[],
      status: ScreenResult["status"] = { state: "followed", members: [] },
    ): PanGlossEngine["screen"] =>
    async () => ({ ok: true, value: { rows, status } });

  it("screens on the one serve, as recorded: a root's words are kept, the other is no", async () => {
    const e = await witness();
    const r = await screenMorphemes({ engine: e }, morphQuery(`entry:${ROOT_BACA}`), [
      "ga",
      "taga",
      "tada",
      "da",
    ]);
    expect(r.ok && r.value.rows.map((x) => [x.wordform, x.answer])).toEqual([
      ["ga", "maybe"],
      ["taga", "maybe"],
      ["tada", "no"],
      ["da", "no"],
    ]);
  });

  it("errors when the screen refused the query's ids", async () => {
    // Recorded: a root id the grammar does not hold is `mark.unknown-id` and every row `undecided`.
    const e = await witness();
    const r = await screenMorphemes(
      { engine: e },
      morphQuery("entry:00000000-0000-0000-0000-000000000001"),
      ["ga", "taga"],
    );
    expect(r).toMatchObject({ ok: false, error: { code: "query_refused" } });
    expect(!r.ok && r.error.message).toContain("mark.unknown-id");
    expect(!r.ok && r.error.message).toContain("check the ids");
  });

  it("says a refused build is the grammar, not the ids", async () => {
    const r = await screenMorphemes(
      {
        engine: {
          screen: canned(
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
        },
      },
      morphQuery(`entry:${ROOT_BACA}`),
      ["tika"],
    );
    expect(r).toMatchObject({ ok: false, error: { code: "query_refused" } });
    const message = !r.ok ? r.error.message : "";
    expect(message).toContain("construct.phonology-rules");
    expect(message).toContain("no wordform was ruled out");
    expect(message).not.toContain("check the ids");
  });

  it("errors when every object is absent from the grammar", async () => {
    const r = await screenMorphemes(
      { engine: { screen: canned([], { state: "absent", members: [] }) } },
      morphQuery(`entry:${ROOT_BACA}`),
      [],
    );
    expect(r).toMatchObject({ ok: false, error: { code: "query_absent" } });
  });

  it("passes the signal to the screen and a screen failure through", async () => {
    const ac = new AbortController();
    const seen: (AbortSignal | undefined)[] = [];
    const r = await screenMorphemes(
      {
        engine: {
          screen: async (_o, _w, opts) => {
            seen.push(opts?.signal);
            return { ok: false, error: { code: "unsupported_op", message: "no screen here" } };
          },
        },
      },
      morphQuery("entry:x"),
      ["a"],
      ac.signal,
    );
    expect(r).toEqual({ ok: false, error: { code: "unsupported_op", message: "no screen here" } });
    expect(seen).toEqual([ac.signal]);
  });

  it("refuses an unsupported query before screening", async () => {
    let called = false;
    const r = await screenMorphemes(
      {
        engine: {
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

  describe("a screen stopped with deadline", () => {
    const words = ["aa", "bb", "cc", "dd", "ee", "ff", "gg", "hh"];
    const ok = (ws: string[]) => ({
      ok: true as const,
      value: {
        rows: ws.map((wordform, index) => ({ index, wordform, answer: "maybe" as const })),
        status: { state: "followed" as const, members: [] },
      },
    });
    const deadline = { ok: false as const, error: { code: "deadline", message: "stopped" } };
    /** A screen refused with `deadline` for any request `refuse` says so; records the sizes asked. */
    const scripted = (refuse: (asked: string[]) => boolean) => {
      const asked: number[] = [];
      const engine: Pick<PanGlossEngine, "screen"> = {
        screen: async (_o, ws) => {
          asked.push(ws.length);
          return refuse(ws) ? deadline : ok(ws);
        },
      };
      return { engine, asked };
    };

    it("splits a refused batch in halves and answers every word", async () => {
      const { engine, asked } = scripted((ws) => ws.length > 4);
      const r = await screenMorphemes({ engine }, morphQuery(`entry:${ROOT_BACA}`), words);
      expect(asked).toEqual([8, 4, 4]);
      expect(r.ok && r.value.rows.map((x) => x.wordform)).toEqual(words);
      expect(r.ok && r.value.deadlineSettled).toBe(0);
    });

    it("leaves a single word that still hits the deadline undecided, counted, never a failed search", async () => {
      const { engine } = scripted((ws) => ws.includes("dd"));
      const r = await screenMorphemes({ engine }, morphQuery(`entry:${ROOT_BACA}`), words);
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.value.deadlineSettled).toBe(1);
      expect(r.value.rows.find((x) => x.wordform === "dd")).toMatchObject({
        answer: "undecided",
        reason: "deadline",
      });
      expect(r.value.rows).toHaveLength(8);
    });

    it("stops cleanly when cancelled between halves", async () => {
      const ctl = new AbortController();
      const { engine } = scripted((ws) => {
        if (ws.length === 4) ctl.abort();
        return ws.length > 4;
      });
      const r = await screenMorphemes(
        { engine },
        morphQuery(`entry:${ROOT_BACA}`),
        words,
        ctl.signal,
      );
      expect(r).toMatchObject({ ok: false, error: { code: "cancelled" } });
    });

    it("passes any other screen error through without splitting", async () => {
      let calls = 0;
      const engine = {
        screen: async () => {
          calls++;
          return { ok: false as const, error: { code: "work_limit", message: "x" } };
        },
      };
      const r = await screenMorphemes({ engine }, morphQuery(`entry:${ROOT_BACA}`), words);
      expect(r).toMatchObject({ ok: false, error: { code: "work_limit" } });
      expect(calls).toBe(1);
    });

    it("makes one request, no split, and fails with deadline when the stopped build answers nothing", async () => {
      let calls = 0;
      const engine: Pick<PanGlossEngine, "screen"> = {
        screen: async (_o, ws) => {
          calls++;
          return calls === 1
            ? { ok: false, error: { code: "build_deadline", message: "build stopped" } }
            : ok(ws);
        },
      };
      const r = await screenMorphemes({ engine }, morphQuery(`entry:${ROOT_BACA}`), words);
      expect(calls).toBe(1);
      expect(r).toMatchObject({ ok: false, error: { code: "deadline" } });
    });

    it("settles a build_deadline request as undecided deadline rows, never no, when another part answered", async () => {
      const asked: number[] = [];
      const engine: Pick<PanGlossEngine, "screen"> = {
        screen: async (_o, ws) => {
          asked.push(ws.length);
          if (ws.length === 8) return deadline;
          if (ws.includes("aa"))
            return { ok: false, error: { code: "build_deadline", message: "build stopped" } };
          return ok(ws);
        },
      };
      const r = await screenMorphemes({ engine }, morphQuery(`entry:${ROOT_BACA}`), words);
      // 8 -> 4 (build stopped, settled, not split) -> 4 (answered).
      expect(asked).toEqual([8, 4, 4]);
      expect(r.ok && r.value.deadlineSettled).toBe(4);
      expect(r.ok && r.value.rows.filter((x) => x.answer === "undecided")).toHaveLength(4);
      expect(r.ok && r.value.rows.filter((x) => x.answer === "no")).toHaveLength(0);
    });

    it("fails with deadline, inventing no status, when no part is ever answered", async () => {
      const { engine } = scripted(() => true);
      const r = await screenMorphemes({ engine }, morphQuery(`entry:${ROOT_BACA}`), ["aa"]);
      expect(r).toMatchObject({ ok: false, error: { code: "deadline" } });
    });

    it("stops splitting after a bounded number of requests when every request is refused", async () => {
      const many = Array.from({ length: 2000 }, (_, i) => `w${i}`);
      const { engine, asked } = scripted(() => true);
      const r = await screenMorphemes({ engine }, morphQuery(`entry:${ROOT_BACA}`), many);
      expect(r).toMatchObject({ ok: false, error: { code: "deadline" } });
      expect(asked.length).toBe(2 * 11 + 8);
    });

    it("settles the words left past the cap when some part was answered", async () => {
      const many = Array.from({ length: 2000 }, (_, i) => `w${i}`);
      const { engine, asked } = scripted(
        (ws) => !ws.every((w) => many.indexOf(w) < 100) || ws.length > 50,
      );
      const r = await screenMorphemes({ engine }, morphQuery(`entry:${ROOT_BACA}`), many);
      expect(asked.length).toBeLessThanOrEqual(2 * 11 + 8);
      expect(r.ok && r.value.deadlineSettled).toBeGreaterThan(0);
      expect(r.ok && r.value.rows).toHaveLength(2000);
    });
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

// The untraced twin of `morphMatches`: a search settles every word with it, and the trace only fills in the row.
describe("readingUses", () => {
  const reading = [
    { form: "ROOT-FORM", msa: "ROOT-MSA" },
    { form: "SUFFIX-FORM", msa: "SUFFIX-MSA", inflType: "INFL-TYPE" },
  ];
  const owner = (f: string) => (f === "ROOT-FORM" ? "ENTRY" : undefined);
  const uses = (o: ScreenObject, restrict?: Map<string, Set<string>>) =>
    readingUses(reading, [o], owner, restrict);

  it("matches an affix by its msa or its inflection type, ignoring case", () => {
    expect(uses({ kind: "affix", id: "suffix-msa" })).toBe(true);
    expect(uses({ kind: "affix", id: "infl-type" })).toBe(true);
    expect(uses({ kind: "affix", id: "other" })).toBe(false);
  });

  it("matches a root by the entry that owns the form, within the MSAs a restriction allows", () => {
    expect(uses({ kind: "root", id: "entry" })).toBe(true);
    expect(uses({ kind: "root", id: "ROOT-MSA" })).toBe(false);
    expect(uses({ kind: "root", id: "ENTRY" }, new Map([["entry", new Set(["root-msa"])]]))).toBe(
      true,
    );
    expect(uses({ kind: "root", id: "ENTRY" }, new Map([["entry", new Set(["other"])]]))).toBe(
      false,
    );
  });
});
