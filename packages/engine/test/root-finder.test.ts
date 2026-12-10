import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  acceptRoots,
  type ClassSignature,
  candidateKey,
  emptyDocument,
  FakeEngine,
  factsOfClass,
  filterUnknownWords,
  grammarFingerprint,
  groupCandidates,
  type LexiconDocument,
  posSignature,
  proposeStems,
  readRoots,
  ServeEngine,
  type StemChoice,
  supportsOp,
  type WordProposal,
} from "../src/index.ts";
import type { ServeResult } from "../src/serve-client.ts";
import { mapStemPreview, mapWordStems } from "../src/stems.ts";

const NOUN = posSignature({ id: "n", label: "noun" }, 3);
const VERB = posSignature({ id: "v", label: "verb" }, 2);
const choice = (stem: string, cls: ClassSignature = NOUN, prefix = ""): StemChoice => ({
  stem,
  class: cls,
  parse: { morphemes: [prefix, stem], rootIndex: 1 },
});
const prop = (word: string, count: number, ...choices: StemChoice[]): WordProposal => ({
  word,
  count,
  choices,
});

describe("groupCandidates", () => {
  it("groups by (NFC stem, class id) across words and ranks by words then tokens", () => {
    const rows = groupCandidates([
      prop("kitabu", 2, choice("kitab"), choice("kit", VERB)),
      prop("kitabuni", 1, choice("kitab")),
      prop("vitabu", 9, choice("tab")),
      prop("kiti", 10, choice("kit", VERB)),
    ]);
    expect(
      rows.map((r) => [r.stem, r.class.id === NOUN.id ? "N" : "V", r.wordCount, r.tokens]),
    ).toEqual([
      ["kit", "V", 2, 12],
      ["kitab", "N", 2, 3],
      ["tab", "N", 1, 9],
    ]);
    expect(rows[0]?.words.map((w) => w.word)).toEqual(["kiti", "kitabu"]);
  });

  it("treats a decomposed and a composed stem as one row, and the same stem in two classes as two", () => {
    const rows = groupCandidates([
      prop("a", 1, choice("é")),
      prop("b", 1, choice("é")),
      prop("c", 1, choice("é", VERB)),
    ]);
    expect(rows).toHaveLength(2);
    expect(rows[0]?.stem).toBe("é");
    expect(rows[0]?.wordCount).toBe(2);
    expect(candidateKey("é", NOUN.id)).toBe(candidateKey("é", NOUN.id));
  });

  it("counts a word once per row even when it proposes the row twice", () => {
    const rows = groupCandidates([
      prop("w", 4, choice("s", NOUN, "first"), choice("s", NOUN, "second")),
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ wordCount: 1, tokens: 4 });
    expect(rows[0]?.words[0]?.parse.morphemes).toEqual(["first", "s"]);
  });

  it("is the same for any input order of equal rows", () => {
    const a = groupCandidates([prop("x", 1, choice("b")), prop("y", 1, choice("a"))]);
    const b = groupCandidates([prop("y", 1, choice("a")), prop("x", 1, choice("b"))]);
    expect(a.map((r) => r.stem)).toEqual(["a", "b"]);
    expect(b.map((r) => r.stem)).toEqual(["a", "b"]);
  });
});

describe("proposeStems", () => {
  const table = (n: number) =>
    Object.fromEntries(Array.from({ length: n }, (_, i) => [`w${i}`, [choice(`s${i}`)]]));
  const words = (n: number) => Array.from({ length: n }, (_, i) => `w${i}`);

  it("chunks the words, keeps input order and sends the limit", async () => {
    const e = new FakeEngine({ analyses: {}, known: [], stems: table(7) });
    await e.loadProject("p");
    const seen: string[][] = [];
    const r = await proposeStems(e, words(7), {
      chunk: 3,
      limit: 5,
      onChunk: (c) => seen.push(c.map((x) => x.word)),
    });
    expect(r.ok && r.value.results.map((x) => x.word)).toEqual(words(7));
    expect(e.stemsCalls.map((c) => c.words.length)).toEqual([3, 3, 1]);
    expect(e.stemsCalls.every((c) => c.limit === 5)).toBe(true);
    expect(seen).toEqual([["w0", "w1", "w2"], ["w3", "w4", "w5"], ["w6"]]);
  });

  it("resumes after a stopped prefix with the words not yet answered", async () => {
    const e = new FakeEngine({ analyses: {}, known: [], stems: table(7), stemsPerCall: 2 });
    await e.loadProject("p");
    const r = await proposeStems(e, words(7), { chunk: 5 });
    expect(r.ok && r.value.results.map((x) => x.word)).toEqual(words(7));
    expect(e.stemsCalls.map((c) => c.words)).toEqual([
      ["w0", "w1", "w2", "w3", "w4"],
      ["w2", "w3", "w4", "w5", "w6"],
      ["w4", "w5", "w6"],
      ["w6"],
    ]);
    expect(r.ok && r.value.stopReason).toBe("deadline");
    expect(r.ok && r.value.undecided).toEqual([]);
  });

  it("keeps the first stop reason, not the last", async () => {
    const reasons = ["deadline", "work_limit"];
    const engine = {
      stems: async (ws: string[]) => ({
        ok: true as const,
        value: {
          results: [],
          complete: false,
          stopReason: reasons.shift() ?? "deadline",
          ...{ ws },
        },
      }),
    };
    const r = await proposeStems(engine, ["a", "b"], { chunk: 1 });
    expect(r.ok && r.value.stopReason).toBe("deadline");
    expect(r.ok && r.value.undecided).toEqual(["a", "b"]);
  });

  it("marks a word undecided when a request stops with nothing finished, and goes on", async () => {
    const e = new FakeEngine({ analyses: {}, known: [], stems: table(3), stemsPerCall: 0 });
    await e.loadProject("p");
    const r = await proposeStems(e, words(3), { chunk: 2 });
    expect(r.ok && r.value.undecided).toEqual(["w0", "w1", "w2"]);
    expect(r.ok && r.value.results).toEqual([]);
  });

  it("stops when aborted, keeping what finished", async () => {
    const e = new FakeEngine({ analyses: {}, known: [], stems: table(6) });
    await e.loadProject("p");
    const ac = new AbortController();
    const r = await proposeStems(e, words(6), {
      chunk: 2,
      signal: ac.signal,
      onChunk: () => ac.abort(),
    });
    expect(r.ok && r.value.cancelled).toBe(true);
    expect(r.ok && r.value.results.map((x) => x.word)).toEqual(["w0", "w1"]);
  });

  it("returns an engine error as the error, not a partial list", async () => {
    const e = new FakeEngine({ analyses: {}, known: [] });
    await e.loadProject("p");
    const r = await proposeStems(e, words(2));
    expect(r).toMatchObject({ ok: false, error: { code: "unsupported_op" } });
  });
});

describe("capability gating", () => {
  it("lists stems and lexicon only for a fake that has them", async () => {
    const none = new FakeEngine({ analyses: {}, known: [] });
    await none.loadProject("p");
    expect(supportsOp(none, "stems")).toBe(false);
    expect(supportsOp(none, "lexicon")).toBe(false);
    expect(await none.lexicon(emptyDocument("G", "", null))).toMatchObject({
      ok: false,
      error: { code: "unsupported_op" },
    });
    const stems = new FakeEngine({ analyses: {}, known: [], stems: {} });
    await stems.loadProject("p");
    expect(supportsOp(stems, "stems")).toBe(true);
    expect(supportsOp(stems, "lexicon")).toBe(true);
  });
});

describe("mapWordStems (the #1090 wire, one word a request)", () => {
  const reply = (extra: Record<string, unknown>): ServeResult => ({
    id: "1",
    type: "result",
    op: "stems",
    word: "a",
    form: "written",
    complete: true,
    ...extra,
  });
  const choiceRaw = { stem: "s", class: NOUN, parse: { morphemes: ["s", "x"], rootIndex: 0 } };

  it("maps choices, the no-choice statuses and a stopped word", () => {
    expect(mapWordStems(reply({ status: "choices", choices: [choiceRaw] }), "a")).toMatchObject({
      ok: true,
      value: {
        kind: "done",
        choices: [{ stem: "s", parse: { morphemes: ["s", "x"], rootIndex: 0 } }],
      },
    });
    for (const status of ["none", "accepted", "unavailable"])
      expect(mapWordStems(reply({ status, choices: [] }), "a")).toEqual({
        ok: true,
        value: { kind: "done", choices: [] },
      });
    expect(mapWordStems(reply({ complete: false, stopReason: "deadline" }), "a")).toEqual({
      ok: true,
      value: { kind: "stopped", stopReason: "deadline" },
    });
  });

  it("refuses a reply for another word, an unknown status, a choice without a class, the old {surface, morphs} parse and a bad rootIndex", () => {
    expect(mapWordStems(reply({ status: "none", choices: [], word: "b" }), "a").ok).toBe(false);
    expect(mapWordStems(reply({ status: "maybe" }), "a").ok).toBe(false);
    const noClass = { stem: "s", parse: choiceRaw.parse };
    expect(mapWordStems(reply({ status: "choices", choices: [noClass] }), "a")).toMatchObject({
      ok: false,
      error: { code: "bad_reply" },
    });
    const old = { ...choiceRaw, parse: { surface: "s", morphs: [{ form: "s" }] } };
    expect(mapWordStems(reply({ status: "choices", choices: [old] }), "a").ok).toBe(false);
    const badIndex = { ...choiceRaw, parse: { morphemes: ["s"], rootIndex: 1 } };
    expect(mapWordStems(reply({ status: "choices", choices: [badIndex] }), "a").ok).toBe(false);
  });
});

describe("ServeEngine stems and lexicon", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  const script = (caps: string[], log: string) => `const fs=require("fs");
console.log(JSON.stringify({type:"ready",schema:"pangloss.serve",schemaVersion:4,loadMs:1,diagnostics:[],capabilities:${JSON.stringify(caps)}}));
require("readline").createInterface({input:process.stdin}).on("line",l=>{
  const r=JSON.parse(l);fs.appendFileSync(${JSON.stringify(log)},l+"\\n");
  if(r.op==="stems")console.log(JSON.stringify({id:r.id,type:"result",op:"stems",word:r.word,form:"written",complete:true,
    status:"choices",choices:[{stem:r.word.slice(0,2),class:${JSON.stringify(NOUN)},parse:{morphemes:[r.word.slice(0,2)],rootIndex:0}}]}));
  else if(r.op==="lexicon")console.log(JSON.stringify({id:r.id,type:"result",op:"lexicon",revision:"rev_1",changed:true,exactMatch:true,compatibleMigration:false,inactiveEntries:[],supersededEntries:[],entryCount:0,inactive:[]}));
  else console.log(JSON.stringify({id:r.id,type:"result",op:r.op}))})`;

  async function serve(caps: string[]) {
    const dir = mkdtempSync(join(tmpdir(), "vern-stems-"));
    dirs.push(dir);
    const log = join(dir, "log");
    writeFileSync(log, "");
    const e = new ServeEngine({
      command: process.execPath,
      prefixArgs: ["-e", script(caps, log), "--"],
      readyTimeoutMs: 10_000,
      requestTimeoutMs: 5_000,
    });
    await e.loadProject("ignored");
    return { e, log, done: () => e.dispose() };
  }

  it("sends one {word} a request (no words, no limit), and refuses over 500 words or a bad limit before sending", async () => {
    const s = await serve(["stems", "lexicon"]);
    const r = await s.e.stems(["abc", "xyz"], { limit: 2 });
    expect(r.ok && r.value.results.map((x) => x.choices[0]?.stem)).toEqual(["ab", "xy"]);
    expect(
      readFileSync(s.log, "utf8")
        .trim()
        .split("\n")
        .map((l) => {
          const { id: _id, ...rest } = JSON.parse(l);
          return rest;
        }),
    ).toEqual([
      { op: "stems", word: "abc" },
      { op: "stems", word: "xyz" },
    ]);
    expect(await s.e.stems(Array.from({ length: 501 }, (_, i) => `w${i}`))).toMatchObject({
      ok: false,
      error: { code: "bad_request" },
    });
    expect(await s.e.stems(["a"], { limit: 6 })).toMatchObject({
      ok: false,
      error: { code: "bad_request" },
    });
    expect(readFileSync(s.log, "utf8").trim().split("\n")).toHaveLength(2);
    await s.done();
  });

  it("sends the lexicon again at every start of a serve that lists it, before the next request", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vern-stems-"));
    dirs.push(dir);
    const log = join(dir, "log");
    writeFileSync(log, "");
    const doc = emptyDocument("G", "sha256_x", null);
    let held: LexiconDocument | undefined = doc;
    const e = new ServeEngine({
      command: process.execPath,
      prefixArgs: ["-e", script(["check", "lexicon"], log), "--"],
      readyTimeoutMs: 10_000,
      requestTimeoutMs: 5_000,
      lexicon: () => held,
    });
    await e.loadProject("ignored");
    // A respawn: the pool or a crash starts a fresh serve with no overlay.
    await e.loadProject("ignored2");
    const sent = () =>
      readFileSync(log, "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l) as { op: string; document?: unknown })
        .filter((r) => r.op === "lexicon");
    expect(sent().map((r) => r.op)).toEqual(["lexicon", "lexicon"]);
    expect(sent()[1]?.document).toEqual(doc);
    held = undefined;
    await e.loadProject("ignored3");
    expect(sent()).toHaveLength(2);
    await e.dispose();
    // A serve that does not list lexicon is never sent one.
    const bare = new ServeEngine({
      command: process.execPath,
      prefixArgs: ["-e", script(["check"], log), "--"],
      readyTimeoutMs: 10_000,
      lexicon: () => doc,
    });
    await bare.loadProject("x");
    expect(sent()).toHaveLength(2);
    await bare.dispose();
  });

  it("tells the host when a restart's resent lexicon is refused, and when it is taken", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vern-stems-"));
    dirs.push(dir);
    const refusing = `console.log(JSON.stringify({type:"ready",schema:"pangloss.serve",schemaVersion:4,loadMs:1,diagnostics:[],capabilities:["lexicon"]}));
require("readline").createInterface({input:process.stdin}).on("line",l=>{const r=JSON.parse(l);
console.log(JSON.stringify(process.env.REFUSE?{id:r.id,type:"error",code:"lexicon_grammar_mismatch",reason:"grammar_name",message:"grammar name mismatch"}:{id:r.id,type:"result",op:r.op,revision:"rev_1",changed:true,exactMatch:true,compatibleMigration:false,inactiveEntries:[],supersededEntries:[],entryCount:0,inactive:[]}))})`;
    const seen: (string | undefined)[] = [];
    const logs: string[] = [];
    const e = new ServeEngine({
      command: process.execPath,
      prefixArgs: ["-e", refusing, "--"],
      readyTimeoutMs: 10_000,
      requestTimeoutMs: 5_000,
      lexicon: () => emptyDocument("G", "sha256_x", null),
      onLexiconResent: (r) => seen.push(r),
      onLog: (l) => logs.push(l),
    });
    await e.loadProject("a");
    process.env.REFUSE = "1";
    try {
      await e.loadProject("b");
    } finally {
      delete process.env.REFUSE;
    }
    expect(seen).toEqual([
      undefined,
      "The roots file is for another grammar (grammar_name): grammar name mismatch. Recreate it for this project.",
    ]);
    expect(logs.join("\n")).toContain("lexicon not resent after start: grammar name mismatch");
    await e.dispose();
  });

  it("clears a shown refusal when the roots file is gone at a restart, and when the engine stops", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vern-stems-"));
    dirs.push(dir);
    const log = join(dir, "log");
    writeFileSync(log, "");
    let held: LexiconDocument | undefined;
    const seen: (string | undefined)[] = [];
    const e = new ServeEngine({
      command: process.execPath,
      prefixArgs: ["-e", script(["lexicon"], log), "--"],
      readyTimeoutMs: 10_000,
      requestTimeoutMs: 5_000,
      lexicon: () => held,
      onLexiconResent: (r) => seen.push(r),
    });
    await e.loadProject("a");
    expect(seen).toEqual([undefined]);
    await e.dispose();
    expect(seen).toEqual([undefined, undefined]);
  });

  it("sends the lexicon document inline, and answers unsupported_op without the capability", async () => {
    const s = await serve(["stems", "lexicon"]);
    const doc = emptyDocument("G", "sha256_x", null);
    expect(await s.e.lexicon(doc)).toMatchObject({ ok: true, value: { entryCount: 0 } });
    expect(JSON.parse(readFileSync(s.log, "utf8").trim())).toMatchObject({
      op: "lexicon",
      document: doc,
    });
    await s.done();
    const bare = await serve(["parse"]);
    expect(await bare.e.stems(["a"])).toMatchObject({
      ok: false,
      error: { code: "unsupported_op" },
    });
    expect(await bare.e.lexicon(doc)).toMatchObject({
      ok: false,
      error: { code: "unsupported_op" },
    });
    await bare.done();
  });
});

describe("acceptRoots", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  const target = () => {
    const d = mkdtempSync(join(tmpdir(), "vern-accept-"));
    dirs.push(d);
    mkdirSync(join(d, "ws"));
    return {
      workspaceDir: join(d, "ws"),
      lang: "swh",
      grammarName: "Swahili",
      glossLanguage: "en",
    };
  };

  it("writes several Added stems in one write, skipping a stem and class already there", () => {
    const t = target();
    const first = acceptRoots(t, [
      { stem: "kitab", gloss: "book", class: NOUN },
      { stem: "kit", gloss: "", class: VERB },
    ]);
    expect(first.ok && first.value.added.map((e) => e.stem)).toEqual(["kitab", "kit"]);
    const again = acceptRoots(t, [
      { stem: "kitab", gloss: "other", class: NOUN },
      { stem: "kitab", gloss: "", class: VERB },
    ]);
    expect(again.ok && [again.value.added.length, again.value.skipped.length]).toEqual([1, 1]);
    const doc = readRoots(t.workspaceDir, t.lang);
    expect(doc.ok && doc.value?.entries.map((e) => e.stem).sort()).toEqual([
      "kit",
      "kitab",
      "kitab",
    ]);
  });

  it("writes the fingerprint PanGloss compares into a new file, and fills an empty one", () => {
    const t = { ...target(), fingerprint: grammarFingerprint("abc") };
    const first = acceptRoots(t, [{ stem: "kitab", gloss: "", class: NOUN }]);
    expect(first.ok && first.value.document.sourceGrammarFingerprint).toBe(t.fingerprint);
    const noFp = target();
    acceptRoots(noFp, [{ stem: "kitab", gloss: "", class: NOUN }]);
    const filled = acceptRoots({ ...noFp, fingerprint: grammarFingerprint("abc") }, [
      { stem: "kit", gloss: "", class: VERB },
    ]);
    expect(filled.ok && filled.value.document.sourceGrammarFingerprint).toBe(
      grammarFingerprint("abc"),
    );
    // A fingerprint already there is the grammar the stems were checked against: left alone.
    const again = acceptRoots({ ...noFp, fingerprint: grammarFingerprint("zzz") }, [
      { stem: "tab", gloss: "", class: NOUN },
    ]);
    expect(again.ok && again.value.document.sourceGrammarFingerprint).toBe(
      grammarFingerprint("abc"),
    );
  });

  it("refuses an empty stem and writes nothing", () => {
    const t = target();
    expect(acceptRoots(t, [{ stem: " ", gloss: "", class: NOUN }])).toMatchObject({
      ok: false,
      error: { code: "invalid_stem" },
    });
    const doc = readRoots(t.workspaceDir, t.lang);
    expect(doc.ok && doc.value).toBeUndefined();
  });
});

describe("factsOfClass", () => {
  it("round-trips through filterUnknownWords: only unknown survives", () => {
    const facts = (["unknown", "accepted", "ignored", "other-language", "undecided"] as const).map(
      (c) => factsOfClass(`w-${c}`, 1, c),
    );
    const r = filterUnknownWords(facts);
    expect(r.ok && r.value.words.map((w) => w.word)).toEqual(["w-unknown"]);
  });
});

describe("stems preview (the Other... form)", () => {
  const reply = (extra: Record<string, unknown>): ServeResult => ({
    id: "1",
    type: "result",
    ...extra,
  });
  const word = { word: "kitabu", form: "written", complete: true };
  it("reads status choices as parses and none as no, and treats a stopped answer as an error, never as a no", () => {
    expect(mapStemPreview(reply({ ...word, status: "none", choices: [] }))).toEqual({
      ok: true,
      value: { parses: false },
    });
    const yes = mapStemPreview(
      reply({
        ...word,
        status: "choices",
        choices: [
          { stem: "kitab", class: NOUN, parse: { morphemes: ["kitab", "u"], rootIndex: 0 } },
        ],
      }),
    );
    expect(yes).toEqual({
      ok: true,
      value: { parses: true, parse: { morphemes: ["kitab", "u"], rootIndex: 0 } },
    });
    expect(mapStemPreview(reply({ ...word, complete: false, stopReason: "deadline" })).ok).toBe(
      false,
    );
    expect(mapStemPreview(reply({})).ok).toBe(false);
  });

  it("the fake parses a stem only when it was proposed for the word, and says unsupported without stems", async () => {
    const e = new FakeEngine({ analyses: {}, known: [], stems: { kitabu: [choice("kitab")] } });
    await e.loadProject("/p");
    const yes = await e.stemPreview("kitabu", "kitab", NOUN);
    expect(yes.ok && yes.value.parses).toBe(true);
    const no = await e.stemPreview("kitabu", "kit", NOUN);
    expect(no.ok && no.value.parses).toBe(false);
    const bare = new FakeEngine({ analyses: {}, known: [] });
    await bare.loadProject("/p");
    const r = await bare.stemPreview("kitabu", "kitab", NOUN);
    expect(!r.ok && r.error.code).toBe("unsupported_op");
  });
});

describe("mapWordStems properNoun", () => {
  it("lifts class.properNoun onto the choice and keeps it out of the saved signature", () => {
    const wire = { ...NOUN, properNoun: true };
    const r = mapWordStems(
      {
        id: "1",
        type: "result",
        word: "w",
        complete: true,
        status: "choices",
        choices: [{ stem: "w", class: wire, parse: { morphemes: ["w"], rootIndex: 0 } }],
      },
      "w",
    );
    const c = r.ok && r.value.kind === "done" ? r.value.choices[0] : undefined;
    expect(c?.properNoun).toBe(true);
    expect(c?.class).toEqual(NOUN);
  });
});
