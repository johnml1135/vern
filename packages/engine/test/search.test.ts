import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  CliQueryScreen,
  compileQuery,
  type Morph,
  morphMatches,
  normalizePath,
  type Query,
  type QueryScreen,
  type QueryScreenResult,
  type QueryScreenRow,
  ServeEngine,
  samePath,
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

const morphQuery = (...morphs: string[]): Query => ({
  version: "motif.query.v2",
  from: "wordforms",
  where:
    morphs.length === 1
      ? { morph: morphs[0] as string }
      : { or: morphs.map((morph) => ({ morph })) },
});

const madeDirs: string[] = [];
const mkTmp = (prefix: string): string => {
  const d = mkdtempSync(join(tmpdir(), prefix));
  madeDirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of madeDirs.splice(0)) rmSync(d, { recursive: true, force: true });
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

describe("CliQueryScreen", () => {
  const screen = (fixture: string, extra: { workDir?: string; timeoutMs?: number } = {}) =>
    new CliQueryScreen({
      command: process.execPath,
      prefixArgs: [fakeScreen],
      grammar: screenFx(fixture),
      timeoutMs: extra.timeoutMs ?? 10_000,
      ...(extra.workDir ? { workDir: extra.workDir } : {}),
    });
  const words = ["membaca", "xqzvk", "bacaan", "baca"];
  const objs = [{ kind: "root", id: ROOT_BACA }];
  // A one-off fixture file for a failure mode.
  const fx = (doc: unknown): string => {
    const path = join(mkTmp("vern-fx-"), "fx.json");
    writeFileSync(path, JSON.stringify(doc));
    return path;
  };
  const withFx = (doc: unknown, timeoutMs = 10_000) =>
    new CliQueryScreen({
      command: process.execPath,
      prefixArgs: [fakeScreen],
      grammar: fx(doc),
      timeoutMs,
    });

  it("runs the recorded screen --query and maps rows, status and build id", async () => {
    const keep = mkTmp("vern-screen-");
    const r = await screen("screen-indonesian", { workDir: keep }).screen(objs, words);
    expect(r).toEqual({
      ok: true,
      value: {
        rows: [
          { index: 0, wordform: "membaca", answer: "maybe" },
          { index: 1, wordform: "xqzvk", answer: "no" },
          { index: 2, wordform: "bacaan", answer: "maybe" },
          { index: 3, wordform: "baca", answer: "maybe" },
        ],
        status: {
          state: "followed",
          members: [{ kind: "root", id: ROOT_BACA, status: "followed", matched: 1 }],
        },
        build: "pangloss/0.39.23+bc2fdaf26593f733789e9a1bdbce24d889de8975",
      } satisfies QueryScreenResult,
    });
    const files = readdirSync(keep).map(String);
    const rec = JSON.parse(
      readFileSync(join(keep, files.find((f) => f.endsWith(".argv.json")) as string), "utf8"),
    );
    expect(rec.cmd).toBe("screen");
    expect(rec.args).toContain("--guess=false");
    expect(rec.words).toBe("membaca\nxqzvk\nbacaan\nbaca\n");
    const q = JSON.parse(
      readFileSync(join(keep, files.find((f) => f.endsWith(".query.json")) as string), "utf8"),
    );
    expect(q).toEqual({
      schema: "pangloss.screen-queries",
      schemaVersion: 1,
      queries: [{ name: "q", objects: objs }],
    });
  });

  it("reports a refused query with its code and per-row undecided reasons", async () => {
    const r = await screen("screen-refused").screen(objs, words);
    expect(r.ok && r.value.status).toMatchObject({
      state: "refused",
      code: "mark.unknown-id",
      members: [{ status: "refused", code: "mark.unknown-id", matched: 0 }],
    });
    expect(r.ok && r.value.rows[0]).toEqual({
      index: 0,
      wordform: "membaca",
      answer: "undecided",
      reason: "mark.unknown-id",
    });
  });

  it("returns a pangloss.error as a value", async () => {
    expect(await screen("screen-error").screen(objs, ["a"])).toEqual({
      ok: false,
      error: { code: "bad_request", message: "query name repeated" },
    });
  });

  it("reports a missing binary as spawn_failed", async () => {
    const r = await new CliQueryScreen({ command: "/nonexistent/pangloss", grammar: "x" }).screen(
      objs,
      ["a"],
    );
    expect(r).toMatchObject({ ok: false, error: { code: "spawn_failed" } });
  });

  it("times out a hung run", async () => {
    const r = await withFx({ hang: true }, 400).screen(objs, ["a"]);
    expect(r).toMatchObject({ ok: false, error: { code: "timeout" } });
  });

  it("cancels on abort", async () => {
    const ac = new AbortController();
    const p = withFx({ hang: true }).screen(objs, ["a"], { signal: ac.signal });
    setTimeout(() => ac.abort(), 300);
    expect(await p).toMatchObject({ ok: false, error: { code: "cancelled" } });
    const pre = new AbortController();
    pre.abort();
    expect(await withFx({ hang: true }).screen(objs, ["a"], { signal: pre.signal })).toMatchObject({
      ok: false,
      error: { code: "cancelled" },
    });
  });

  it("labels an exit by signal screen_killed, not spawn_failed", async () => {
    const r = await withFx({ signal: "SIGKILL" }).screen(objs, ["a"]);
    expect(r).toMatchObject({ ok: false, error: { code: "screen_killed" } });
    expect(!r.ok && r.error.message).toContain("SIGKILL");
  });

  it("keeps a stderr tail in a failure with no summary", async () => {
    const r = await withFx({ exitCode: 3, stderr: "boom: out of memory" }).screen(objs, ["a"]);
    expect(r).toMatchObject({ ok: false, error: { code: "screen_failed" } });
    expect(!r.ok && r.error.message).toContain("boom: out of memory");
  });

  const rowOf = (i: number, w: string, q: string) =>
    JSON.stringify({ type: "screen-row", index: i, wordform: w, outcome: "yes", queries: { q } });
  it.each([
    ["a non-JSON row", { rawRows: "not json\n" }, ["a"]],
    ["a wrong row count", { rawRows: `${rowOf(0, "a", "maybe")}\n` }, ["a", "b"]],
    ["an unknown answer", { rawRows: `${rowOf(0, "a", "perhaps")}\n` }, ["a"]],
    ["a row for another wordform", { rawRows: `${rowOf(0, "zzz", "maybe")}\n` }, ["a"]],
    ["a row at another index", { rawRows: `${rowOf(1, "a", "maybe")}\n` }, ["a"]],
  ])("rejects %s as bad_reply", async (_n, doc, ws) => {
    const r = await withFx({ ...doc, summary: {} }).screen(objs, ws);
    expect(r).toMatchObject({ ok: false, error: { code: "bad_reply" } });
  });

  it.each([["a\tb"], ["a\nb"], [""], ["two words"]])("refuses wordform %j", async (w) => {
    expect(await screen("screen-indonesian").screen(objs, [w])).toMatchObject({
      ok: false,
      error: { code: "bad_request" },
    });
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
  const BUILD = "pangloss/0.39.23+bc2fdaf26593f733789e9a1bdbce24d889de8975";
  const canned = (
    rows: QueryScreenRow[],
    status: QueryScreenResult["status"] = { state: "followed", members: [] },
    build: string | undefined = BUILD,
  ): QueryScreen => ({
    async screen() {
      return { ok: true, value: { rows, status, ...(build ? { build } : {}) } };
    },
  });
  const rows: QueryScreenRow[] = [
    { index: 0, wordform: "membaca", answer: "maybe" },
    { index: 1, wordform: "waefrathi", answer: "maybe" },
    { index: 2, wordform: "xqzvk", answer: "no" },
    { index: 3, wordform: "bacaan", answer: "undecided", reason: "construct.phonology-rules" },
  ];
  const words = ["membaca", "waefrathi", "xqzvk", "bacaan"];

  it("confirms survivors with analyze and reports counts", async () => {
    const r = await searchMorphemes(
      { screen: canned(rows), engine: await engine() },
      morphQuery(`entry:${ROOT_BACA}`),
      words,
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const byWord = Object.fromEntries(r.value.hits.map((h) => [h.wordform, h]));
    expect(byWord.membaca?.answer).toBe("confirmed");
    expect(byWord.membaca?.analyses).toHaveLength(1);
    expect(byWord.waefrathi).toBeUndefined();
    expect(byWord.xqzvk).toBeUndefined();
    // bacaan is not in the transcript: analyze fails, the screen's undecided stands with a reason.
    expect(byWord.bacaan).toMatchObject({ answer: "undecided" });
    expect(byWord.bacaan?.reason).toMatch(/^confirm\./);
    expect(r.value.counts).toEqual({ confirmed: 1, maybe: 0, no: 2, undecided: 1 });
  });

  it("confirms an affix by msa id and calls a parse with no use no", async () => {
    const r = await searchMorphemes(
      { screen: canned(rows.slice(0, 1)), engine: await engine() },
      morphQuery(`msa:${AFFIX_MEN}`),
      ["membaca"],
    );
    expect(r.ok && r.value.hits[0]?.answer).toBe("confirmed");
    const other = await searchMorphemes(
      { screen: canned(rows.slice(0, 1)), engine: await engine() },
      morphQuery("entry:00000000-0000-0000-0000-000000000000"),
      ["membaca"],
    );
    expect(other.ok && other.value.counts).toEqual({ confirmed: 0, maybe: 0, no: 1, undecided: 0 });
  });

  it("keeps the screen answer past maxConfirm and says so", async () => {
    const r = await searchMorphemes(
      { screen: canned(rows.slice(0, 1)), engine: await engine() },
      morphQuery(`entry:${ROOT_BACA}`),
      ["membaca"],
      { maxConfirm: 0 },
    );
    expect(r.ok && r.value.hits).toMatchObject([
      { wordform: "membaca", answer: "maybe", reason: "confirm.limit" },
    ]);
  });

  it("does not parse and errors when the screen refused the query", async () => {
    let analyzed = 0;
    const counting = {
      state: { kind: "idle" as const },
      async analyze() {
        analyzed++;
        return { ok: false as const, error: { code: "x", message: "x" } };
      },
    };
    const refusedRows: QueryScreenRow[] = words.map((w, index) => ({
      index,
      wordform: w,
      answer: "undecided" as const,
      reason: "mark.unknown-id",
    }));
    const r = await searchMorphemes(
      {
        screen: canned(refusedRows, {
          state: "refused",
          code: "mark.unknown-id",
          members: [
            { kind: "root", id: ROOT_BACA, status: "refused", code: "mark.unknown-id", matched: 0 },
          ],
        }),
        engine: counting,
      },
      morphQuery(`entry:${ROOT_BACA}`),
      words,
    );
    expect(r).toMatchObject({ ok: false, error: { code: "query_refused" } });
    expect(!r.ok && r.error.message).toContain("mark.unknown-id");
    expect(analyzed).toBe(0);
  });

  it("errors when every object is absent from the grammar", async () => {
    const r = await searchMorphemes(
      { screen: canned([], { state: "absent", members: [] }), engine: await engine() },
      morphQuery(`entry:${ROOT_BACA}`),
      [],
    );
    expect(r).toMatchObject({ ok: false, error: { code: "query_absent" } });
  });

  it("refuses when the engine and the screen are different builds", async () => {
    const r = await searchMorphemes(
      { screen: canned(rows, undefined, "pangloss/0.39.3+aaaa"), engine: await engine() },
      morphQuery(`entry:${ROOT_BACA}`),
      words,
    );
    expect(r).toMatchObject({ ok: false, error: { code: "engine_mismatch" } });
  });

  it("stops between analyses on abort without parsing the rest", async () => {
    const ac = new AbortController();
    const e = await engine();
    let analyzed = 0;
    const abortingEngine = {
      get state() {
        return e.state;
      },
      async analyze(w: string, o?: Parameters<ServeEngine["analyze"]>[1]) {
        analyzed++;
        const r = await e.analyze(w, o);
        ac.abort();
        return r;
      },
    };
    const r = await searchMorphemes(
      { screen: canned(rows), engine: abortingEngine },
      morphQuery(`entry:${ROOT_BACA}`),
      words,
      { signal: ac.signal },
    );
    expect(r).toMatchObject({ ok: false, error: { code: "cancelled" } });
    expect(analyzed).toBe(1);
  });

  it("is cancelled when aborted during the last analysis", async () => {
    const ac = new AbortController();
    const e = await engine();
    const abortingEngine = {
      get state() {
        return e.state;
      },
      async analyze(w: string, o?: Parameters<ServeEngine["analyze"]>[1]) {
        const r = await e.analyze(w, o);
        ac.abort();
        return r;
      },
    };
    const r = await searchMorphemes(
      { screen: canned(rows.slice(0, 1)), engine: abortingEngine },
      morphQuery(`entry:${ROOT_BACA}`),
      ["membaca"],
      { signal: ac.signal },
    );
    expect(r).toMatchObject({ ok: false, error: { code: "cancelled" } });
  });

  it("refuses a different grammar path before running the screen", async () => {
    let ran = false;
    const screen: QueryScreen = {
      grammar: "/elsewhere/other.fwdata",
      async screen() {
        ran = true;
        return { ok: true, value: { rows: [], status: { state: "followed", members: [] } } };
      },
    };
    const r = await searchMorphemes({ screen, engine: await engine() }, morphQuery("entry:x"), []);
    expect(r).toMatchObject({ ok: false, error: { code: "grammar_mismatch" } });
    expect(ran).toBe(false);
  });

  it("accepts a grammar path equal after normalising", async () => {
    const e = await engine();
    // The engine loaded `transcript`; the screen spells it through a ./ and a .. segment.
    const spelled = join(transcript, "..", "..", "fixtures", ".", "indonesian.transcript.jsonl");
    const screen: QueryScreen = {
      grammar: spelled,
      async screen() {
        return { ok: true, value: { rows: [], status: { state: "followed", members: [] } } };
      },
    };
    expect(await searchMorphemes({ screen, engine: e }, morphQuery("entry:x"), [])).toMatchObject({
      ok: true,
    });
  });

  it("passes a screen failure through", async () => {
    const failing: QueryScreen = {
      async screen() {
        return { ok: false, error: { code: "grammar_load_failed", message: "bad" } };
      },
    };
    const r = await searchMorphemes(
      { screen: failing, engine: await engine() },
      morphQuery("entry:x"),
      ["a"],
    );
    expect(r).toEqual({ ok: false, error: { code: "grammar_load_failed", message: "bad" } });
  });

  it("refuses an unsupported query before screening", async () => {
    let called = false;
    const spy: QueryScreen = {
      async screen() {
        called = true;
        return { ok: true, value: { rows: [], status: { state: "followed", members: [] } } };
      },
    };
    const r = await searchMorphemes(
      { screen: spy, engine: await engine() },
      { version: "motif.query.v2" },
      ["a"],
    );
    expect(r.ok).toBe(false);
    expect(called).toBe(false);
  });
});

describe("normalizePath", () => {
  it("resolves relative spellings and folds case only on win32", () => {
    expect(samePath("/a/b/../c/x.fwdata", "/a/c/x.fwdata", "linux")).toBe(true);
    expect(samePath("/a/c/X.fwdata", "/a/c/x.fwdata", "linux")).toBe(false);
    expect(samePath("/a/c/X.fwdata", "/a/c/x.fwdata", "win32")).toBe(true);
    expect(normalizePath("/a/./c/", "linux")).toBe("/a/c");
  });

  it("follows a symlink to the same file", () => {
    const dir = mkTmp("vern-path-");
    writeFileSync(join(dir, "real.fwdata"), "x");
    symlinkSync(join(dir, "real.fwdata"), join(dir, "link.fwdata"));
    expect(samePath(join(dir, "real.fwdata"), join(dir, "link.fwdata"))).toBe(true);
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
