import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { type EngineState, ServeEngine } from "../src/index.ts";

const fake = fileURLToPath(new URL("../src/fake-pangloss.ts", import.meta.url));
const fixture = (name: string) =>
  fileURLToPath(new URL(`./fixtures/${name}.transcript.jsonl`, import.meta.url));

// ServeEngine runs `command serve --project <path> --guess=false`. FakePangloss reads the transcript
// from `--project`, so the fixture path stands in for the project path.
const engines: ServeEngine[] = [];
function engine(): ServeEngine {
  const e = new ServeEngine({
    command: process.execPath,
    prefixArgs: [fake],
    readyTimeoutMs: 10_000,
    requestTimeoutMs: 5_000,
    stemsBatch: true,
  });
  engines.push(e);
  return e;
}
afterEach(() => Promise.all(engines.splice(0).map((e) => e.dispose())));

async function loaded(name: string): Promise<ServeEngine> {
  const e = engine();
  expect(await e.loadProject(fixture(name))).toEqual({ ok: true, value: undefined });
  return e;
}

describe("ServeEngine full analysis", () => {
  it("maps a recorded trace-details reply (Indonesian membaca)", async () => {
    const e = await loaded("indonesian");
    const r = await e.analyze("membaca");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value).toMatchObject({
      word: "membaca",
      detail: "full",
      status: "ok",
      capped: false,
      guessed: false,
    });
    expect(r.value.analyses).toHaveLength(1);
    const [prefix, root] = r.value.analyses[0]?.morphs ?? [];
    expect(prefix).toMatchObject({
      form: "meⁿ",
      formWs: "id",
      headword: "meN",
      gloss: "AV",
      glossWs: "en",
      kind: "inflectional",
      category: { abbr: "v", name: "Verb" },
      guessed: false,
      entryId: "c0ea3a41-9c3c-4927-a464-82f99e378e8e",
    });
    expect(root).toMatchObject({ form: "baca", gloss: "read", kind: "stem" });
    expect(r.value.analyses[0]?.surface).toBe("mem+?baca");
  });

  it("keeps every analysis when a word has two", async () => {
    const e = await loaded("states");
    const r = await e.analyze("membacanya");
    expect(r.ok && r.value.analyses.map((a) => a.id)).toEqual(["analysis-0", "analysis-1"]);
    expect(r.ok && r.value.analyses[1]?.morphs[0]?.gloss).toBe("AV2");
  });

  it("reports ok with no analyses as no-parse", async () => {
    const e = await loaded("indonesian");
    const r = await e.analyze("waefrathi");
    expect(r).toMatchObject({ ok: true, value: { status: "no-parse", analyses: [] } });
  });

  it("reports SKIPPED as invalid-shape", async () => {
    const e = await loaded("indonesian");
    const r = await e.analyze("xqzvk");
    expect(r).toMatchObject({ ok: true, value: { status: "invalid-shape", analyses: [] } });
  });

  it("reports CAP with the partial analyses", async () => {
    const e = await loaded("states");
    const r = await e.analyze("capword");
    expect(r).toMatchObject({ ok: true, value: { status: "cap", capped: true } });
    expect(r.ok && r.value.analyses).toHaveLength(1);
  });

  it("turns a server error into a Result error and stays ready", async () => {
    const e = await loaded("states");
    expect(await e.analyze("badparse")).toMatchObject({ ok: false, error: { code: "internal" } });
    expect(e.state.kind).toBe("ready");
  });
});

describe("ServeEngine light analysis", () => {
  it("returns status and signature without morphs", async () => {
    const e = await loaded("indonesian");
    const r = await e.analyze("membaca", { detail: "light" });
    expect(r).toMatchObject({
      ok: true,
      value: { detail: "light", status: "ok", signature: "+|mem+?baca", analyses: [] },
    });
  });

  it("maps signature - to no-parse and SKIPPED to invalid-shape", async () => {
    const e = await loaded("indonesian");
    expect(await e.analyze("waefrathi", { detail: "light" })).toMatchObject({
      value: { status: "no-parse", signature: "-" },
    });
    expect(await e.analyze("xqzvk", { detail: "light" })).toMatchObject({
      value: { status: "invalid-shape" },
    });
  });

  it("maps TIMEOUT and MEMCAP, and refuses an unknown status", async () => {
    const e = await loaded("states");
    expect(await e.analyze("slowword", { detail: "light" })).toMatchObject({
      value: { status: "timeout" },
    });
    expect(await e.analyze("bigword", { detail: "light" })).toMatchObject({
      value: { status: "memcap" },
    });
    expect(await e.analyze("odd", { detail: "light" })).toMatchObject({
      ok: false,
      error: { code: "bad_reply" },
    });
  });
});

describe("ServeEngine lifecycle", () => {
  it("goes loading, ready with the load time", async () => {
    const e = engine();
    const seen: EngineState["kind"][] = [];
    e.onStateChange((s) => seen.push(s.kind));
    expect(e.state.kind).toBe("idle");
    await e.loadProject(fixture("indonesian"));
    expect(seen).toEqual(["loading", "ready"]);
    expect(e.state).toMatchObject({ kind: "ready", loadMs: expect.any(Number) });
  });

  it("exposes the grammar identity from ready, and echoes it on results", async () => {
    const e = engine();
    await e.loadProject(fixture("indonesian"));
    expect(e.state).toMatchObject({
      kind: "ready",
      grammar: {
        grammarId: expect.stringMatching(/^pg1:[0-9a-f]{32}:[0-9a-f]{16}:0\.39\.23\+/),
        configHash: "76a74073e9e5bdb7",
        cacheable: true,
      },
      grammarIdParts: { semantic: expect.any(String), engineBuild: expect.any(String) },
      capabilities: expect.arrayContaining(["parse"]),
      engine: { version: "0.49.0" },
      limits: { workSteps: 5000000000, memMib: 100 },
    });
    const r = await e.analyze("membaca");
    expect(r).toMatchObject({ ok: true, value: { configHash: "76a74073e9e5bdb7" } });
    if (r.ok && e.state.kind === "ready") {
      expect(r.value.grammarId).toBe(e.state.grammar?.grammarId);
    }
  });

  it("leaves identity out when ready does not carry it", async () => {
    const e = engine();
    await e.loadProject(fixture("old-schema-free"));
    expect(e.state.kind).toBe("ready");
    expect(e.state).not.toHaveProperty("grammar");
  });

  it("goes to error on a fatal at load, with the server's code", async () => {
    const e = engine();
    const r = await e.loadProject(fixture("fatal"));
    expect(r).toMatchObject({ ok: false, error: { code: "grammar_load_failed" } });
    expect(e.state).toMatchObject({ kind: "error", error: { code: "grammar_load_failed" } });
  });

  it("refuses analyze before a project is loaded and rejects bad input", async () => {
    const e = engine();
    expect(await e.analyze("x")).toMatchObject({ ok: false, error: { code: "not_loaded" } });
    expect(await e.analyze("two words")).toMatchObject({ error: { code: "bad_request" } });
  });

  it("survives a crash mid-request: error state, then a restart on the next call", async () => {
    const e = await loaded("crash");
    expect(await e.analyze("ok1", { detail: "light" })).toMatchObject({ ok: true });
    const boom = await e.analyze("boom", { detail: "light" });
    expect(boom).toMatchObject({ ok: false, error: { code: "exited" } });
    expect(e.state.kind).toBe("error");
    const again = await e.analyze("ok1", { detail: "light" });
    expect(again).toMatchObject({ ok: true });
    expect(e.state.kind).toBe("ready");
  });

  it("answers concurrent calls in order through the one queue", async () => {
    const e = await loaded("indonesian");
    const rs = await Promise.all(
      ["membaca", "waefrathi", "xqzvk"].map((w) => e.analyze(w, { detail: "light" })),
    );
    expect(rs.map((r) => r.ok && r.value.status)).toEqual(["ok", "no-parse", "invalid-shape"]);
  });

  it("builds the serve command line with --guess=false unless asked", () => {
    const seen = (guess: boolean | undefined) =>
      new ServeEngine({
        command: "pangloss",
        ...(guess === undefined ? {} : { guess }),
      }).commandLine("/p/x.fwdata");
    expect(seen(undefined)).toEqual(["serve", "--project", "/p/x.fwdata", "--guess=false"]);
    expect(seen(true)).toEqual(["serve", "--project", "/p/x.fwdata", "--guess"]);
  });

  it("maps the config's limits to serve's flags", () => {
    const line = new ServeEngine({
      command: "pangloss",
      limits: { workSteps: 1000, timeMs: 2000, memMib: 64 },
    }).commandLine("/p/x.fwdata");
    expect(line).toEqual([
      "serve",
      "--project",
      "/p/x.fwdata",
      "--guess=false",
      "--work-cap",
      "1000",
      "--word-timeout-ms",
      "2000",
      "--word-mem-cap-mib",
      "64",
    ]);
  });

  it("shares one load between two calls for the same project", async () => {
    const e = engine();
    const states: string[] = [];
    e.onStateChange((s) => states.push(s.kind));
    const [a, b] = await Promise.all([
      e.loadProject(fixture("indonesian")),
      e.loadProject(fixture("indonesian")),
    ]);
    expect(a).toEqual({ ok: true, value: undefined });
    expect(b).toEqual({ ok: true, value: undefined });
    expect(states).toEqual(["loading", "ready"]);
  });

  it("stays idle when disposed during a load", async () => {
    const e = engine();
    const load = e.loadProject(fixture("indonesian"));
    await e.dispose();
    await load;
    expect(e.state).toEqual({ kind: "idle" });
  });
});

describe("ServeEngine.stemPreview (the Other... form)", () => {
  // Recorded on PanGloss v0.49.0 with PanGloss's own stems-guess.xml (scripts/record-transcript.mjs). FakePangloss answers
  // only a request that matches the recorded body key for key, so a parse here proves what went on the wire.
  const cls = {
    id: "sig_d076fd483498f32f374dfdf06ca6f4c854acc1c4d45e32ca9bff09db2ffb63b0",
    pos: { id: "posN", label: "N" },
    features: [],
    mpr: [],
    canonicalEncoding: "",
    entryCount: 1,
  };

  it("sends {word, stem, class: id} on the stems op and reads status and the choice's parse", async () => {
    const e = await loaded("stems");
    expect(await e.stemPreview("dad", "da", cls)).toEqual({
      ok: true,
      value: {
        parses: true,
        parse: { morphemes: ["da", "mrEd"], rootIndex: 0 },
        morphemeInfo: { mrEd: { form: "-d", kind: "suffix" } },
      },
    });
    expect(await e.stemPreview("dad", "d", cls)).toEqual({
      ok: true,
      value: { parses: false },
    });
  });

  it("reads a recorded proposal (one choice per stem, the whole word first, each with its ranked classes and parse) and a none", async () => {
    const e = await loaded("stems");
    const r = await e.stems(["dad", "zzzq", "ga"], { limit: 3 });
    expect(
      r.ok &&
        r.value.results[0]?.choices.map((c) => [
          c.stem,
          c.classes.length,
          c.parse.morphemes,
          c.morphemeInfo,
        ]),
    ).toEqual([
      ["dad", 2, ["dad"], {}],
      ["da", 1, ["da", "mrEd"], { mrEd: { form: "-d", kind: "suffix" } }],
    ]);
    expect(r.ok && r.value.results.map((x) => [x.word, x.status, x.choices.length])).toEqual([
      ["dad", "choices", 2],
      ["zzzq", "none", 0],
      ["ga", "accepted", 0],
    ]);
    expect(r.ok && r.value.complete).toBe(true);
  });

  it("answers a preview stopped at its deadline as the error `stopped`, never as a no", async () => {
    const e = await loaded("stems-stopped");
    const r = await e.stemPreview("slow", "s", cls);
    expect(!r.ok && r.error.code).toBe("stopped");
  });

  it("refuses an empty or whitespace word or stem before sending anything", async () => {
    const e = engine();
    for (const [w, s] of [
      ["", "x"],
      ["a b", "x"],
      ["a", ""],
      ["a", "x y"],
    ] as const) {
      const r = await e.stemPreview(w, s, cls);
      expect(!r.ok && r.error.code).toBe("bad_request");
    }
    // Nothing was sent, so no serve was started.
    expect(e.state.kind).toBe("idle");
  });

  it("answers unsupported_op where ready does not list stems", async () => {
    const e = await loaded("basic");
    const r = await e.stemPreview("kitabu", "kitab", cls);
    expect(!r.ok && r.error.code).toBe("unsupported_op");
  });
});

describe("ServeEngine.inventory (the grammar's stem classes)", () => {
  const withFlag = async (name: string, stemClasses: boolean): Promise<ServeEngine> => {
    const e = new ServeEngine({
      command: process.execPath,
      prefixArgs: [fake],
      readyTimeoutMs: 10_000,
      requestTimeoutMs: 5_000,
      ...(stemClasses ? { stemClasses } : {}),
    });
    engines.push(e);
    expect(await e.loadProject(fixture(name))).toEqual({ ok: true, value: undefined });
    return e;
  };

  it("sends {op:inventory} and maps the recorded stemClasses of a real grammar", async () => {
    const e = await withFlag("inventory-stem-classes", true);
    const r = await e.inventory();
    expect(r.ok && r.value.complete).toBe(true);
    const list = r.ok ? (r.value.stemClasses ?? []) : [];
    expect(list.map((c) => [c.pos?.label, c.entryCount, c.properNoun])).toEqual([
      ["V", 1, undefined],
      ["N", 1, undefined],
    ]);
    expect(list[1]?.id).toBe(
      "sig_d076fd483498f32f374dfdf06ca6f4c854acc1c4d45e32ca9bff09db2ffb63b0",
    );
  });

  it("keeps properNoun only when true (hand-written: no XML grammar carries it)", async () => {
    const e = await withFlag("inventory-proper-noun", true);
    const r = await e.inventory();
    const list = r.ok ? (r.value.stemClasses ?? []) : [];
    expect(list.map((c) => [c.pos?.label, c.entryCount, c.properNoun])).toEqual([
      ["noun", 3, undefined],
      ["verb", 9, undefined],
      ["noun", 1, true],
    ]);
  });

  it("reads a reply without stemClasses as undefined, not an empty list", async () => {
    const e = await withFlag("inventory-cannot-add", true);
    const r = await e.inventory();
    expect(r.ok && r.value.stemClasses).toBeUndefined();
    expect(r.ok && "stemClasses" in r.value).toBe(false);
  });

  it("gates on supportsOp(inventory), so grammars without stemClasses still expose featureAbbreviations", async () => {
    const e = await withFlag("inventory-cannot-add", false);
    const r = await e.inventory();
    expect(r.ok && r.value.stemClasses).toBeUndefined();
    expect(r.ok && r.value.featureAbbreviations?.standard.length).toBeGreaterThan(90);
  });

  it("answers unsupported_op when ready does not list inventory", async () => {
    const e = await withFlag("stems-stopped", true);
    const r = await e.inventory();
    expect(!r.ok && r.error.code).toBe("unsupported_op");
  });
});
