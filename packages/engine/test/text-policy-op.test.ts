import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  CachingEngine,
  EnginePool,
  type EngineState,
  FakeEngine,
  mapTextPolicy,
  NON_WORD_RULE_KEYS,
  ServeEngine,
  type TextPolicyRequest,
  type WordAnalysis,
} from "../src/index.ts";
import type { ServeResult } from "../src/serve-client.ts";

const fake = fileURLToPath(new URL("../src/fake-pangloss.ts", import.meta.url));
const recorded = fileURLToPath(new URL("./fixtures/text-policy.transcript.jsonl", import.meta.url));
const stamp = (c: string) => c.repeat(64);
const fmt = 'format = "pangloss-text-policy/v1"\n';
const doc = (rules: string, language?: string): string =>
  `${fmt}${language ? `language = "${language}"\n` : ""}\n[non_word_rules]\n${rules}`;

const engines: ServeEngine[] = [];
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(engines.splice(0).map((e) => e.dispose()));
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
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

/** The recorded policy answer's shape with the given workspace switches on (hand-made around a recorded reply). */
const policyBody = (on: string[], inputsStamp: string, over: Record<string, unknown> = {}) => {
  const rules: Record<string, unknown> = { allCapsMinLen: 2 };
  const origin: Record<string, string> = { allCapsMinLen: "default" };
  for (const k of NON_WORD_RULE_KEYS) {
    rules[k] = on.includes(k);
    origin[k] = on.includes(k) ? "workspace" : "default";
  }
  return {
    type: "result",
    op: "textPolicy",
    changed: true,
    hasPgpackBaseline: false,
    hasWorkspaceOverride: on.length > 0,
    inputsStamp,
    sourceSha256: "f".repeat(64),
    policy: {
      format: "pangloss-text-policy/v1",
      contactLanguages: { ordered: [] },
      nonWordRules: rules,
      normalization: { casePolicy: "preserve", equivalences: [], unicode: "nfc" },
      pack: {},
      segmentation: { joiners: [], strippableEdgeChars: [] },
    },
    provenance: {
      language: "default",
      contactLanguages: { ordered: "default" },
      nonWordRules: origin,
      normalization: {
        caseLocale: "default",
        casePolicy: "default",
        equivalences: "default",
        unicode: "default",
      },
      pack: { sha256: "default", url: "default" },
      segmentation: { joiners: "default", strippableEdgeChars: "default" },
    },
    ...over,
  };
};

/** A transcript written for the test: hand-made from serve-protocol.md (the recorded one is `text-policy.transcript.jsonl`). */
function transcript(capabilities: string[], entries: unknown[]): string {
  const dir = mkdtempSync(join(tmpdir(), "vern-textpolicy-"));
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

const entry = (document: string, response: Record<string, unknown>) => ({
  request: { op: "textPolicy", mode: "set", document },
  response,
});
const crash = {
  request: { op: "parse", word: "boom", traceDetails: true },
  response: { type: "crash", exitCode: 3 },
};

describe("mapTextPolicy", () => {
  const reply = (over: Record<string, unknown> = {}): ServeResult => ({
    id: "1",
    ...policyBody(["urls"], stamp("a")),
    type: "result" as const,
    ...over,
  });

  it("reads the recorded v0.52.0 answer: the eleven switches, the stamp and the provenance", () => {
    const lines = readFileSync(recorded, "utf8").trim().split("\n");
    const set = JSON.parse(lines[3] as string).response;
    const r = mapTextPolicy({ id: "1", ...set });
    expect(r).toMatchObject({
      ok: true,
      value: {
        changed: true,
        hasWorkspaceOverride: true,
        hasPgpackBaseline: false,
        policy: {
          format: "pangloss-text-policy/v1",
          nonWordRules: { urls: true, emails: true, camelCase: false, allCapsMinLen: 2 },
        },
        provenance: {
          nonWordRules: { urls: "workspace", emails: "workspace", mentions: "default" },
        },
      },
    });
    expect(r.ok && r.value.inputsStamp).toMatch(/^[0-9a-f]{64}$/);
  });

  it("keeps the language the policy names", () => {
    const r = mapTextPolicy(reply({ policy: { ...policyBody([], "x").policy, language: "swh" } }));
    expect(r.ok && r.value.policy.language).toBe("swh");
  });

  it("fails whole when a member is missing or mistyped", () => {
    const ok = policyBody([], stamp("a"));
    for (const bad of [
      { changed: "yes" },
      { hasPgpackBaseline: 1 },
      { hasWorkspaceOverride: undefined },
      { inputsStamp: 7 },
      { sourceSha256: undefined },
      { policy: "x" },
      { policy: { ...ok.policy, nonWordRules: { ...ok.policy.nonWordRules, urls: "yes" } } },
      { policy: { ...ok.policy, nonWordRules: { ...ok.policy.nonWordRules, allCapsMinLen: -1 } } },
      { policy: { ...ok.policy, format: 3 } },
      { provenance: { ...ok.provenance, language: "elsewhere" } },
      {
        provenance: {
          ...ok.provenance,
          nonWordRules: { ...ok.provenance.nonWordRules, urls: "nobody" },
        },
      },
    ])
      expect(mapTextPolicy(reply(bad)), JSON.stringify(bad).slice(0, 80)).toMatchObject({
        ok: false,
        error: { code: "bad_reply" },
      });
  });
});

describe("ServeEngine textPolicy", () => {
  it("replays the recorded v0.52.0 exchange: get, set, get, an unchanged set, refusals, clear", async () => {
    const e = engine();
    const states: EngineState[] = [];
    e.onStateChange((s) => states.push(s));
    expect(await e.loadProject(recorded)).toEqual({ ok: true, value: undefined });
    const base = e.state.kind === "ready" ? e.state.inputsStamp : undefined;

    const got = await e.textPolicy({ mode: "get" });
    expect(got).toMatchObject({ ok: true, value: { changed: false, hasWorkspaceOverride: false } });
    const switches = {
      mode: "set",
      document: `${fmt}\n[non_word_rules]\nurls = true\nemails = true\n`,
    } as const;
    const set = await e.textPolicy(switches);
    expect(set).toMatchObject({ ok: true, value: { changed: true, hasWorkspaceOverride: true } });
    // The new stamp is in the state, so what was checked is checked again.
    expect(e.state).toMatchObject({
      kind: "ready",
      inputsStamp: set.ok ? set.value.inputsStamp : "",
    });
    expect(set.ok && set.value.inputsStamp).not.toBe(base);
    // PanGloss's own check shows the rule at work, and the same stamp on the next `get`.
    expect(await e.textPolicy({})).toMatchObject({
      ok: true,
      value: { changed: false, hasWorkspaceOverride: true },
    });
    expect(await e.textPolicy(switches)).toMatchObject({ ok: true, value: { changed: false } });
    const seen = states.length;

    // A refused document is a bad_request and leaves the state alone.
    expect(
      await e.textPolicy({ mode: "set", document: `${fmt}\n[non_word_rules]\nurl = true\n` }),
    ).toMatchObject({ ok: false, error: { code: "bad_request" } });
    expect(
      await e.textPolicy({ mode: "set", document: 'format = "pangloss-word-lists/v2"\n' }),
    ).toMatchObject({
      ok: false,
      error: { code: "bad_request" },
    });
    expect(states.length).toBe(seen);

    const cleared = await e.textPolicy({ mode: "clear" });
    expect(cleared).toMatchObject({
      ok: true,
      value: { changed: true, hasWorkspaceOverride: false },
    });
    expect(e.state).toMatchObject({ inputsStamp: base });
    expect(await e.textPolicy({ mode: "clear" })).toMatchObject({
      ok: true,
      value: { changed: false },
    });
  });

  it("answers unsupported_op when ready does not list textPolicy, and not_loaded before a load", async () => {
    const e = engine();
    expect(await e.textPolicy({})).toMatchObject({ ok: false, error: { code: "not_loaded" } });
    expect(await e.loadProject(transcript(["check"], []))).toEqual({ ok: true, value: undefined });
    expect(await e.textPolicy({})).toMatchObject({ ok: false, error: { code: "unsupported_op" } });
  });

  it("refuses a request PanGloss would refuse, before asking", async () => {
    const e = engine();
    await e.loadProject(transcript(["textPolicy"], []));
    for (const bad of [
      { mode: "set" },
      { mode: "get", document: "x" },
      { mode: "clear", path: "/x" },
      { mode: "set", document: "x", path: "/y" },
      { mode: "toggle" },
      { document: 7 },
      { extra: true },
    ])
      expect(
        await e.textPolicy(bad as unknown as TextPolicyRequest),
        JSON.stringify(bad),
      ).toMatchObject({
        ok: false,
        error: { code: "bad_request" },
      });
  });

  it("keeps PanGloss's refusal for another language, with its reason", async () => {
    const xx = doc("urls = true\n", "xx");
    const path = transcript(
      ["textPolicy"],
      [
        entry(xx, {
          type: "error",
          code: "bad_request",
          message: "the policy is for xx",
          language: "xx",
          reason: "language",
        }),
      ],
    );
    const e = engine();
    await e.loadProject(path);
    expect(await e.textPolicy({ mode: "set", document: xx })).toMatchObject({
      ok: false,
      error: { code: "bad_request", reason: "language", language: "xx" },
    });
    expect(e.state).toMatchObject({ inputsStamp: stamp("0") });
  });

  it("sends the host's files at a start, before ready, and takes the last stamp into the first ready state", async () => {
    const a = doc("emails = true\n", "swh");
    const b = doc("urls = true\n", "sw");
    const path = transcript(
      ["textPolicy"],
      [entry(a, policyBody(["emails"], stamp("1"))), entry(b, policyBody(["urls"], stamp("2")))],
    );
    const e = engine({
      textPolicy: () => [
        { mode: "set", document: a },
        { mode: "set", document: b },
      ],
    });
    const states: EngineState[] = [];
    e.onStateChange((s) => states.push(s));
    expect(await e.loadProject(path)).toEqual({ ok: true, value: undefined });
    expect(e.state).toMatchObject({ kind: "ready", inputsStamp: stamp("2") });
    expect(states.map((s) => (s.kind === "ready" ? s.inputsStamp : s.kind))).toEqual([
      "loading",
      stamp("2"),
    ]);
  });

  it("logs and skips a file PanGloss refuses for its language; the load and the other files go on", async () => {
    const bad = doc("emails = true\n", "xx");
    const good = doc("urls = true\n", "swh");
    const path = transcript(
      ["textPolicy"],
      [
        entry(bad, {
          type: "error",
          code: "bad_request",
          message: "the policy is for xx",
          language: "xx",
          reason: "language",
        }),
        entry(good, policyBody(["urls"], stamp("1"))),
      ],
    );
    const log: string[] = [];
    const e = engine({
      textPolicy: () => [
        { mode: "set", document: bad },
        { mode: "set", document: good },
      ],
      onLog: (l) => log.push(l),
    });
    expect(await e.loadProject(path)).toEqual({ ok: true, value: undefined });
    expect(e.state).toMatchObject({ kind: "ready", inputsStamp: stamp("1") });
    expect(log.some((l) => l.includes("text policy not sent after start (language)"))).toBe(true);
  });

  it("does not fail the load when the host's read throws", async () => {
    const log: string[] = [];
    const e = engine({
      textPolicy: () => {
        throw new Error("disk gone");
      },
      onLog: (l) => log.push(l),
    });
    expect(await e.loadProject(transcript(["textPolicy"], []))).toEqual({
      ok: true,
      value: undefined,
    });
    expect(log.some((l) => l.includes("text policy not sent after start: disk gone"))).toBe(true);
  });

  it("sends nothing to a serve that does not list textPolicy", async () => {
    const e = engine({ textPolicy: () => [{ mode: "set", document: doc("urls = true\n") }] });
    expect(await e.loadProject(transcript(["check"], []))).toEqual({ ok: true, value: undefined });
    expect(e.state).toMatchObject({ inputsStamp: stamp("0") });
  });

  it("reads the files fresh at a respawn: an edit is sent, the earlier set is not, and a deleted file is not brought back", async () => {
    const seed = doc("urls = true\n", "swh");
    const later = doc("urls = true\nemails = true\n", "swh");
    const edited = doc("mentions = true\n", "swh");
    const path = transcript(
      ["parse", "textPolicy"],
      [
        entry(seed, policyBody(["urls"], stamp("1"))),
        entry(later, policyBody(["urls", "emails"], stamp("2"))),
        crash,
        entry(edited, policyBody(["mentions"], stamp("3"))),
      ],
    );
    const log: string[] = [];
    let onDisk: TextPolicyRequest[] = [{ mode: "set", document: seed }];
    const e = engine({ textPolicy: () => onDisk, onLog: (l) => log.push(l) });
    await e.loadProject(path);
    expect(e.state).toMatchObject({ inputsStamp: stamp("1") });
    expect(await e.textPolicy({ mode: "set", document: later })).toMatchObject({ ok: true });
    expect(e.state).toMatchObject({ inputsStamp: stamp("2") });

    // The serve dies and the file is edited meanwhile: the new serve gets the edit and never `later`, which would
    // answer stamp 2 (each recorded answer is used once per process).
    onDisk = [{ mode: "set", document: edited }];
    expect((await e.analyze("boom")).ok).toBe(false);
    await e.analyze("kitabu");
    expect(e.state).toMatchObject({ kind: "ready", inputsStamp: stamp("3") });
    expect(log.filter((l) => l.startsWith("serve: start")).length).toBe(2);
    expect(log.some((l) => l.includes("text policy not sent"))).toBe(false);

    // A file deleted while it was down is not resurrected: nothing is sent, the ready stamp stands.
    onDisk = [];
    await e.dispose();
    await e.loadProject(path);
    expect(e.state).toMatchObject({ kind: "ready", inputsStamp: stamp("0") });
  });

  it("without the option replays nothing after a crash: a policy set before is never sent again", async () => {
    const first = doc("urls = true\n", "swh");
    const path = transcript(
      ["parse", "textPolicy"],
      [entry(first, policyBody(["urls"], stamp("1"))), crash],
    );
    const log: string[] = [];
    const e = engine({ onLog: (l) => log.push(l) });
    await e.loadProject(path);
    await e.textPolicy({ mode: "set", document: first });
    expect(e.state).toMatchObject({ inputsStamp: stamp("1") });
    expect((await e.analyze("boom")).ok).toBe(false);
    await e.analyze("kitabu");
    // A fresh serve holds no workspace policy: its ready stamp, and no request was sent (none would match).
    expect(e.state).toMatchObject({ kind: "ready", inputsStamp: stamp("0") });
    expect(log.some((l) => l.includes("no_transcript_match"))).toBe(false);
  });
});

describe("textPolicy through the wrappers", () => {
  const word = (w: string): WordAnalysis => ({
    word: w,
    detail: "full",
    status: "ok",
    analyses: [],
    capped: false,
    guessed: false,
    workSteps: 0,
    elapsedMs: 0,
  });

  /** Reports a grammar identity, which the cache needs to remember anything. */
  class Counting extends FakeEngine {
    calls: string[] = [];
    override get state(): EngineState {
      const st = super.state;
      return st.kind === "ready"
        ? { ...st, grammar: { grammarId: "g1", configHash: "h1", cacheable: true } }
        : st;
    }
    override analyze(w: string, o?: Parameters<FakeEngine["analyze"]>[1]) {
      this.calls.push(w);
      return super.analyze(w, o);
    }
  }
  async function setup() {
    const inner = new Counting({ analyses: { a: word("a") }, known: [] });
    await inner.loadProject("/p");
    return { inner, e: new CachingEngine(inner) };
  }

  it("CachingEngine drops what it remembered when the policy changed, and only then", async () => {
    const { inner, e } = await setup();
    await e.analyze("a");
    await e.analyze("a");
    expect(inner.calls).toEqual(["a"]);

    const urls = { mode: "set", document: doc("urls = true\n") } as const;
    expect(await e.textPolicy(urls)).toMatchObject({ ok: true, value: { changed: true } });
    await e.analyze("a");
    expect(inner.calls).toEqual(["a", "a"]);

    // Nothing changed: the memory stays.
    expect(await e.textPolicy(urls)).toMatchObject({ ok: true, value: { changed: false } });
    await e.analyze("a");
    expect(inner.calls).toEqual(["a", "a"]);
    // A refusal drops nothing either.
    expect(await e.textPolicy({ mode: "set", document: "not toml = =" })).toMatchObject({
      ok: false,
    });
    await e.analyze("a");
    expect(inner.calls).toEqual(["a", "a"]);
    // A clear that changes something does.
    expect(await e.textPolicy({ mode: "clear" })).toMatchObject({
      ok: true,
      value: { changed: true },
    });
    await e.analyze("a");
    expect(inner.calls).toEqual(["a", "a", "a"]);
  });

  it("CachingEngine says unsupported_op over an engine without textPolicy", async () => {
    const bare = new FakeEngine({ analyses: {}, known: [] });
    Object.defineProperty(bare, "textPolicy", { value: undefined });
    expect(await new CachingEngine(bare).textPolicy({})).toMatchObject({
      ok: false,
      error: { code: "unsupported_op" },
    });
  });

  it("a pooled engine reaches the project's engine", async () => {
    const inner = new FakeEngine({ analyses: {}, known: [] });
    const pool = new EnginePool({ create: () => inner });
    const handle = pool.engine("/p");
    expect(
      await handle.textPolicy?.({ mode: "set", document: doc("emails = true\n") }),
    ).toMatchObject({
      ok: true,
      value: { changed: true, policy: { nonWordRules: { emails: true } } },
    });
    await handle.dispose();
  });
});

describe("FakeEngine textPolicy", () => {
  async function loaded(held?: string[]): Promise<FakeEngine> {
    const e = new FakeEngine({ analyses: {}, known: [], ...(held ? { heldLanguages: held } : {}) });
    await e.loadProject("/p");
    return e;
  }

  it("holds a workspace layer with per-key provenance and moves the inputsStamp", async () => {
    const e = await loaded();
    const before = e.state.kind === "ready" ? e.state.inputsStamp : "";
    const r = await e.textPolicy({
      mode: "set",
      document: doc("urls = true\nall_caps_min_len = 4\n"),
    });
    expect(r).toMatchObject({
      ok: true,
      value: {
        changed: true,
        hasWorkspaceOverride: true,
        policy: { nonWordRules: { urls: true, emails: false, allCapsMinLen: 4 } },
        provenance: {
          nonWordRules: { urls: "workspace", emails: "default", allCapsMinLen: "workspace" },
        },
      },
    });
    expect(e.state.kind === "ready" && e.state.inputsStamp).not.toBe(before);
    expect(
      await e.textPolicy({ mode: "set", document: doc("urls = true\nall_caps_min_len = 4\n") }),
    ).toMatchObject({ ok: true, value: { changed: false } });
    const gone = await e.textPolicy({ mode: "clear" });
    expect(gone).toMatchObject({ ok: true, value: { changed: true, hasWorkspaceOverride: false } });
    expect(e.state.kind === "ready" && e.state.inputsStamp).toBe(before);
    expect(e.textPolicyCalls).toHaveLength(3);
  });

  it("refuses a bad document, another language (reason language), and set without a document", async () => {
    const e = await loaded(["swh"]);
    expect(await e.textPolicy({ mode: "set", document: "x = =" })).toMatchObject({
      ok: false,
      error: { code: "bad_request" },
    });
    expect(await e.textPolicy({ mode: "set", document: doc("nope = true\n") })).toMatchObject({
      ok: false,
      error: { code: "bad_request" },
    });
    expect(await e.textPolicy({ mode: "set", document: doc("urls = true\n", "xx") })).toMatchObject(
      {
        ok: false,
        error: { code: "bad_request", reason: "language", language: "xx" },
      },
    );
    expect(
      await e.textPolicy({ mode: "set", document: doc("urls = true\n", "SWH") }),
    ).toMatchObject({ ok: true });
    expect(await e.textPolicy({ mode: "set" } as unknown as TextPolicyRequest)).toMatchObject({
      ok: false,
    });
  });

  it("is not_loaded before a load and unsupported_op without the capability", async () => {
    const fresh = new FakeEngine({ analyses: {}, known: [] });
    expect(await fresh.textPolicy({})).toMatchObject({ ok: false, error: { code: "not_loaded" } });
    const old = new FakeEngine({ analyses: {}, known: [], noTextPolicy: true });
    await old.loadProject("/p");
    expect(old.state.kind === "ready" && old.state.capabilities).not.toContain("textPolicy");
    expect(await old.textPolicy({})).toMatchObject({
      ok: false,
      error: { code: "unsupported_op" },
    });
  });
});
