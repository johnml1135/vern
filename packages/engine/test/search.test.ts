import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  CliQueryScreen,
  compileQuery,
  FakeEngine,
  type Query,
  type QueryScreen,
  type QueryScreenRow,
  ServeEngine,
  searchMorphemes,
} from "../src/index.ts";

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const fakeServe = here("../src/fake-pangloss.ts");
const fakeScreen = here("./fixtures/search/fake-screen.ts");
const screenFx = (name: string) => here(`./fixtures/search/${name}.json`);
const transcript = here("./fixtures/indonesian.transcript.jsonl");

// From the Indonesian transcript: membaca = meN (entry c0ea..., msa ed25...) + baca (entry 2282...).
const ROOT_BACA = "22821834-bee9-4902-a6bc-8507ab88dfc4";
const AFFIX_MEN = "ed253a2a-103c-4871-b479-383909ce16bb";

const rootQuery = (id: string): Query => ({
  version: "motif.query.v2",
  from: "uses",
  where: {
    and: [
      { field: "target-kind", op: "eq", value: "root" },
      { field: "target", op: "eq", value: id },
    ],
  },
});

describe("compileQuery", () => {
  it("compiles a root and an affix branch to ORed screen objects", () => {
    const r = compileQuery({
      version: "motif.query.v2",
      from: "uses",
      where: {
        or: [
          rootQuery(ROOT_BACA).where as never,
          {
            and: [
              { field: "target-kind", op: "eq", value: "affix" },
              { field: "target", op: "in", value: [AFFIX_MEN, "other"] },
            ],
          },
        ],
      },
    });
    expect(r).toEqual({
      ok: true,
      value: [
        { kind: "root", id: ROOT_BACA },
        { kind: "affix", id: AFFIX_MEN },
        { kind: "affix", id: "other" },
      ],
    });
  });

  it("takes compound-default without an id", () => {
    const r = compileQuery({
      version: "motif.query.v2",
      from: "uses",
      where: { field: "target-kind", op: "eq", value: "compound-default" },
    });
    expect(r).toEqual({ ok: true, value: [{ kind: "compound-default" }] });
  });

  it.each([
    ["no where", { version: "motif.query.v2", from: "uses" }, "unsupported_query"],
    [
      "not",
      {
        version: "motif.query.v2",
        from: "uses",
        where: { not: { field: "target", op: "eq", value: "x" } },
      },
      "unsupported_query",
    ],
    [
      "gloss column",
      { version: "motif.query.v2", from: "uses", where: { field: "gloss", op: "eq", value: "AV" } },
      "unsupported_query",
    ],
    [
      "or under and",
      {
        version: "motif.query.v2",
        from: "uses",
        where: { and: [{ or: [] }, { field: "target", op: "eq", value: "x" }] },
      },
      "unsupported_query",
    ],
    [
      "kind with no id",
      {
        version: "motif.query.v2",
        from: "uses",
        where: { field: "target-kind", op: "eq", value: "root" },
      },
      "unsupported_query",
    ],
    ["wrong version", { version: "motif.query.v1", from: "uses" }, "bad_request"],
    ["not an object", "root:x", "bad_request"],
  ])("refuses %s", (_n, q, code) => {
    const r = compileQuery(q);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe(code);
  });
});

describe("CliQueryScreen", () => {
  const dirs: string[] = [];
  afterEach(() => void dirs.splice(0));
  const screen = (fixture: string, keep?: string) =>
    new CliQueryScreen({
      command: process.execPath,
      prefixArgs: [fakeScreen],
      grammar: screenFx(fixture),
      timeoutMs: 10_000,
      ...(keep ? { workDir: keep } : {}),
    });

  it("runs screen --query with the guess flag off and maps rows to answers", async () => {
    const keep = mkdtempSync(join(tmpdir(), "vern-screen-"));
    dirs.push(keep);
    const r = await screen("screen-indonesian", keep).screen(
      [{ kind: "root", id: ROOT_BACA }],
      ["membaca", "waefrathi", "xqzvk", "bacaan"],
    );
    expect(r).toEqual({
      ok: true,
      value: [
        { index: 0, wordform: "membaca", answer: "maybe" },
        { index: 1, wordform: "waefrathi", answer: "no" },
        { index: 2, wordform: "xqzvk", answer: "no" },
        { index: 3, wordform: "bacaan", answer: "undecided", reason: "construct.phonology-rules" },
      ] satisfies QueryScreenRow[],
    });
    const out = readdirSync(keep, { recursive: true }).map(String);
    // The temp dir is removed afterwards unless a work dir was given.
    const argvFile = out.find((f) => f.endsWith(".argv.json"));
    expect(argvFile).toBeDefined();
    const rec = JSON.parse(readFileSync(join(keep, argvFile as string), "utf8"));
    expect(rec.cmd).toBe("screen");
    expect(rec.args).toContain("--query");
    expect(rec.args).toContain("--guess=false");
    expect(rec.words).toBe("membaca\nwaefrathi\nxqzvk\nbacaan\n");
    const q = JSON.parse(
      readFileSync(join(keep, argvFile?.replace("argv", "query") as string), "utf8"),
    );
    expect(q).toEqual({
      schema: "pangloss.screen-queries",
      schemaVersion: 1,
      queries: [{ name: "q", objects: [{ kind: "root", id: ROOT_BACA }] }],
    });
  });

  it("returns a pangloss.error as a value", async () => {
    const r = await screen("screen-error").screen([{ kind: "root", id: "x" }], ["a"]);
    expect(r).toEqual({
      ok: false,
      error: { code: "bad_request", message: "query name repeated" },
    });
  });

  it("reports a missing binary as a value", async () => {
    const r = await new CliQueryScreen({
      command: "/nonexistent/pangloss",
      grammar: "x",
      timeoutMs: 5_000,
    }).screen([{ kind: "root", id: "x" }], ["a"]);
    expect(r).toMatchObject({ ok: false, error: { code: "spawn_failed" } });
  });

  it.each([["a\tb"], ["a\nb"], [""], ["two words"]])("refuses wordform %j", async (w) => {
    const r = await screen("screen-indonesian").screen([{ kind: "root", id: "x" }], [w]);
    expect(r).toMatchObject({ ok: false, error: { code: "bad_request" } });
  });
});

describe("searchMorphemes", () => {
  const engines: ServeEngine[] = [];
  afterEach(() => Promise.all(engines.splice(0).map((e) => e.dispose())));
  async function engine(): Promise<ServeEngine> {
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
  const canned = (rows: QueryScreenRow[]): QueryScreen => ({
    async screen() {
      return { ok: true, value: rows };
    },
  });
  const rows: QueryScreenRow[] = [
    { index: 0, wordform: "membaca", answer: "maybe" },
    { index: 1, wordform: "waefrathi", answer: "maybe" },
    { index: 2, wordform: "xqzvk", answer: "no" },
    { index: 3, wordform: "bacaan", answer: "undecided", reason: "construct.phonology-rules" },
  ];

  it("confirms survivors with analyze and reports counts", async () => {
    const e = await engine();
    const r = await searchMorphemes({ screen: canned(rows), engine: e }, rootQuery(ROOT_BACA), [
      "membaca",
      "waefrathi",
      "xqzvk",
      "bacaan",
    ]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const byWord = Object.fromEntries(r.value.hits.map((h) => [h.wordform, h]));
    // Confirmed: the analysis uses entry baca.
    expect(byWord.membaca?.answer).toBe("confirmed");
    expect(byWord.membaca?.analyses).toHaveLength(1);
    // The screen said maybe, the parse has no analysis: no.
    expect(byWord.waefrathi).toBeUndefined();
    expect(byWord.xqzvk).toBeUndefined();
    // bacaan is not in the transcript: analyze fails, the screen's undecided stands with a reason.
    expect(byWord.bacaan).toMatchObject({ answer: "undecided" });
    expect(byWord.bacaan?.reason).toMatch(/^confirm\./);
    expect(r.value.counts).toEqual({ confirmed: 1, maybe: 0, no: 2, undecided: 1 });
  });

  it("confirms an affix by msa id and a no-match parse is no", async () => {
    const q: Query = {
      version: "motif.query.v2",
      from: "uses",
      where: {
        and: [
          { field: "target-kind", op: "eq", value: "affix" },
          { field: "target", op: "eq", value: AFFIX_MEN },
        ],
      },
    };
    // The fake replays each recorded parse once, so each search gets a fresh engine.
    const r = await searchMorphemes(
      { screen: canned(rows.slice(0, 1)), engine: await engine() },
      q,
      ["membaca"],
    );
    expect(r.ok && r.value.hits[0]?.answer).toBe("confirmed");
    const other = await searchMorphemes(
      { screen: canned(rows.slice(0, 1)), engine: await engine() },
      rootQuery("00000000-0000-0000-0000-000000000000"),
      ["membaca"],
    );
    expect(other.ok && other.value.counts).toEqual({ confirmed: 0, maybe: 0, no: 1, undecided: 0 });
  });

  it("keeps maybe when the kind cannot be confirmed from morphs", async () => {
    const e = await engine();
    const q: Query = {
      version: "motif.query.v2",
      from: "uses",
      where: {
        and: [
          { field: "target-kind", op: "eq", value: "phon-rule" },
          { field: "target", op: "eq", value: "r1" },
        ],
      },
    };
    const r = await searchMorphemes({ screen: canned(rows.slice(0, 1)), engine: e }, q, [
      "membaca",
    ]);
    expect(r.ok && r.value.hits).toMatchObject([
      { wordform: "membaca", answer: "maybe", reason: "confirm.unsupported-kind" },
    ]);
  });

  it("stops confirming past maxConfirm and says so", async () => {
    const e = await engine();
    const r = await searchMorphemes(
      { screen: canned(rows), engine: e },
      rootQuery(ROOT_BACA),
      ["membaca", "waefrathi", "xqzvk", "bacaan"],
      { maxConfirm: 1 },
    );
    expect(r.ok && r.value.hits.find((h) => h.wordform === "waefrathi")).toMatchObject({
      answer: "maybe",
      reason: "confirm.limit",
    });
  });

  it("passes a screen failure through", async () => {
    const e = await engine();
    const failing: QueryScreen = {
      async screen() {
        return { ok: false, error: { code: "grammar_load_failed", message: "bad" } };
      },
    };
    const r = await searchMorphemes({ screen: failing, engine: e }, rootQuery("x"), ["a"]);
    expect(r).toEqual({ ok: false, error: { code: "grammar_load_failed", message: "bad" } });
  });

  it("refuses an unsupported query before screening", async () => {
    const e = await engine();
    let called = false;
    const spy: QueryScreen = {
      async screen() {
        called = true;
        return { ok: true, value: [] };
      },
    };
    const r = await searchMorphemes({ screen: spy, engine: e }, { version: "motif.query.v2" }, [
      "a",
    ]);
    expect(r.ok).toBe(false);
    expect(called).toBe(false);
  });
});

describe("FakeEngine.search", () => {
  it("answers a morpheme query from its analyses", async () => {
    const e = new ServeEngine({ command: process.execPath, prefixArgs: [fakeServe] });
    try {
      await e.loadProject(transcript);
      const a = await e.analyze("membaca");
      if (!a.ok) throw new Error("fixture");
      const fake = new FakeEngine({ analyses: { membaca: a.value }, entries: {}, known: [] });
      await fake.loadProject("p");
      const r = await fake.search(rootQuery(ROOT_BACA));
      expect(r.ok && r.value.map((h) => h.wordform)).toEqual(["membaca"]);
      const none = await fake.search(rootQuery("zzz"));
      expect(none).toEqual({ ok: true, value: [] });
    } finally {
      await e.dispose();
    }
  });
});
