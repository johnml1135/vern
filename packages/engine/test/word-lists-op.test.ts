import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { formatWordListsToml } from "../src/fake-patch.ts";
import {
  CachingEngine,
  EnginePool,
  type EngineState,
  FakeEngine,
  mapWordLists,
  ServeEngine,
  type WordListsRequest,
} from "../src/index.ts";
import type { ServeResult } from "../src/serve-client.ts";

const fake = fileURLToPath(new URL("../src/fake-pangloss.ts", import.meta.url));

const doc = (language: string, accepted: string[] = [], ignored: string[] = []): string =>
  formatWordListsToml(language, accepted, ignored);
const stamp = (c: string) => c.repeat(64);

const engines: ServeEngine[] = [];
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(engines.splice(0).map((e) => e.dispose()));
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A transcript written for the test: a ready line and the entries given (hand-made from serve-protocol.md, not recorded). */
function transcript(capabilities: string[], entries: unknown[]): string {
  const dir = mkdtempSync(join(tmpdir(), "vern-wordlists-"));
  dirs.push(dir);
  const path = join(dir, "t.jsonl");
  const lines = [
    { type: "transcript", pin: "test", schema: "pangloss.serve", schemaVersion: 4 },
    {
      type: "ready",
      schema: "pangloss.serve",
      schemaVersion: 4,
      loadMs: 1,
      diagnostics: [],
      capabilities,
      inputsStamp: stamp("0"),
    },
    ...entries,
  ];
  writeFileSync(path, `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`);
  return path;
}

const result = (language: string, accepted: number, ignored: number, inputsStamp: string) => ({
  type: "result",
  op: "wordLists",
  language,
  sourceSha256: "f".repeat(64),
  accepted,
  ignored,
  changed: true,
  inputsStamp,
});

const entry = (document: string, response: Record<string, unknown>) => ({
  request: { op: "wordLists", document },
  response,
});

function engine(over: Partial<ConstructorParameters<typeof ServeEngine>[0]> = {}): ServeEngine {
  const e = new ServeEngine({
    command: process.execPath,
    prefixArgs: [fake],
    readyTimeoutMs: 10_000,
    requestTimeoutMs: 5_000,
    ...over,
  });
  engines.push(e);
  return e;
}

describe("mapWordLists", () => {
  const reply = (extra: Record<string, unknown> = {}): ServeResult => ({
    id: "1",
    type: "result",
    language: "swh",
    sourceSha256: "abc",
    accepted: 2,
    ignored: 1,
    changed: true,
    ...extra,
  });

  it("reads the answer, with the inputsStamp when it is a string", () => {
    expect(mapWordLists(reply({ inputsStamp: stamp("a") }))).toEqual({
      ok: true,
      value: {
        language: "swh",
        sourceSha256: "abc",
        accepted: 2,
        ignored: 1,
        changed: true,
        inputsStamp: stamp("a"),
      },
    });
    const bare = mapWordLists(reply());
    expect(bare.ok && "inputsStamp" in bare.value).toBe(false);
    const mistyped = mapWordLists(reply({ inputsStamp: 7 }));
    expect(mistyped.ok && "inputsStamp" in mistyped.value).toBe(false);
  });

  it("fails whole when a member is missing or mistyped", () => {
    for (const bad of [
      { language: 1 },
      { sourceSha256: undefined },
      { accepted: "2" },
      { ignored: -1 },
      { changed: "yes" },
    ])
      expect(mapWordLists(reply(bad)), JSON.stringify(bad)).toMatchObject({
        ok: false,
        error: { code: "bad_reply" },
      });
  });
});

describe("ServeEngine wordLists", () => {
  it("sends the document, answers the report and moves the state's inputsStamp (notifying once per change)", async () => {
    const swh = doc("swh", ["kitabu"], ["Yerusalemu"]);
    const path = transcript(
      ["check", "wordLists"],
      [entry(swh, result("swh", 1, 1, stamp("1"))), entry(swh, result("swh", 1, 1, stamp("1")))],
    );
    const e = engine();
    const states: EngineState[] = [];
    e.onStateChange((s) => states.push(s));
    expect(await e.loadProject(path)).toEqual({ ok: true, value: undefined });

    const r = await e.wordLists({ document: swh });
    expect(r).toEqual({
      ok: true,
      value: {
        language: "swh",
        sourceSha256: "f".repeat(64),
        accepted: 1,
        ignored: 1,
        changed: true,
        inputsStamp: stamp("1"),
      },
    });
    expect(e.state).toMatchObject({ kind: "ready", inputsStamp: stamp("1") });
    const seen = states.length;
    // The same stamp again is no state change: nothing rechecks for it.
    await e.wordLists({ document: swh });
    expect(states.length).toBe(seen);
  });

  it("answers unsupported_op when ready does not list wordLists, and not_loaded before a load", async () => {
    const e = engine();
    expect(await e.wordLists({ document: doc("swh") })).toMatchObject({
      ok: false,
      error: { code: "not_loaded" },
    });
    expect(await e.loadProject(transcript(["check"], []))).toEqual({ ok: true, value: undefined });
    expect(await e.wordLists({ document: doc("swh") })).toMatchObject({
      ok: false,
      error: { code: "unsupported_op" },
    });
  });

  it("refuses a request that names neither or both of document and path, before asking", async () => {
    const e = engine();
    await e.loadProject(transcript(["wordLists"], []));
    const both = { document: "x", path: "/y" } as unknown as WordListsRequest;
    expect(await e.wordLists(both)).toMatchObject({ ok: false, error: { code: "bad_request" } });
    expect(await e.wordLists({} as unknown as WordListsRequest)).toMatchObject({
      ok: false,
      error: { code: "bad_request" },
    });
  });

  it("keeps PanGloss's refusal of an unheld language, with its reason and language", async () => {
    const xx = doc("xx", ["a"]);
    const path = transcript(
      ["wordLists"],
      [
        entry(xx, {
          type: "error",
          code: "bad_request",
          message: 'no spelling source holds the language "xx"',
          language: "xx",
          reason: "language",
        }),
      ],
    );
    const e = engine();
    await e.loadProject(path);
    const r = await e.wordLists({ document: xx });
    expect(r).toMatchObject({
      ok: false,
      error: { code: "bad_request", reason: "language", language: "xx" },
    });
    // A refused request leaves the state alone.
    expect(e.state).toMatchObject({ kind: "ready", inputsStamp: stamp("0") });
  });

  it("sends the host's files at a start, before ready, and takes the last stamp into the first ready state", async () => {
    const a = doc("swh", ["kitabu"]);
    const b = doc("sw", [], ["Yerusalemu"]);
    const path = transcript(
      ["wordLists"],
      [entry(a, result("swh", 1, 0, stamp("1"))), entry(b, result("sw", 0, 1, stamp("2")))],
    );
    const e = engine({ wordLists: () => [{ document: a }, { document: b }] });
    const states: EngineState[] = [];
    e.onStateChange((s) => states.push(s));
    expect(await e.loadProject(path)).toEqual({ ok: true, value: undefined });
    expect(e.state).toMatchObject({ kind: "ready", inputsStamp: stamp("2") });
    expect(states.map((s) => (s.kind === "ready" ? s.inputsStamp : s.kind))).toEqual([
      "loading",
      stamp("2"),
    ]);
  });

  it("logs and skips a list PanGloss refuses at a start; the load and the other languages go on", async () => {
    const bad = doc("xx", ["a"]);
    const good = doc("swh", ["kitabu"]);
    const path = transcript(
      ["wordLists"],
      [
        entry(bad, {
          type: "error",
          code: "bad_request",
          message: "no source holds xx",
          language: "xx",
          reason: "language",
        }),
        entry(good, result("swh", 1, 0, stamp("1"))),
      ],
    );
    const log: string[] = [];
    const e = engine({
      wordLists: () => [{ document: bad }, { document: good }],
      onLog: (l) => log.push(l),
    });
    expect(await e.loadProject(path)).toEqual({ ok: true, value: undefined });
    expect(e.state).toMatchObject({ kind: "ready", inputsStamp: stamp("1") });
    expect(log.some((l) => l.includes("word lists for xx not sent after start (language)"))).toBe(
      true,
    );
  });

  it("sends nothing at a start to a PanGloss that does not list wordLists", async () => {
    const a = doc("swh", ["kitabu"]);
    const path = transcript(["check"], []);
    const e = engine({ wordLists: () => [{ document: a }] });
    expect(await e.loadProject(path)).toEqual({ ok: true, value: undefined });
    expect(e.state).toMatchObject({ kind: "ready", inputsStamp: stamp("0") });
  });

  it("after a crash sends only the host's files, read fresh: a file edited or deleted while the serve was down is neither overwritten nor brought back", async () => {
    const seed = doc("swh", ["kitabu"]);
    const later = doc("swh", ["kitabu", "mtu"]);
    const edited = doc("swh", ["nyumba"]);
    const path = transcript(
      ["parse", "wordLists"],
      [
        entry(seed, result("swh", 1, 0, stamp("1"))),
        entry(later, result("swh", 2, 0, stamp("2"))),
        entry(edited, result("swh", 1, 0, stamp("3"))),
        {
          request: { op: "parse", word: "boom", traceDetails: true },
          response: { type: "crash", exitCode: 3 },
        },
      ],
    );
    const log: string[] = [];
    let onDisk: WordListsRequest[] = [{ document: seed }];
    const e = engine({ wordLists: () => onDisk, onLog: (l) => log.push(l) });
    await e.loadProject(path);
    expect(e.state).toMatchObject({ inputsStamp: stamp("1") });
    expect(await e.wordLists({ document: later })).toMatchObject({ ok: true });
    expect(e.state).toMatchObject({ inputsStamp: stamp("2") });

    // The serve dies and the file is edited meanwhile: the new serve gets the edit and not `later`, which would answer
    // stamp 2 after it (each recorded answer is used once per process).
    onDisk = [{ document: edited }];
    expect((await e.analyze("boom")).ok).toBe(false);
    await e.analyze("kitabu");
    expect(e.state).toMatchObject({ kind: "ready", inputsStamp: stamp("3") });
    expect(log.filter((l) => l.startsWith("serve: start")).length).toBe(2);

    // A file deleted while it was down is not resurrected either: nothing is sent, the ready stamp stands.
    onDisk = [];
    await e.dispose();
    await e.loadProject(path);
    expect(e.state).toMatchObject({ kind: "ready", inputsStamp: stamp("0") });
  });

  it("without a host that supplies the files, sends again after a crash what wordLists last sent", async () => {
    const first = doc("swh", ["kitabu"]);
    const later = doc("swh", ["kitabu", "mtu"]);
    const path = transcript(
      ["parse", "wordLists"],
      [
        entry(first, result("swh", 1, 0, stamp("1"))),
        entry(later, result("swh", 2, 0, stamp("2"))),
        {
          request: { op: "parse", word: "boom", traceDetails: true },
          response: { type: "crash", exitCode: 3 },
        },
      ],
    );
    const e = engine();
    await e.loadProject(path);
    await e.wordLists({ document: first });
    await e.wordLists({ document: later });
    expect(e.state).toMatchObject({ inputsStamp: stamp("2") });
    expect((await e.analyze("boom")).ok).toBe(false);
    await e.analyze("kitabu");
    // The new serve answers `later` (stamp 2) only if the last request was sent again.
    expect(e.state).toMatchObject({ kind: "ready", inputsStamp: stamp("2") });
  });

  it("forgets the lists sent for one project when another is loaded", async () => {
    const swh = doc("swh", ["kitabu"]);
    const p1 = transcript(["wordLists"], [entry(swh, result("swh", 1, 0, stamp("1")))]);
    // The second project's serve holds no entry for `swh`: sending it again would be a no_transcript_match.
    const p2 = transcript(["wordLists"], []);
    const log: string[] = [];
    const e2 = engine({ onLog: (l) => log.push(l) });
    await e2.loadProject(p1);
    await e2.wordLists({ document: swh });
    await e2.loadProject(p2);
    expect(e2.state).toMatchObject({ kind: "ready", inputsStamp: stamp("0") });
    expect(log.some((l) => l.includes("not sent after start"))).toBe(false);
  });
});

describe("ServeEngine acceptedWordList", () => {
  const refusal = {
    type: "error",
    code: "bad_request",
    message: "not a single word",
    language: "swh",
  };

  it("keeps the last document PanGloss took through a refusal, and none for a serve started since", async () => {
    const good = doc("swh", ["kitabu"]);
    const bad = doc("swh", ["kitabu", "mtu"]);
    const path = transcript(
      ["wordLists"],
      [entry(good, result("swh", 1, 0, stamp("1"))), entry(bad, refusal)],
    );
    let onDisk: WordListsRequest[] = [{ document: good }];
    const taken: WordListsRequest[] = [];
    const e = engine({ wordLists: () => onDisk, onWordListsTaken: (r) => taken.push(r) });
    expect(e.acceptedWordList("swh")).toBeUndefined();
    await e.loadProject(path);
    expect(taken).toEqual([{ document: good }]);
    expect(e.acceptedWordList("SWH")).toBe(good);
    expect((await e.wordLists({ document: bad })).ok).toBe(false);
    expect(e.acceptedWordList("swh")).toBe(good);

    onDisk = [{ document: bad }];
    await e.dispose();
    expect(e.acceptedWordList("swh")).toBeUndefined();
    await e.loadProject(path);
    expect(e.state.kind).toBe("ready");
    expect(e.acceptedWordList("swh")).toBeUndefined();
  });

  it("is answered through the pool without starting a serve", async () => {
    const made: FakeEngine[] = [];
    const pool = new EnginePool({
      create: () => {
        const f = new FakeEngine({ analyses: {}, known: [] });
        made.push(f);
        return f;
      },
    });
    const handle = pool.engine("/p");
    expect(handle.acceptedWordList?.("swh")).toBeUndefined();
    expect(made).toHaveLength(0);
    await handle.wordLists?.({ document: doc("swh", ["a"]) });
    expect(handle.acceptedWordList?.("swh")).toBe(doc("swh", ["a"]));
    expect(new CachingEngine(made[0] as FakeEngine).acceptedWordList("swh")).toBe(
      doc("swh", ["a"]),
    );
    await pool.dispose();
  });
});

describe("FakeEngine wordLists", () => {
  const loadedFake = async (data: Partial<ConstructorParameters<typeof FakeEngine>[0]> = {}) => {
    const e = new FakeEngine({ analyses: {}, known: ["nyumba"], ...data });
    await e.loadProject("/p");
    return e;
  };

  it("lists wordLists in its capabilities unless told not to", async () => {
    expect((await loadedFake()).state).toMatchObject({
      capabilities: expect.arrayContaining(["wordLists"]),
    });
    const without = await loadedFake({ noWordLists: true });
    expect(without.state.kind === "ready" && without.state.capabilities).not.toContain("wordLists");
    expect(await without.wordLists({ document: doc("swh") })).toMatchObject({
      ok: false,
      error: { code: "unsupported_op" },
    });
  });

  it("answers listed words as PanGloss does: ignored before accepted, source wordlist, written then lower case", async () => {
    const e = await loadedFake();
    const r = await e.wordLists({ document: doc("swh", ["kitabu"], ["Yerusalemu"]) });
    expect(r).toMatchObject({
      ok: true,
      value: { language: "swh", accepted: 1, ignored: 1, changed: true },
    });
    const c = await e.check(["kitabu", "Kitabu", "Yerusalemu", "nyumba", "zzz"]);
    expect(c).toEqual({
      ok: true,
      value: [
        { status: "accepted", source: "wordlist" },
        { status: "accepted", source: "wordlist" },
        { status: "ignored", source: "wordlist" },
        { status: "accepted" },
        { status: "misspelled" },
      ],
    });
  });

  it("changes the inputsStamp with the lists, back again when they are cleared, and says changed false for a repeat", async () => {
    const e = await loadedFake();
    const before = e.state.kind === "ready" ? e.state.inputsStamp : undefined;
    const states: EngineState[] = [];
    e.onStateChange((s) => states.push(s));
    const a = await e.wordLists({ document: doc("swh", ["kitabu"]) });
    expect(a.ok && a.value.changed).toBe(true);
    const after = e.state.kind === "ready" ? e.state.inputsStamp : undefined;
    expect(after).not.toBe(before);
    const again = await e.wordLists({ document: doc("swh", ["kitabu"]) });
    expect(again.ok && again.value.changed).toBe(false);
    expect(states).toHaveLength(1);
    // An empty document clears the language.
    const cleared = await e.wordLists({ document: doc("swh") });
    expect(cleared.ok && cleared.value).toMatchObject({ accepted: 0, ignored: 0, changed: true });
    expect(e.state.kind === "ready" && e.state.inputsStamp).toBe(before);
  });

  it("refuses an unheld language with reason language, a document it will not read, and a word in both lists", async () => {
    const e = await loadedFake({ heldLanguages: ["swh"] });
    expect(await e.wordLists({ document: doc("xx", ["a"]) })).toMatchObject({
      ok: false,
      error: { code: "bad_request", reason: "language", language: "xx" },
    });
    expect(await e.wordLists({ document: "accepted = [" })).toMatchObject({
      ok: false,
      error: { code: "bad_request" },
    });
    const both =
      'format = "pangloss-word-lists/v2"\nlanguage = "swh"\naccepted = ["a"]\nignored = ["a"]\n';
    expect(await e.wordLists({ document: both })).toMatchObject({
      ok: false,
      error: { code: "bad_request" },
    });
    // Held languages compare ASCII case-insensitively.
    expect((await e.wordLists({ document: doc("SWH", ["a"]) })).ok).toBe(true);
  });
});

describe("the engines that carry wordLists on", () => {
  it("CachingEngine forwards to the engine it wraps and answers unsupported_op for one without it", async () => {
    const inner = new FakeEngine({ analyses: {}, known: [] });
    await inner.loadProject("/p");
    const caching = new CachingEngine(inner);
    expect(await caching.wordLists({ document: doc("swh", ["a"]) })).toMatchObject({
      ok: true,
      value: { accepted: 1 },
    });
    expect(inner.wordListsCalls).toHaveLength(1);

    // An engine without the method (a minimal test double) is `unsupported_op` to the caller, not a crash.
    const minimal = new FakeEngine({ analyses: {}, known: [] });
    Object.defineProperty(minimal, "wordLists", { value: undefined });
    expect(await new CachingEngine(minimal).wordLists({ document: doc("swh") })).toMatchObject({
      ok: false,
      error: { code: "unsupported_op" },
    });
  });

  it("a PooledEngine (EnginePool.engine) forwards to the project's engine, and the stamp reaches its state", async () => {
    const made: FakeEngine[] = [];
    const pool = new EnginePool({
      create: () => {
        const f = new FakeEngine({ analyses: {}, known: [] });
        made.push(f);
        return f;
      },
    });
    const handle = pool.engine("/p");
    expect((await handle.loadProject("/p")).ok).toBe(true);
    const r = await handle.wordLists({ document: doc("swh", ["a"], ["b"]) });
    expect(r).toMatchObject({ ok: true, value: { accepted: 1, ignored: 1 } });
    expect(made[0]?.wordListsCalls).toEqual([{ document: doc("swh", ["a"], ["b"]) }]);
    const state = handle.state;
    expect(state.kind === "ready" && state.inputsStamp).toBe(
      made[0]?.state.kind === "ready" ? made[0].state.inputsStamp : undefined,
    );
    await pool.dispose();
  });
});
