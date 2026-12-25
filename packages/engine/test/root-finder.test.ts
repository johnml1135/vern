import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  acceptRoots,
  type ClassSignature,
  emptyDocument,
  FakeEngine,
  factsOfClass,
  filterUnknownWords,
  type LexiconDocument,
  mergeStemCandidates,
  posSignature,
  proposeStems,
  readRoots,
  ServeEngine,
  SpellEngine,
  STEMS_BATCH_CAPABILITY,
  type StemCandidate,
  type StemChoice,
  supportsOp,
} from "../src/index.ts";
import type { ServeResult } from "../src/serve-client.ts";
import { mapStemPreview, mapStems } from "../src/stems.ts";

const NOUN = posSignature({ id: "n", label: "noun" }, 3);
const VERB = posSignature({ id: "v", label: "verb" }, 2);
const choice = (
  stem: string,
  cls: ClassSignature = NOUN,
  tag = stem,
  ...more: ClassSignature[]
): StemChoice => ({
  stem,
  classes: [cls, ...more],
  info: Object.fromEntries(
    [cls, ...more].map((k) => [k.id, { name: k.pos?.label ?? "", parts: [], sampleRoots: [] }]),
  ),
  parse: { morphemes: [tag], rootIndex: 0 },
});
const cand = (
  stem: string,
  words: { word: string; count: number; tag?: string }[],
  cls: ClassSignature = NOUN,
  ...more: ClassSignature[]
): StemCandidate => ({
  stem,
  wordCount: words.length,
  tokens: words.reduce((a, w) => a + w.count, 0),
  classes: [cls, ...more],
  info: Object.fromEntries(
    [cls, ...more].map((k) => [k.id, { name: k.pos?.label ?? "", parts: [], sampleRoots: [] }]),
  ),
  words: words.map((w) => ({
    word: w.word,
    count: w.count,
    parse: { morphemes: [w.tag ?? stem], rootIndex: 0 },
  })),
});

describe("mergeStemCandidates", () => {
  it("returns the single chunk untouched when merging with an empty accumulator", () => {
    const first = [
      cand("kit", [{ word: "kiti", count: 10 }], VERB),
      cand("tab", [{ word: "vitabu", count: 9 }]),
    ];
    expect(mergeStemCandidates([], first)).toEqual(first);
    expect(mergeStemCandidates(first, [])).toEqual(first);
  });

  it("merges disjoint chunks, dedupes duplicate words keeping first parse, and ranks by words then tokens", () => {
    const chunk1 = [
      cand("kitab", [{ word: "kitabu", count: 2, tag: "first" }], NOUN),
      cand("kit", [{ word: "kitabu", count: 2 }], VERB),
    ];
    const chunk2 = [
      cand(
        "kitab",
        [
          { word: "kitabu", count: 99, tag: "second" },
          { word: "kitabuni", count: 1 },
        ],
        VERB,
      ),
      cand("tab", [{ word: "vitabu", count: 9 }]),
      cand("kit", [{ word: "kiti", count: 10 }], VERB, NOUN),
    ];
    const merged = mergeStemCandidates(chunk1, chunk2);
    expect(merged.map((r) => [r.stem, r.classes.map((c) => c.id), r.wordCount, r.tokens])).toEqual([
      ["kit", [VERB.id, NOUN.id], 2, 12],
      ["kitab", [NOUN.id, VERB.id], 2, 3],
      ["tab", [NOUN.id], 1, 9],
    ]);
    expect(merged[0]?.words.map((w) => w.word)).toEqual(["kiti", "kitabu"]);
    expect(merged[1]?.words.find((w) => w.word === "kitabu")?.parse.morphemes).toEqual(["first"]);
    expect(merged[1]?.words.find((w) => w.word === "kitabu")?.count).toBe(2);
  });

  it("is deterministic for any input order of equal rows", () => {
    const a = mergeStemCandidates(
      [cand("b", [{ word: "x", count: 1 }])],
      [cand("a", [{ word: "y", count: 1 }])],
    );
    const b = mergeStemCandidates(
      [cand("a", [{ word: "y", count: 1 }])],
      [cand("b", [{ word: "x", count: 1 }])],
    );
    expect(a.map((r) => r.stem)).toEqual(["a", "b"]);
    expect(b.map((r) => r.stem)).toEqual(["a", "b"]);
  });

  it("ranks merged classes across chunks using (firsts, words, best, id) so chunk 2's dominant class wins classes[0]", async () => {
    const e = new FakeEngine({
      analyses: {},
      known: [],
      stems: {
        w1: [choice("s", NOUN, "s", VERB)],
        w2: [choice("s", VERB, "s", NOUN)],
        w3: [choice("s", VERB, "s", NOUN)],
      },
    });
    await e.loadProject("p");
    const r = await proposeStems(e, ["w1", "w2", "w3"], {
      chunk: 1,
      wordCounts: { w1: 1, w2: 1, w3: 1 },
    });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.candidates).toHaveLength(1);
      // VERB is first for w2 and w3; NOUN is first only for w1 -> VERB leads across chunks.
      expect(r.value.candidates[0]?.classes.map((c) => c.id)).toEqual([VERB.id, NOUN.id]);
    }
  });
});

describe("proposeStems", () => {
  const table = (n: number) =>
    Object.fromEntries(Array.from({ length: n }, (_, i) => [`w${i}`, [choice(`s${i}`)]]));
  const words = (n: number) => Array.from({ length: n }, (_, i) => `w${i}`);

  it("preserves a '__proto__' key in chunked wordCounts using a null-prototype object", async () => {
    const key = ["__pro", "to__"].join("");
    const e = new FakeEngine({
      analyses: {},
      known: [],
      stems: { [key]: [choice("proto")] },
    });
    await e.loadProject("p");
    const counts = Object.create(null) as Record<string, number>;
    Object.defineProperty(counts, key, { value: 7, enumerable: true });
    const r = await proposeStems(e, [key], { chunk: 1, wordCounts: counts });
    expect(r.ok).toBe(true);
    const sentCounts = e.stemsCalls[0]?.wordCounts;
    expect(sentCounts && Object.hasOwn(sentCounts, key)).toBe(true);
    expect(sentCounts && Object.getOwnPropertyDescriptor(sentCounts, key)?.value).toBe(7);
  });

  it("chunks the words, sends groupByStem + chunk wordCounts, keeps input order and returns candidates", async () => {
    const e = new FakeEngine({ analyses: {}, known: [], stems: table(7) });
    await e.loadProject("p");
    const seen: string[][] = [];
    const wordCounts = Object.fromEntries(words(7).map((w, i) => [w, i + 1]));
    const r = await proposeStems(e, words(7), {
      chunk: 3,
      limit: 5,
      wordCounts,
      onChunk: (c) => seen.push(c.map((x) => x.word)),
    });
    expect(r.ok && r.value.results.map((x) => x.word)).toEqual(words(7));
    expect(e.stemsCalls.map((c) => c.words.length)).toEqual([3, 3, 1]);
    expect(e.stemsCalls.every((c) => c.limit === 5)).toBe(true);
    expect(e.stemsCalls.every((c) => c.groupByStem === true)).toBe(true);
    expect(e.stemsCalls.map((c) => c.wordCounts)).toEqual([
      { w0: 1, w1: 2, w2: 3 },
      { w3: 4, w4: 5, w5: 6 },
      { w6: 7 },
    ]);
    expect(r.ok && r.value.candidates.map((c) => [c.stem, c.tokens])).toEqual([
      ["s6", 7],
      ["s5", 6],
      ["s4", 5],
      ["s3", 4],
      ["s2", 3],
      ["s1", 2],
      ["s0", 1],
    ]);
    expect(seen).toEqual([["w0", "w1", "w2"], ["w3", "w4", "w5"], ["w6"]]);
  });

  it("never sends more than 500 words a request, whatever chunk is asked", async () => {
    const e = new FakeEngine({ analyses: {}, known: [], stems: table(1100) });
    await e.loadProject("p");
    const r = await proposeStems(e, words(1100), { chunk: 5000 });
    expect(r.ok && r.value.results).toHaveLength(1100);
    expect(e.stemsCalls.map((c) => c.words.length)).toEqual([500, 500, 100]);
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
          results: [
            { word: ws[0] as string, status: "none" as const, choices: [], complete: false },
          ],
          complete: false,
          stopReason: reasons.shift() ?? "deadline",
        },
      }),
    };
    const r = await proposeStems(engine, ["a", "b"], { chunk: 1 });
    expect(r.ok && r.value.stopReason).toBe("deadline");
    expect(r.ok && r.value.undecided).toEqual(["a", "b"]);
  });

  it("marks a word undecided when it is the one a deadline stopped, and goes on", async () => {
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
    expect(supportsOp(stems, STEMS_BATCH_CAPABILITY)).toBe(true);
    expect(supportsOp(stems, "lexicon")).toBe(true);
  });
});

describe("the batch capability gate", () => {
  it("a fake whose PanGloss lists stems but not the batch shape refuses proposals and still previews", async () => {
    const e = new FakeEngine({
      analyses: {},
      known: [],
      stems: { a: [choice("a")] },
      noStemsBatch: true,
    });
    await e.loadProject("p");
    expect(supportsOp(e, "stems")).toBe(true);
    expect(supportsOp(e, STEMS_BATCH_CAPABILITY)).toBe(false);
    expect(await e.stems(["a"])).toMatchObject({ ok: false, error: { code: "unsupported_op" } });
    expect(await proposeStems(e, ["a"])).toMatchObject({
      ok: false,
      error: { code: "unsupported_op" },
    });
    const p = await e.stemPreview("a", "a", NOUN);
    expect(p.ok && p.value.parses).toBe(true);
  });
});

describe("unavailable words", () => {
  it("counts the words PanGloss could not propose for, and leaves them out of the proposals", async () => {
    const e = new FakeEngine({ analyses: {}, known: [], stems: {}, stemsUnavailable: true });
    await e.loadProject("p");
    const r = await proposeStems(e, ["a", "b", "c"], { chunk: 2 });
    expect(r.ok && r.value.unavailable).toBe(3);
    expect(r.ok && r.value.results.map((x) => x.status)).toEqual([
      "unavailable",
      "unavailable",
      "unavailable",
    ]);
  });
});

const INFOS = Object.fromEntries(
  [NOUN, VERB].map((k) => [k.id, { name: k.pos?.label ?? "", parts: [], sampleRoots: [] }]),
);

describe("mapStems", () => {
  const reply = (extra: Record<string, unknown>): ServeResult => ({
    id: "1",
    type: "result",
    op: "stems",
    word: "a",
    form: "written",
    complete: true,
    classInfo: INFOS,
    ...extra,
  });
  const raw = (word: string, extra: Record<string, unknown> = {}) => ({
    word,
    form: "written",
    status: "choices",
    choices: [{ stem: "s", classes: [NOUN], parse: { morphemes: ["s", "PL"], rootIndex: 0 } }],
    complete: true,
    ...extra,
  });

  it("maps a complete answer and a stopped prefix", () => {
    const full = mapStems(reply({ results: [raw("a"), raw("b")], complete: true }), ["a", "b"]);
    expect(full.ok && full.value.results[1]).toMatchObject({
      word: "b",
      status: "choices",
      complete: true,
      choices: [{ stem: "s", parse: { morphemes: ["s", "PL"], rootIndex: 0 } }],
    });
  });

  it("keeps a null affix: the real v0.39.32 answer for the tam word அறிமுகப்படுத்து ends in an empty morpheme", () => {
    const r = mapStems(
      reply({
        results: [
          raw("a", {
            choices: [
              { stem: "s", classes: [NOUN], parse: { morphemes: ["s", ""], rootIndex: 0 } },
            ],
          }),
        ],
        complete: true,
      }),
      ["a"],
    );
    expect(r.ok && r.value.results[0]?.choices[0]?.parse).toEqual({
      morphemes: ["s", ""],
      rootIndex: 0,
    });
  });

  it("refuses a parse whose root morpheme is empty", () => {
    const r = mapStems(
      reply({
        results: [
          raw("a", {
            choices: [
              { stem: "s", classes: [NOUN], parse: { morphemes: ["", "PL"], rootIndex: 0 } },
            ],
          }),
        ],
        complete: true,
      }),
      ["a"],
    );
    expect(r.ok).toBe(false);
  });

  it("keeps a word's own status and stop: unavailable, accepted, and a word a deadline cut short", () => {
    const r = mapStems(
      reply({
        results: [
          raw("a", { status: "unavailable", choices: [] }),
          raw("b", { status: "accepted", choices: [] }),
          raw("c", { status: "none", choices: [], complete: false, stopReason: "deadline" }),
        ],
        complete: false,
        stopReason: "deadline",
      }),
      ["a", "b", "c", "d"],
    );
    expect(r.ok && r.value.results.map((x) => [x.status, x.complete, x.stopReason])).toEqual([
      ["unavailable", true, undefined],
      ["accepted", true, undefined],
      ["none", false, "deadline"],
    ]);
    expect(r.ok && r.value.stopReason).toBe("deadline");
  });

  it("keeps a stop reason it does not know (v0.39.29 adds more) and does not fail the reply", () => {
    const r = mapStems(
      reply({
        results: [raw("a", { complete: false, stopReason: "classes_capped" })],
        complete: false,
        stopReason: "some_future_reason",
      }),
      ["a", "b"],
    );
    expect(r.ok && r.value.stopReason).toBe("some_future_reason");
    expect(r.ok && r.value.results[0]?.stopReason).toBe("classes_capped");
  });

  it("refuses a stopped batch with no result: a deadline always reports the first word", () => {
    expect(
      mapStems(reply({ results: [], complete: false, stopReason: "deadline" }), ["a"]).ok,
    ).toBe(false);
    expect(
      mapStems(reply({ results: [], complete: false, stopReason: "cancelled" }), ["a"]).ok,
    ).toBe(true);
  });

  it("refuses a result with an unknown status or a parse that is not morphemes and rootIndex", () => {
    expect(
      mapStems(reply({ results: [raw("a", { status: "maybe" })], complete: true }), ["a"]).ok,
    ).toBe(false);
    const old = { stem: "s", classes: [NOUN], parse: { surface: "s", morphs: [{ form: "s" }] } };
    expect(
      mapStems(reply({ results: [raw("a", { choices: [old] })], complete: true }), ["a"]).ok,
    ).toBe(false);
  });

  it("refuses the old single `class` shape, an empty or duplicate class list", () => {
    const bad = (choice: Record<string, unknown>) =>
      mapStems(reply({ results: [raw("a", { choices: [choice] })], complete: true }), ["a"]).ok;
    const parse = { morphemes: ["s"], rootIndex: 0 };
    expect(bad({ stem: "s", class: NOUN, parse })).toBe(false);
    expect(bad({ stem: "s", classes: [], parse })).toBe(false);
    expect(bad({ stem: "s", classes: [NOUN, NOUN], parse })).toBe(false);
    expect(bad({ stem: "s", classes: [NOUN, VERB], parse })).toBe(true);
  });

  it("refuses a reply that is not a prefix in order, a short complete one, or a choice without a class", () => {
    expect(mapStems(reply({ results: [raw("b")], complete: false }), ["a", "b"]).ok).toBe(false);
    expect(mapStems(reply({ results: [raw("a")], complete: true }), ["a", "b"]).ok).toBe(false);
    const noClass = raw("a", {
      choices: [{ stem: "s", parse: { morphemes: ["s"], rootIndex: 0 } }],
    });
    expect(mapStems(reply({ results: [noClass], complete: true }), ["a"])).toMatchObject({
      ok: false,
      error: { code: "bad_reply" },
    });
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
  if(r.op==="stems"){
    const results=r.words.map(w=>({word:w,form:"written",status:"choices",complete:true,choices:[{stem:w.slice(0,2),classes:[${JSON.stringify(NOUN)}],parse:{morphemes:[w.slice(0,2)],rootIndex:0}}]}));
    const candidates=r.groupByStem?r.words.map(w=>({stem:w.slice(0,2),wordCount:1,tokens:(r.wordCounts&&r.wordCounts[w])??1,classes:[${JSON.stringify(NOUN)}],words:[{word:w,count:(r.wordCounts&&r.wordCounts[w])??1,parse:{morphemes:[w.slice(0,2)],rootIndex:0}}]})):undefined;
    console.log(JSON.stringify({id:r.id,type:"result",op:"stems",complete:true,classInfo:{[${JSON.stringify(NOUN.id)}]:{name:"noun",parts:[],sampleRoots:[]}},results,...(candidates!==undefined?{candidates}:{})}));
  }
  else if(r.op==="lexicon")console.log(JSON.stringify({id:r.id,type:"result",op:"lexicon",revision:"rev_1",changed:true,exactMatch:true,compatibleMigration:false,inactiveEntries:[],supersededEntries:[],grammarFingerprint:"sha256_x",entryCount:0,inactive:[]}));
  else console.log(JSON.stringify({id:r.id,type:"result",op:r.op}))})`;

  async function serve(caps: string[], stemsBatch = true) {
    const dir = mkdtempSync(join(tmpdir(), "vern-stems-"));
    dirs.push(dir);
    const log = join(dir, "log");
    writeFileSync(log, "");
    const e = new ServeEngine({
      command: process.execPath,
      prefixArgs: ["-e", script(caps, log), "--"],
      readyTimeoutMs: 10_000,
      requestTimeoutMs: 5_000,
      stemsBatch,
    });
    await e.loadProject("ignored");
    return { e, log, done: () => e.dispose() };
  }

  it("sends one {words, limit} request, and refuses over 500 words or a bad limit before sending", async () => {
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
    ).toEqual([{ op: "stems", words: ["abc", "xyz"], limit: 2 }]);
    expect(await s.e.stems(Array.from({ length: 501 }, (_, i) => `w${i}`))).toMatchObject({
      ok: false,
      error: { code: "bad_request" },
    });
    expect(await s.e.stems(["a"], { limit: 0 })).toMatchObject({
      ok: false,
      error: { code: "bad_request" },
    });
    expect(readFileSync(s.log, "utf8").trim().split("\n")).toHaveLength(1);
    await s.done();
  });

  it("sends no limit field when none is asked: PanGloss then answers every choice found", async () => {
    const s = await serve(["stems", "lexicon"]);
    expect(await s.e.stems(["abc"])).toMatchObject({ ok: true });
    expect(JSON.parse(readFileSync(s.log, "utf8").trim())).not.toHaveProperty("limit");
    expect(await s.e.stems(["abc"], { limit: 40 })).toMatchObject({ ok: true });
    await s.done();
  });

  it("gates proposals on the describe signal, never on the ready list alone, and sends nothing without it", async () => {
    const s = await serve(["stems", "lexicon"], false);
    expect(supportsOp(s.e, "stems")).toBe(true);
    expect(supportsOp(s.e, STEMS_BATCH_CAPABILITY)).toBe(false);
    expect(await s.e.stems(["abc"])).toMatchObject({
      ok: false,
      error: { code: "unsupported_op" },
    });
    expect(readFileSync(s.log, "utf8")).toBe("");
    await s.done();
    const on = await serve(["stems", "lexicon"]);
    expect(supportsOp(on.e, STEMS_BATCH_CAPABILITY)).toBe(true);
    const noStems = await serve(["parse"]);
    expect(supportsOp(noStems.e, STEMS_BATCH_CAPABILITY)).toBe(false);
    await on.done();
    await noStems.done();
  });

  it("a batch with timeoutMs passes the real client's field check and reaches the wire", async () => {
    const s = await serve(["stems", "lexicon"]);
    const r = await s.e.stems(["abc"], { limit: 5, timeoutMs: 10_000 });
    expect(r).toMatchObject({ ok: true });
    expect(JSON.parse(readFileSync(s.log, "utf8").trim())).toMatchObject({
      op: "stems",
      words: ["abc"],
      limit: 5,
      timeoutMs: 10_000,
    });
    await s.done();
  });

  it("proposeStems runs through the real ServeEngine, sending groupByStem, wordCounts, and timeoutMs on every chunk", async () => {
    const s = await serve(["stems", "lexicon"]);
    const words = Array.from({ length: 5 }, (_, i) => `w${i}x`);
    const wordCounts = Object.fromEntries(words.map((w, i) => [w, i + 1]));
    const r = await proposeStems(s.e, words, { chunk: 2, wordCounts });
    expect(r.ok && r.value.results.map((x) => x.word)).toEqual(words);
    expect(r.ok && r.value.candidates.map((c) => [c.stem, c.tokens])).toEqual([
      ["w4", 5],
      ["w3", 4],
      ["w2", 3],
      ["w1", 2],
      ["w0", 1],
    ]);
    const sent = readFileSync(s.log, "utf8")
      .trim()
      .split("\n")
      .map(
        (l) =>
          JSON.parse(l) as {
            timeoutMs?: number;
            groupByStem?: boolean;
            wordCounts?: Record<string, number>;
          },
      );
    expect(sent.map((x) => x.timeoutMs)).toEqual([10_000, 10_000, 10_000]);
    expect(sent.every((x) => x.groupByStem === true)).toBe(true);
    expect(sent.map((x) => x.wordCounts)).toEqual([
      { w0x: 1, w1x: 2 },
      { w2x: 3, w3x: 4 },
      { w4x: 5 },
    ]);
    await s.done();
  });

  it("the single-word proposal of the Add-stem menu goes out as words:[w], with no word field, and comes back unwrapped", async () => {
    const s = await serve(["stems", "lexicon"]);
    const spell = new SpellEngine(s.e);
    const r = await spell.stemChoices("abc");
    expect(r).toMatchObject({ kind: "ok", choices: [{ stem: "ab" }] });
    const sent = JSON.parse(readFileSync(s.log, "utf8").trim()) as Record<string, unknown>;
    expect(sent).toMatchObject({ op: "stems", words: ["abc"], limit: 3 });
    expect(sent).not.toHaveProperty("word");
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
console.log(JSON.stringify(process.env.REFUSE?{id:r.id,type:"error",code:"lexicon_grammar_mismatch",reason:"grammar_name",message:"grammar name mismatch"}:{id:r.id,type:"result",op:r.op,revision:"rev_1",changed:true,exactMatch:true,compatibleMigration:false,inactiveEntries:[],supersededEntries:[],grammarFingerprint:"sha256_x",entryCount:0,inactive:[]}))})`;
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

  it("writes an empty fingerprint, so PanGloss re-checks every stem against the grammar", () => {
    // PanGloss hashes the full 64-hex semantic hash, ready sends only 32 hex: vern cannot compute it.
    const t = target();
    const first = acceptRoots(t, [{ stem: "kitab", gloss: "", class: NOUN }]);
    expect(first.ok && first.value.document.sourceGrammarFingerprint).toBe("");
    const again = acceptRoots(t, [{ stem: "kit", gloss: "", class: VERB }]);
    expect(again.ok && again.value.document.sourceGrammarFingerprint).toBe("");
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
  const word = (extra: Record<string, unknown>) => ({
    word: "kitabu",
    form: "written",
    complete: true,
    classInfo: INFOS,
    ...extra,
  });
  it("reads the per-word answer: one choice is a parse, none is a no, a stop is an error", () => {
    expect(mapStemPreview(reply(word({ status: "none", choices: [] })))).toEqual({
      ok: true,
      value: { parses: false },
    });
    const yes = mapStemPreview(
      reply(
        word({
          status: "choices",
          choices: [
            { stem: "kitab", classes: [NOUN], parse: { morphemes: ["kitab", "u"], rootIndex: 0 } },
          ],
        }),
      ),
    );
    expect(yes).toEqual({
      ok: true,
      value: { parses: true, parse: { morphemes: ["kitab", "u"], rootIndex: 0 } },
    });
    expect(
      mapStemPreview(
        reply(word({ status: "none", choices: [], complete: false, stopReason: "deadline" })),
      ).ok,
    ).toBe(false);
    expect(mapStemPreview(reply({ parses: true })).ok).toBe(false);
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

describe("mapStems properNoun", () => {
  it("lifts each class's properNoun onto the choice and keeps it out of the saved signature", () => {
    const wire = { ...NOUN, properNoun: true };
    const r = mapStems(
      {
        id: "1",
        type: "result",
        complete: true,
        classInfo: INFOS,
        results: [
          {
            word: "w",
            form: "written",
            status: "choices",
            complete: true,
            choices: [
              { stem: "w", classes: [wire, VERB], parse: { morphemes: ["w"], rootIndex: 0 } },
            ],
          },
        ],
      },
      ["w"],
    );
    const c = r.ok ? r.value.results[0]?.choices[0] : undefined;
    expect(c?.properNoun).toEqual([NOUN.id]);
    expect(c?.classes).toEqual([NOUN, VERB]);
  });
});
