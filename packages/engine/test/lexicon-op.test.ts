import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  type EngineState,
  FakeEngine,
  inactiveNotice,
  type LexiconDocument,
  type LexiconReport,
  lexiconContent,
  mapLexicon,
  refusalNotice,
  ServeEngine,
  ServeError,
  toWire,
  validateLexiconDocument,
} from "../src/index.ts";
import type { ServeResult } from "../src/serve-client.ts";

// biome-ignore lint/suspicious/noExplicitAny: tests poke a raw JSON document at any depth
type Raw = any;

// lexicon.transcript.jsonl was recorded on the real v0.54.0 binary (scripts/record-transcript.mjs, requests in
// fixtures/requests/lexicon.requests.jsonl) on a copy of the MIT conformance witness; the live test replays it.
const fake = fileURLToPath(new URL("../src/fake-pangloss.ts", import.meta.url));
const fixturePath = fileURLToPath(new URL("./fixtures/lexicon.transcript.jsonl", import.meta.url));
const lines = readFileSync(fixturePath, "utf8")
  .trim()
  .split("\n")
  .map((l) => JSON.parse(l) as Raw);
/** The fixture's documents by the stem of their first entry: Active (ga), Inactive (kitab), Invalid (dup). */
const docs = Object.fromEntries(
  lines
    .filter((l) => l.request?.op === "lexicon" && l.request.document.grammarName === "w")
    .map((l) => [
      l.request.document.sourceGrammarFingerprint !== ""
        ? "Exact"
        : { ga: "Active", kitab: "Inactive", dup: "Invalid" }[
            l.request.document.entries[0].stem as string
          ],
      l.request.document as LexiconDocument,
    ]),
) as Record<"Active" | "Inactive" | "Invalid" | "Exact", LexiconDocument>;
/** The `grammarFingerprint` PanGloss answered, recorded; the Exact document carries it. */
const FINGERPRINT = docs.Exact.sourceGrammarFingerprint;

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
async function loaded(over: Partial<ConstructorParameters<typeof ServeEngine>[0]> = {}) {
  const e = engine(over);
  expect(await e.loadProject(fixturePath)).toEqual({ ok: true, value: undefined });
  return e;
}

const report = (over: Partial<LexiconReport> = {}): LexiconReport => ({
  revision: "rev_1",
  changed: true,
  exactMatch: true,
  compatibleMigration: false,
  inactiveEntries: [],
  supersededEntries: [],
  grammarFingerprint: FINGERPRINT,
  entryCount: 1,
  inactive: [],
  truncated: false,
  ...over,
});

describe("the recorded fixture documents are schemaVersion 2", () => {
  it("round trip through the strict validator and toWire unchanged, but the duplicate id is refused by vern too", () => {
    for (const d of [docs.Active, docs.Inactive, docs.Exact]) {
      const v = validateLexiconDocument(d);
      expect(v.ok).toBe(true);
      expect(toWire(d)).toEqual(d);
    }
    expect(validateLexiconDocument(docs.Invalid).ok).toBe(false);
  });
});

describe("ServeEngine lexicon: the typed answer", () => {
  it("returns the report with inactive stems, counts and the migration flags", async () => {
    const e = await loaded();
    const stamp = "1687256fbab8d0ae1233ccf9d18493c7ff44c2635e80d825bd13ce7a360a94fb";
    const ok = await e.lexicon(docs.Active);
    expect(ok).toEqual({
      ok: true,
      value: report({ exactMatch: false, compatibleMigration: true, inputsStamp: stamp }),
    });
    // The fingerprint PanGloss answers is the one a document for this grammar carries: sent back, it is exact.
    const exact = await e.lexicon(docs.Exact);
    expect(exact).toEqual({
      ok: true,
      value: report({
        revision: "rev_3",
        exactMatch: true,
        compatibleMigration: false,
        inputsStamp: stamp,
      }),
    });
    const bad = await e.lexicon(docs.Inactive);
    expect(bad.ok && bad.value).toMatchObject({
      compatibleMigration: false,
      entryCount: 1,
      inactiveEntries: ["pgl_AAAAAAAAAAAAAAAAAAAAAA"],
      inactive: [{ id: "pgl_AAAAAAAAAAAAAAAAAAAAAA", stem: "kitab" }],
      truncated: false,
    });
    // Recorded: the stem is not a shape the witness takes, and its class is not the grammar's.
    expect(bad.ok && bad.value.inactive[0]?.diagnostics).toEqual([
      "invalidShape",
      expect.stringMatching(/^missingSignature:sig_/),
    ]);
  });

  it("sends exactly the v2 keys: a document with stray keys still matches the recorded request", async () => {
    const e = await loaded();
    const dirty = structuredClone(docs.Active) as Raw;
    dirty.ui = { open: true };
    dirty.signatures[0].properNoun = true;
    dirty.signatures[0].entry_count = 1;
    dirty.entries[0].selected = true;
    const r = await e.lexicon(dirty as LexiconDocument);
    expect(r.ok).toBe(true);
  });

  it("keeps a refusal's reason and supported on the error", async () => {
    const e = await loaded();
    const r = await e.lexicon(docs.Invalid);
    expect(r).toMatchObject({
      ok: false,
      error: { code: "lexicon_invalid", reason: "duplicate_entry_id" },
    });
  });

  it("refuses a reply that is not a report (bad_reply), never half-reads it", () => {
    const reply = (extra: Record<string, unknown>): ServeResult => ({
      id: "1",
      type: "result",
      ...extra,
    });
    const good = { ...report() } as Record<string, unknown>;
    expect(mapLexicon(reply(good))).toMatchObject({ ok: true });
    const { entryCount: _e, ...noCount } = good;
    expect(mapLexicon(reply(noCount))).toMatchObject({ ok: false, error: { code: "bad_reply" } });
    expect(mapLexicon(reply({ ...good, inactive: [{ id: "x" }] }))).toMatchObject({
      ok: false,
      error: { code: "bad_reply" },
    });
    expect(mapLexicon(reply({ ...good, exactMatch: "yes" }))).toMatchObject({ ok: false });
    // The grammar's fingerprint (PanGloss #1129) may be absent or empty from another PanGloss: the report is kept.
    const { grammarFingerprint: _f, ...noFingerprint } = good;
    const kept = mapLexicon(reply(noFingerprint));
    expect(kept.ok && kept.value.entryCount).toBe(1);
    expect(kept.ok && kept.value.grammarFingerprint).toBeUndefined();
    const empty = mapLexicon(reply({ ...good, grammarFingerprint: "" }));
    expect(empty.ok && empty.value.grammarFingerprint).toBeUndefined();
    expect(mapLexicon(reply({ ...good, grammarFingerprint: 7 }))).toMatchObject({ ok: false });
  });

  it("reads inputsStamp on mapLexicon when present and omits it when absent or mistyped", () => {
    const stamp = "b".repeat(64);
    const reply = (extra: Record<string, unknown>): ServeResult => ({
      id: "1",
      type: "result",
      ...report(),
      ...extra,
    });
    const withStamp = mapLexicon(reply({ inputsStamp: stamp }));
    expect(withStamp.ok && withStamp.value.inputsStamp).toBe(stamp);
    const withoutStamp = mapLexicon(reply({}));
    expect(withoutStamp.ok && "inputsStamp" in withoutStamp.value).toBe(false);
    const mistyped = mapLexicon(reply({ inputsStamp: 123 }));
    expect(mistyped.ok && "inputsStamp" in mistyped.value).toBe(false);
  });

  it("updates ready.inputsStamp from resent lexicon on load, and updates state + notifies listeners on lexicon()", async () => {
    const stampReady = "0".repeat(64);
    const stampResent = "1".repeat(64);
    const stampNext = "2".repeat(64);
    const dir = mkdtempSync(join(tmpdir(), "vern-lex-stamp-"));
    dirs.push(dir);
    const path = join(dir, "t.jsonl");
    const lexReply = (revision: string, inputsStamp: string) => ({
      type: "result",
      op: "lexicon",
      revision,
      changed: true,
      exactMatch: true,
      compatibleMigration: false,
      inactiveEntries: [],
      supersededEntries: [],
      grammarFingerprint: FINGERPRINT,
      entryCount: 1,
      inactive: [],
      truncated: false,
      inputsStamp,
    });
    const transcript = [
      { type: "transcript", pin: "test", schema: "pangloss.serve", schemaVersion: 4 },
      {
        type: "ready",
        schema: "pangloss.serve",
        schemaVersion: 4,
        loadMs: 1,
        diagnostics: [],
        capabilities: ["lexicon"],
        inputsStamp: stampReady,
      },
      {
        request: { op: "lexicon", document: toWire(docs.Active) },
        response: lexReply("rev_1", stampResent),
      },
      {
        request: { op: "lexicon", document: toWire(docs.Exact) },
        response: lexReply("rev_2", stampNext),
      },
      {
        request: { op: "lexicon", document: toWire(docs.Exact) },
        response: lexReply("rev_2", stampNext),
      },
    ];
    writeFileSync(path, `${transcript.map((l) => JSON.stringify(l)).join("\n")}\n`);
    const states: EngineState[] = [];
    const e = engine({ lexicon: () => docs.Active });
    e.onStateChange((s) => states.push(s));
    expect(await e.loadProject(path)).toEqual({ ok: true, value: undefined });
    expect(e.state).toMatchObject({ kind: "ready", inputsStamp: stampResent });
    expect(states.map((s) => (s.kind === "ready" ? s.inputsStamp : s.kind))).toEqual([
      "loading",
      stampResent,
    ]);
    // What the host compares a changed roots file with (#689).
    expect(e.sentLexicon()).toEqual({ content: lexiconContent(docs.Active) });

    const r1 = await e.lexicon(docs.Exact);
    expect(r1.ok && r1.value.inputsStamp).toBe(stampNext);
    expect(e.state).toMatchObject({ kind: "ready", inputsStamp: stampNext });
    expect(states.at(-1)).toMatchObject({ kind: "ready", inputsStamp: stampNext });
    const countAfterChange = states.length;

    // A reply with the same inputsStamp does not emit a redundant state change.
    const r2 = await e.lexicon(docs.Exact);
    expect(r2.ok && r2.value.inputsStamp).toBe(stampNext);
    expect(states.length).toBe(countAfterChange);
    expect(e.sentLexicon()).toEqual({ content: lexiconContent(docs.Exact) });
    await e.dispose();
    expect(e.sentLexicon()).toBeUndefined();
  });

  it("an engine with no project loaded answers not_loaded", async () => {
    const e = engine();
    expect(await e.lexicon(docs.Active)).toMatchObject({
      ok: false,
      error: { code: "not_loaded" },
    });
  });
});

describe("what the user is told", () => {
  it("names each inactive stem, why, and what to do", () => {
    const n = inactiveNotice(
      report({
        inactiveEntries: ["a", "b"],
        inactive: [
          { id: "a", stem: "kitab", diagnostics: ["invalidShape"] },
          { id: "b", stem: "mtu", diagnostics: ["missingSignature:sig_x"] },
        ],
      }),
    );
    expect(n).toBe(
      "PanGloss cannot use 2 of your added stems: kitab (the stem does not fit the class's shape), mtu (the grammar no longer has this class). They add no root until the grammar has the class or you fix or remove them (Edit added words).",
    );
  });

  it("says how many more when the list is cut, and nothing when all are active", () => {
    const ids = Array.from({ length: 103 }, (_, i) => `id${i}`);
    const n = inactiveNotice(
      report({
        inactiveEntries: ids,
        inactive: ids.slice(0, 100).map((id) => ({ id, stem: id, diagnostics: ["invalidShape"] })),
        truncated: true,
      }),
    );
    expect(n).toContain("PanGloss cannot use 103 of your added stems");
    expect(n).toContain("and 3 more");
    expect(inactiveNotice(report())).toBeUndefined();
    // A superseded entry is now in the official lexicon, not a failure.
    expect(inactiveNotice(report({ supersededEntries: ["x"] }))).toBeUndefined();
  });

  it("shows the reason of each refusal code", () => {
    expect(
      refusalNotice({
        code: "lexicon_invalid",
        message: "entry pgl_x repeats an id.",
        reason: "duplicate_entry_id",
      }),
    ).toBe(
      "PanGloss refused the roots file as not valid (duplicate_entry_id): entry pgl_x repeats an id. Open it with Edit added words and fix or remove the entry.",
    );
    expect(
      refusalNotice({ code: "lexicon_schema_unsupported", message: "schema 1", supported: 2 }),
    ).toBe(
      "PanGloss reads roots files of schema version 2 only: schema 1. Recreate the roots file.",
    );
    expect(
      refusalNotice({
        code: "lexicon_grammar_mismatch",
        message: "Tam is not Swh",
        reason: "grammar_name",
      }),
    ).toBe(
      "The roots file is for another grammar (grammar_name): Tam is not Swh. Recreate it for this project.",
    );
    expect(refusalNotice({ code: "lexicon_unavailable", message: "two parts of speech" })).toBe(
      "This grammar cannot hold added stems: two parts of speech.",
    );
    expect(refusalNotice({ code: "unsupported_op", message: "no lexicon" })).toBe(
      "PanGloss did not take the roots (no lexicon); they are saved in the roots file.",
    );
  });

  it("ServeError carries reason and supported", () => {
    const e = new ServeError("lexicon_invalid", "m", { reason: "r", supported: 2 });
    expect([e.reason, e.supported]).toEqual(["r", 2]);
  });

  it("tells the host about inactive stems when the roots are resent at a start", async () => {
    const seen: (string | undefined)[] = [];
    const logs: string[] = [];
    await loaded({
      lexicon: () => docs.Inactive,
      onLexiconResent: (n) => seen.push(n),
      onLog: (l) => logs.push(l),
    });
    expect(seen.at(-1)).toContain("PanGloss cannot use 1 of your added stems: kitab");
  });

  it("tells the host the refusal's reason when the resent roots are refused", async () => {
    const seen: (string | undefined)[] = [];
    await loaded({ lexicon: () => docs.Invalid, onLexiconResent: (n) => seen.push(n) });
    expect(seen.at(-1)).toContain("(duplicate_entry_id)");
  });

  it("does not hold a refused document that was sent twice at once", async () => {
    const e = await loaded();
    expect((await e.lexicon(docs.Active)).ok).toBe(true);
    const twice = await Promise.all([e.lexicon(docs.Invalid), e.lexicon(docs.Invalid)]);
    expect(twice.map((r) => r.ok)).toEqual([false, false]);
    expect(e.sentLexicon()?.content).toBe(lexiconContent(docs.Active));
  });

  it("a clean resend, even a compatible migration, shows nothing", async () => {
    const seen: (string | undefined)[] = [];
    const logs: string[] = [];
    await loaded({
      lexicon: () => docs.Active,
      onLexiconResent: (n) => seen.push(n),
      onLog: (l) => logs.push(l),
    });
    expect(seen.at(-1)).toBeUndefined();
    expect(logs.join("\n")).toContain("compatible migration");
  });
});

describe("FakeEngine lexicon", () => {
  it("answers a report, and lists the stems named in inactiveStems as inactive", async () => {
    const f = new FakeEngine({ analyses: {}, known: [], stems: {}, inactiveStems: ["ga"] });
    await f.loadProject("p");
    const r = await f.lexicon(docs.Active);
    expect(r.ok && r.value).toMatchObject({
      entryCount: 1,
      inactiveEntries: ["pgl_AAAAAAAAAAAAAAAAAAAAAA"],
      inactive: [{ stem: "ga" }],
    });
  });
});
