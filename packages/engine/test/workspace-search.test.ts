import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createCodeExtractors, RUNTIME_FILE } from "@vern/extract";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  collectFiles,
  extractFiles,
  findWordforms,
  isSearchable,
  type Lexicon,
  type PanGlossEngine,
  parseQueryText,
  type QueryAnswer,
  resolveQuery,
  SEARCHABLE_EXTENSIONS,
  ServeEngine,
  searchFiles,
  vernacularFilter,
} from "../src/index.ts";
import { entryOfForm, readingsFrom } from "./readings.ts";
import { segmenter } from "./segmenter.ts";

/** A vernacular filter where every span with no declared language is the one given. */
const vern = (tag: string) => vernacularFilter([tag], () => ({ default: tag }));
const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const fakeServe = here("../src/fake-pangloss.ts");
const transcript = here("./fixtures/indonesian.transcript.jsonl");

const ROOT_BACA = "22821834-bee9-4902-a6bc-8507ab88dfc4";

const MSA_BACA = "bc49ba56-50ab-4a23-b1dd-169ffc770735";
const lexicon: Lexicon = {
  msasByGloss: (g) =>
    g.toLowerCase() === "read" ? [{ entryId: ROOT_BACA, msaIds: [MSA_BACA] }] : [],
  stemMsasByCategory: (c) =>
    c.toLowerCase() === "verb"
      ? [
          { entryId: ROOT_BACA, msaIds: [MSA_BACA] },
          { entryId: "e2", msaIds: ["m2", "m3"] },
        ]
      : [],
  classToken: (t) =>
    ["stem", "affix"].includes(t.toLowerCase())
      ? "kind"
      : t.toLowerCase() === "cl1"
        ? "inflection-class"
        : undefined,
  entryOfForm,
};

describe("parseQueryText", () => {
  it("takes one item, an or of items, or JSON", () => {
    expect(parseQueryText("AV")).toEqual({
      ok: true,
      value: { version: "motif.query.v2", from: "wordforms", where: { morph: "AV" } },
    });
    expect(parseQueryText(" entry:a | root.class:Verb ")).toMatchObject({
      ok: true,
      value: { where: { or: [{ morph: "entry:a" }, { morph: "root.class:Verb" }] } },
    });
    expect(parseQueryText('{"version":"motif.query.v2","from":"wordforms"}')).toMatchObject({
      ok: true,
      value: { from: "wordforms" },
    });
  });

  it.each([
    ['{"version":"v1","from":"wordforms"}'],
    ['{"version":"motif.query.v2","from":"lexemes"}'],
    ['{"version":"motif.query.v2","from":"wordforms","where":{"or":[{"morph":1}]}}'],
    ['{"version":"motif.query.v2","from":"wordforms","where":"AV"}'],
  ])("refuses a JSON query that is not a query: %j", (t) => {
    expect(parseQueryText(t)).toMatchObject({ ok: false, error: { code: "bad_request" } });
  });

  it.each([[""], ["a || b"], ["{nope"], ["[1]".replace("[", "{[")]])("refuses %j", (t) => {
    expect(parseQueryText(t)).toMatchObject({ ok: false, error: { code: "bad_request" } });
  });
});

describe("resolveQuery", () => {
  const q = (...morphs: string[]) => ({
    version: "motif.query.v2",
    from: "wordforms",
    where: morphs.length === 1 ? { morph: morphs[0] } : { or: morphs.map((morph) => ({ morph })) },
  });

  it("turns a gloss into entry ids and keeps the MSAs it matched", () => {
    expect(resolveQuery(q("Read"), lexicon)).toEqual({
      ok: true,
      value: {
        query: { ...q("x"), where: { morph: `entry:${ROOT_BACA}` } },
        resolved: [{ token: "Read", kind: "gloss", entries: 1, msas: 1 }],
        restrict: new Map([[ROOT_BACA, new Set([MSA_BACA])]]),
      },
    });
  });

  it("turns root.class:CATEGORY into the entries of the category's MSAs, restricted to them", () => {
    const r = resolveQuery(q("root.class:verb", "read", "msa:m1"), lexicon);
    expect(r).toMatchObject({
      ok: true,
      value: {
        query: {
          where: {
            or: [{ morph: `entry:${ROOT_BACA}` }, { morph: "entry:e2" }, { morph: "msa:m1" }],
          },
        },
        resolved: [
          { token: "verb", kind: "category", entries: 2, msas: 3 },
          { token: "read", kind: "gloss", entries: 1, msas: 1 },
        ],
      },
    });
    expect(r.ok && r.value.restrict).toEqual(
      new Map([
        [ROOT_BACA, new Set([MSA_BACA])],
        ["e2", new Set(["m2", "m3"])],
      ]),
    );
  });

  it("an explicit entry: item for the same entry lifts the restriction", () => {
    const r = resolveQuery(q("read", `entry:${ROOT_BACA.toUpperCase()}`), lexicon);
    expect(r.ok && r.value.restrict.size).toBe(0);
  });

  it("leaves entry:, msa:, other spellings and bare guids for the compiler", () => {
    const query = q("entry:a", "form:b", ROOT_BACA);
    expect(resolveQuery(query, lexicon)).toEqual({
      ok: true,
      value: { query, resolved: [], restrict: new Map() },
    });
  });

  it.each([["Stem"], ["affix"], ["CL1"]])(
    "refuses %s, which Motif also reads as a class, instead of half-resolving it",
    (token) => {
      expect(resolveQuery(q(token), lexicon)).toMatchObject({
        ok: false,
        error: { code: "unsupported_query", message: expect.stringContaining(token) },
      });
    },
  );

  it("says which token matched nothing instead of searching for nothing", () => {
    expect(resolveQuery(q("zzz"), lexicon)).toMatchObject({
      ok: false,
      error: { code: "no_match", message: expect.stringContaining('"zzz"') },
    });
    expect(resolveQuery(q("root.class:adverb"), lexicon)).toMatchObject({
      ok: false,
      error: { code: "no_match", message: expect.stringContaining("category") },
    });
    expect(resolveQuery(q("root.class:"), lexicon)).toMatchObject({
      ok: false,
      error: { code: "bad_request" },
    });
  });
});

describe("findWordforms", () => {
  it("finds words with line, column and raw range, over CRLF too", async () => {
    const text = "membaca baca\r\nBaca membaca\r\n";
    const { wordforms } = await findWordforms([{ path: "a.txt", text }], { segmenter });
    expect([...wordforms.keys()]).toEqual(["membaca", "baca", "Baca"]);
    const m = wordforms.get("membaca");
    expect(m?.count).toBe(2);
    expect(m?.occurrences).toEqual([
      { path: "a.txt", line: 0, column: 0, start: 0, end: 7 },
      { path: "a.txt", line: 1, column: 5, start: 19, end: 26 },
    ]);
    for (const o of m?.occurrences ?? []) expect(text.slice(o.start, o.end)).toBe("membaca");
  });

  it("reads prose only: Markdown code and markup are not words", async () => {
    const text = "Saya **membaca** buku.\n\n```\nxqzvk\n```\n";
    const { wordforms } = await findWordforms([{ path: "a.md", text }], { segmenter });
    expect([...wordforms.keys()]).toEqual(["Saya", "membaca", "buku"]);
    const o = wordforms.get("membaca")?.occurrences[0];
    expect(text.slice(o?.start, o?.end)).toBe("membaca");
  });

  it("maps words in USFM back to the raw file", async () => {
    const text = "\\id MAT\n\\c 1\n\\p\n\\v 1 membaca \\w baca|x\\w* buku\n";
    const { wordforms } = await findWordforms([{ path: "a.usfm", text }], { segmenter });
    const o = wordforms.get("membaca")?.occurrences[0];
    expect(o && text.slice(o.start, o.end)).toBe("membaca");
    expect(o?.line).toBe(3);
  });

  it("keeps apostrophes and hyphens inside words, not at their edges", async () => {
    const { wordforms } = await findWordforms(
      [{ path: "a.txt", text: "ka'bar rata-rata don\u2019t 'quoted' -dash- a--b" }],
      { segmenter },
    );
    expect([...wordforms.keys()]).toEqual([
      "ka'bar",
      "rata-rata",
      "don\u2019t",
      "quoted",
      "dash",
      "a",
      "b",
    ]);
  });

  describe("words come from the segment op", () => {
    // `segment` ends a word at a hyphen; vern joins a single hyphen between two words back.
    const recorded: string[] = [];
    const spy: Pick<PanGlossEngine, "segment"> = {
      segment: (request) => {
        if (request.mode === "words") recorded.push(request.text);
        return segmenter.segment(request);
      },
    };
    const found = async (text: string, path = "a.txt") => {
      const { wordforms, errors } = await findWordforms([{ path, text }], { segmenter: spy });
      expect(errors).toEqual([]);
      return wordforms;
    };

    it("asks segment once per file and uses its answer", async () => {
      recorded.length = 0;
      await found("aa bb");
      expect(recorded).toEqual(["aa bb\n"]);
      const only = {
        segment: async () => ({
          ok: true as const,
          value: { words: [{ start: 3, end: 5, text: "bb" }] },
        }),
      };
      const r = await findWordforms([{ path: "a.txt", text: "aa bb" }], {
        segmenter: only as never,
      });
      expect([...r.wordforms.keys()]).toEqual(["bb"]);
    });

    it("still joins a hyphen between words, and an apostrophe or joiner segment keeps", async () => {
      const w = await found("rata-rata a-b-c ka'bar-x don\u2019t a\u200db-c");
      expect([...w.keys()]).toEqual(["rata-rata", "a-b-c", "ka'bar-x", "don\u2019t", "a\u200db-c"]);
    });

    it("does not join across a double hyphen or a hyphen at an edge", async () => {
      const w = await found("-dash- a--b 'quoted' a- -b");
      expect([...w.keys()]).toEqual(["dash", "a", "b", "quoted"]);
    });

    it("does not join a hyphen between two spans", async () => {
      const w = await found("[aa]{lang=x}-[bb]{lang=x}", "a.fw.md");
      expect([...w.keys()]).toEqual(["aa", "bb"]);
    });

    it("keeps raw ranges right across astral letters, and joined words span the hyphen", async () => {
      const text = "x\u{1d49c}y rata-rata \u{1f600} z";
      const w = await found(text);
      for (const [word, o] of [...w].map(([k, v]) => [k, v.occurrences[0]] as const))
        expect(text.slice(o?.start, o?.end), word).toBe(word);
      expect(w.get("rata-rata")?.occurrences[0]).toMatchObject({ start: 5, end: 14, column: 5 });
    });

    it("survives a lone surrogate, which JSON could not carry", async () => {
      const w = await found("aa \ud800 bb");
      expect([...w.keys()]).toEqual(["aa", "bb"]);
    });

    it("does not join a hyphen across two pieces of one request", async () => {
      // The second span has "-" where the first span's last word ends and its word starts one later (".." keeps the extractor from trimming it).
      const w = await found("[ab]{lang=x} [..-c]{lang=x}", "a.fw.md");
      expect([...w.keys()]).toEqual(["ab", "c"]);
    });

    it("sends text over the request limit in pieces, cut on whitespace", async () => {
      recorded.length = 0;
      const text = `${"word ".repeat(100_000)}end`;
      const w = await found(text);
      expect(recorded.length).toBeGreaterThan(1);
      for (const t of recorded) expect(t.length).toBeLessThanOrEqual(170_001);
      expect(w.get("word")?.count).toBe(100_000);
      expect(w.get("end")?.occurrences[0]).toMatchObject({ start: 500_000, end: 500_003 });
    });

    it("reports a file whose segmentation failed, and goes on", async () => {
      const failing = {
        segment: async () => ({
          ok: false as const,
          error: { code: "bad_request", message: "no" },
        }),
      };
      const r = await findWordforms([{ path: "a.txt", text: "aa" }], {
        segmenter: failing as never,
      });
      expect(r.errors).toEqual([{ path: "a.txt", message: "word segmentation failed: no" }]);
    });
  });

  it("skips spans whose language set excludes the vernacular and counts spans with none", async () => {
    const text = "The [kitabu]{lang=qaa} and [كتاب]{lang=ar}\n";
    const { wordforms } = await findWordforms([{ path: "a.fw.md", text }], {
      segmenter,
      vernacular: vern("qaa"),
    });
    expect([...wordforms.keys()].sort()).toEqual(["The", "and", "kitabu"].sort());
    const all = await findWordforms([{ path: "a.fw.md", text }], { segmenter });
    expect(all.wordforms.has("كتاب")).toBe(true);
  });

  it("matches a language tag by its primary subtag", async () => {
    const text = "[kitabu]{lang=id-ID} [buku]{lang=en}\n";
    const { wordforms } = await findWordforms([{ path: "a.fw.md", text }], {
      segmenter,
      vernacular: vern("id"),
    });
    expect([...wordforms.keys()]).toEqual(["kitabu"]);
  });

  it("caps kept occurrences but counts all, and lists files it cannot read", async () => {
    const { wordforms, skipped } = await findWordforms(
      [
        { path: "a.txt", text: "x x x x" },
        { path: "b.bin", text: "x" },
      ],
      { segmenter, maxOccurrences: 2 },
    );
    expect(wordforms.get("x")).toMatchObject({ count: 4 });
    expect(wordforms.get("x")?.occurrences).toHaveLength(2);
    expect(skipped).toEqual(["b.bin"]);
  });

  it("splits lines on a lone CR, on LF and on CRLF alike", async () => {
    const text = "aa\rbb\ncc\r\ndd";
    const { wordforms } = await findWordforms([{ path: "a.txt", text }], { segmenter });
    const at = (w: string) => wordforms.get(w)?.occurrences[0];
    expect([at("aa")?.line, at("bb")?.line, at("cc")?.line, at("dd")?.line]).toEqual([0, 1, 2, 3]);
    expect([at("bb")?.column, at("dd")?.column]).toEqual([0, 0]);
  });

  it("maps a word after an escape and a surrogate pair back to the raw file", async () => {
    const text = '{"a": "caf\\u00e9 \\ud83d\\ude00 membaca"}';
    const { wordforms } = await findWordforms([{ path: "a.json", text }], { segmenter });
    const o = wordforms.get("membaca")?.occurrences[0];
    expect(o && text.slice(o.start, o.end)).toBe("membaca");
    const w = wordforms.get("caf\u00e9")?.occurrences[0];
    expect(w && text.slice(w.start, w.end)).toBe("caf\\u00e9");
  });

  it("stops at once when the signal is already aborted", async () => {
    const ac = new AbortController();
    ac.abort();
    const { wordforms } = await findWordforms([{ path: "a.txt", text: "aa" }], {
      segmenter,
      signal: ac.signal,
    });
    expect(wordforms.size).toBe(0);
  });

  it("checks the signal between files", async () => {
    const ac = new AbortController();
    const files = Array.from({ length: 5 }, (_, i) => ({ path: `f${i}.txt`, text: `w${i}` }));
    // Aborts as soon as the loop first yields to the event loop.
    setTimeout(() => ac.abort(), 0);
    const { wordforms } = await findWordforms(files, { segmenter, signal: ac.signal, sliceMs: 0 });
    expect(wordforms.size).toBeLessThan(5);
  });

  it("yields to the event loop between files so the host stays responsive", async () => {
    let ticks = 0;
    const timer = setInterval(() => ticks++, 0);
    const files = Array.from({ length: 20 }, (_, i) => ({ path: `f${i}.txt`, text: `w${i}` }));
    await findWordforms(files, { segmenter, sliceMs: 0 });
    clearInterval(timer);
    expect(ticks).toBeGreaterThan(0);
  });

  it("chooses the extractor by the longest known extension", async () => {
    const a = await findWordforms([{ path: "Notes.FW.MD", text: "[kitabu]{lang=qaa}" }], {
      segmenter,
      vernacular: vern("qaa"),
    });
    expect([...a.wordforms.keys()]).toEqual(["kitabu"]);
    expect(isSearchable("a.exe")).toBe(false);
    expect(isSearchable("A.TS")).toBe(true);
    expect(isSearchable("w/phonology.fw.md.json")).toBe(false);
    expect(SEARCHABLE_EXTENSIONS).toEqual(expect.arrayContaining(["ts", "js", "py", "cs", "rs"]));
  });
});

describe("searchFiles", () => {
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
  /** Answers by wordform, and records what it was asked. */
  const screenOf = (answers: Record<string, QueryAnswer>) => {
    const asked: { objects: unknown; words: string[]; casePolicy?: string } = {
      objects: undefined,
      words: [],
    };
    const screen: PanGlossEngine["screen"] = async (objects, words, opts) => {
      asked.objects = objects;
      asked.words = words;
      if (opts?.casePolicy !== undefined) asked.casePolicy = opts.casePolicy;
      return {
        ok: true,
        value: {
          rows: words.map((wordform, index) => {
            const own = answers[wordform];
            if (own !== undefined) {
              return {
                index,
                wordform,
                answer: own,
                ...(opts?.casePolicy !== undefined && own !== "no"
                  ? { form: "written" as const }
                  : {}),
              };
            }
            if (opts?.casePolicy === "written-then-lower") {
              const lower = wordform.toLowerCase();
              const low = lower !== wordform ? answers[lower] : undefined;
              if (low !== undefined && low !== "no") {
                return { index, wordform, answer: low, form: "lowercase" as const };
              }
            }
            return { index, wordform, answer: "no" as const };
          }),
          status: { state: "followed", members: [] },
        },
      };
    };
    return { screen, asked };
  };
  /** The transcript engine's `analyze` and `segment`, with the screen under test and `written-then-lower` fallback. */
  const withScreen = (e: ServeEngine, screen: PanGlossEngine["screen"]) => {
    const analyze: PanGlossEngine["analyze"] = async (word, opts) => {
      // The recorded Indonesian transcript has no `casePolicy` field, so strip it for exact replay
      // and fall back to lowercase when `written-then-lower` asks for an unrecorded capitalised form.
      const { casePolicy, ...rest } = opts ?? {};
      const exact = await e.analyze(word, rest);
      if ((exact.ok && exact.value.status !== "no-parse") || casePolicy !== "written-then-lower") {
        return exact.ok && casePolicy !== undefined
          ? { ok: true, value: { ...exact.value, form: "written" } }
          : exact;
      }
      const lower = word.toLowerCase();
      if (lower === word) return exact;
      const low = await e.analyze(lower, rest);
      if (!low.ok) return exact;
      return { ok: true, value: { ...low.value, word, form: "lowercase" } };
    };
    return {
      get state() {
        return e.state;
      },
      analyze,
      ...readingsFrom({ analyze }),
      segment: e.segment.bind(e),
      screen,
    };
  };

  it("resolves a gloss, screens the distinct wordforms and attaches occurrences", async () => {
    const { screen, asked } = screenOf({ membaca: "maybe", bacaan: "undecided" });
    const r = await searchFiles(
      { engine: withScreen(await engine(), screen), lexicon },
      { version: "motif.query.v2", from: "wordforms", where: { morph: "read" } },
      [
        { path: "one.txt", text: "membaca xqzvk\nmembaca" },
        { path: "two.txt", text: "bacaan" },
        { path: "x.bin", text: "membaca" },
      ],
    );
    expect(asked.objects).toEqual([{ kind: "root", id: ROOT_BACA }]);
    expect(asked.words).toEqual(["membaca", "xqzvk", "bacaan"]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value).toMatchObject({
      files: 2,
      skipped: ["x.bin"],
      readErrors: [],
      problemFiles: [],
      wordforms: 3,
      truncated: 0,
      resolved: [{ token: "read", kind: "gloss", entries: 1, msas: 1 }],
      counts: { confirmed: 1, maybe: 0, no: 1, undecided: 1 },
    });
    // confirmed before undecided
    expect(r.value.hits.map((h) => [h.wordform, h.answer])).toEqual([
      ["membaca", "confirmed"],
      ["bacaan", "undecided"],
    ]);
    expect(r.value.hits[0]).toMatchObject({ occurrenceCount: 2 });
    expect(r.value.hits[0]?.occurrences.map((o) => [o.path, o.line])).toEqual([
      ["one.txt", 0],
      ["one.txt", 1],
    ]);
  });

  // Words on an Added stem are missed by a search by word class or by meaning: the lexicon that resolves those is the
  // FieldWorks project's alone (vern#707).
  it("includes matching Added stems from lexiconSuppliedRoots for root.class: and gloss queries (vern#707)", async () => {
    const supplied = "pgl_AAAAAAAAAAAAAAAAAAAAAA";
    const { screen, asked } = screenOf({ membaca: "maybe", addedword: "maybe" });
    const base = await engine();
    const withSupplied = {
      ...withScreen(base, screen),
      state: {
        ...base.state,
        ...(base.state.kind === "ready"
          ? { capabilities: [...(base.state.capabilities ?? []), "lexiconSuppliedRoots"] }
          : {}),
      },
      lexiconSuppliedRoots: async (opts: { class?: string; gloss?: string }) => ({
        ok: true as const,
        value: {
          complete: true,
          ids: opts.class === "noun" || opts.gloss === "zzprobe" ? [supplied] : [],
        },
      }),
    };
    const deps = { engine: withSupplied, lexicon, addedStems: new Set([supplied]) };

    const onlyClass = parseQueryText("root.class:noun");
    if (!onlyClass.ok) throw new Error(onlyClass.error.message);
    const byClass = await searchFiles(deps, onlyClass.value, [
      { path: "a.txt", text: "addedword" },
    ]);
    expect(byClass.ok).toBe(true);
    expect(asked.objects).toEqual([{ kind: "root", id: supplied, mayBeAbsent: true }]);

    const onlyGloss = parseQueryText("zzprobe");
    if (!onlyGloss.ok) throw new Error(onlyGloss.error.message);
    const byGloss = await searchFiles(deps, onlyGloss.value, [
      { path: "a.txt", text: "addedword" },
    ]);
    expect(byGloss.ok).toBe(true);
    expect(asked.objects).toEqual([{ kind: "root", id: supplied, mayBeAbsent: true }]);

    const mixed = parseQueryText("root.class:verb");
    if (!mixed.ok) throw new Error(mixed.error.message);
    const none = await searchFiles(deps, mixed.value, [{ path: "a.txt", text: "membaca" }]);
    expect(none.ok).toBe(true);
    expect(asked.objects).toEqual([
      { kind: "root", id: ROOT_BACA },
      { kind: "root", id: "e2" },
    ]);
  });

  it("propagates lexiconSuppliedRoots errors and incomplete replies", async () => {
    const { screen } = screenOf({});
    const base = await engine();
    const withIncomplete = {
      ...withScreen(base, screen),
      state: {
        ...base.state,
        ...(base.state.kind === "ready"
          ? { capabilities: [...(base.state.capabilities ?? []), "lexiconSuppliedRoots"] }
          : {}),
      },
      lexiconSuppliedRoots: async () => ({
        ok: true as const,
        value: { complete: false, ids: [], stopReason: "work_limit" },
      }),
    };
    const parsed = parseQueryText("root.class:noun");
    if (!parsed.ok) throw new Error(parsed.error.message);
    const r = await searchFiles(
      { engine: withIncomplete, lexicon, addedStems: new Set(["pgl_one"]) },
      parsed.value,
      [{ path: "a.txt", text: "membaca" }],
    );
    expect(r).toMatchObject({ ok: false, error: { code: "work_limit" } });
  });

  it("resolves Added stem ids synchronously via resolveQuery when supplied matches", () => {
    const supplied = "pgl_AAAAAAAAAAAAAAAAAAAAAA";
    expect(
      resolveQuery(
        { version: "motif.query.v2", from: "wordforms", where: { morph: "zzprobe" } },
        lexicon,
        (kind, token) => (kind === "gloss" && token === "zzprobe" ? [supplied] : []),
      ),
    ).toEqual({
      ok: true,
      value: {
        query: {
          version: "motif.query.v2",
          from: "wordforms",
          where: { morph: `entry:${supplied}` },
        },
        resolved: [{ token: "zzprobe", kind: "gloss", entries: 1, msas: 1 }],
        restrict: new Map(),
      },
    });
  });

  it("returns an unmatched gloss as an error and screens nothing", async () => {
    const { screen, asked } = screenOf({});
    const r = await searchFiles(
      { engine: withScreen(await engine(), screen), lexicon },
      { version: "motif.query.v2", from: "wordforms", where: { morph: "nothing" } },
      [{ path: "a.txt", text: "membaca" }],
    );
    expect(r).toMatchObject({ ok: false, error: { code: "no_match" } });
    expect(asked.words).toEqual([]);
  });

  it("limits the wordforms screened and says how many were left out", async () => {
    const { screen, asked } = screenOf({});
    const r = await searchFiles(
      { engine: withScreen(await engine(), screen), lexicon },
      { version: "motif.query.v2", from: "wordforms", where: { morph: `entry:${ROOT_BACA}` } },
      [{ path: "a.txt", text: "aa bb cc" }],
      { limits: { maxWordforms: 2 } },
    );
    expect(asked.words).toEqual(["aa", "bb"]);
    expect(r.ok && r.value).toMatchObject({ wordforms: 2, truncated: 1 });
  });

  it("delegates case folding of capitalised words to PanGloss casePolicy written-then-lower (#524)", async () => {
    const { screen, asked } = screenOf({ membaca: "maybe" });
    const r = await searchFiles(
      { engine: withScreen(await engine(), screen), lexicon },
      { version: "motif.query.v2", from: "wordforms", where: { morph: `entry:${ROOT_BACA}` } },
      [{ path: "a.txt", text: "Membaca buku\nXqzvk" }],
    );
    expect(asked.words).toEqual(["Membaca", "buku", "Xqzvk"]);
    expect(asked.casePolicy).toBe("written-then-lower");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // Reported under the surface form as written, with its place.
    expect(r.value.hits).toHaveLength(1);
    expect(r.value.hits[0]).toMatchObject({
      wordform: "Membaca",
      answer: "confirmed",
      via: "lowercase",
      occurrenceCount: 1,
      occurrences: [{ path: "a.txt", line: 0, column: 0 }],
    });
    expect(r.value.counts).toEqual({ confirmed: 1, maybe: 0, no: 2, undecided: 0 });
    expect(r.value.wordforms).toBe(3);
  });

  it("keeps a capitalised word's own answer when the grammar accepts it", async () => {
    const { screen } = screenOf({ Bacaan: "undecided", bacaan: "maybe" });
    const r = await searchFiles(
      { engine: withScreen(await engine(), screen), lexicon },
      { version: "motif.query.v2", from: "wordforms", where: { morph: `entry:${ROOT_BACA}` } },
      [{ path: "a.txt", text: "Bacaan" }],
    );
    expect(r.ok && r.value.hits.map((h) => [h.wordform, h.answer])).toEqual([
      ["Bacaan", "undecided"],
    ]);
  });

  it("finds no words in files with nothing readable and still answers", async () => {
    const { screen } = screenOf({});
    const r = await searchFiles(
      { engine: withScreen(await engine(), screen), lexicon },
      { version: "motif.query.v2", from: "wordforms", where: { morph: `entry:${ROOT_BACA}` } },
      [],
    );
    expect(r).toMatchObject({ ok: true, value: { hits: [], wordforms: 0 } });
  });

  it("passes a screen's refusal and a cancel through", async () => {
    const ac = new AbortController();
    ac.abort();
    const { screen } = screenOf({ membaca: "maybe" });
    const r = await searchFiles(
      { engine: withScreen(await engine(), screen), lexicon },
      { version: "motif.query.v2", from: "wordforms", where: { morph: `entry:${ROOT_BACA}` } },
      [{ path: "a.txt", text: "membaca" }],
      { signal: ac.signal },
    );
    expect(r).toMatchObject({ ok: false, error: { code: "cancelled" } });
  });

  it("sends Turkish words once with casePolicy written-then-lower so PanGloss owns casing rules (#524)", async () => {
    const { screen, asked } = screenOf({});
    await searchFiles(
      { engine: withScreen(await engine(), screen), lexicon },
      { version: "motif.query.v2", from: "wordforms", where: { morph: `entry:${ROOT_BACA}` } },
      [{ path: "a.txt", text: "\u0130stanbul I\u015f\u0131k" }],
      { vernacular: vern("tr") },
    );
    expect(asked.words).toEqual(["\u0130stanbul", "I\u015f\u0131k"]);
    expect(asked.casePolicy).toBe("written-then-lower");
  });

  it("sends NFD words once with casePolicy written-then-lower so PanGloss owns normalization (#524)", async () => {
    const { screen, asked } = screenOf({});
    await searchFiles(
      { engine: withScreen(await engine(), screen), lexicon },
      { version: "motif.query.v2", from: "wordforms", where: { morph: `entry:${ROOT_BACA}` } },
      [{ path: "a.txt", text: "E\u0301cole" }],
      { vernacular: vern("not a tag") },
    );
    expect(asked.words).toEqual(["E\u0301cole"]);
    expect(asked.casePolicy).toBe("written-then-lower");
  });

  it("marks a hit that stands on the lowercase answer", async () => {
    const { screen } = screenOf({ membaca: "maybe", bacaan: "maybe" });
    const r = await searchFiles(
      { engine: withScreen(await engine(), screen), lexicon },
      { version: "motif.query.v2", from: "wordforms", where: { morph: `entry:${ROOT_BACA}` } },
      [{ path: "a.txt", text: "Membaca bacaan" }],
    );
    const by = Object.fromEntries((r.ok ? r.value.hits : []).map((h) => [h.wordform, h]));
    expect(by.Membaca?.via).toBe("lowercase");
    expect(by.bacaan?.via).toBeUndefined();
  });

  it("orders hits confirmed, maybe, undecided whatever the file order", async () => {
    const { screen } = screenOf({ bacaan: "undecided", baca: "maybe", membaca: "maybe" });
    const r = await searchFiles(
      { engine: withScreen(await engine(), screen), lexicon },
      { version: "motif.query.v2", from: "wordforms", where: { morph: `entry:${ROOT_BACA}` } },
      [{ path: "a.txt", text: "bacaan baca membaca" }],
    );
    expect(r.ok && r.value.hits.map((h) => h.answer)).toEqual(["confirmed", "maybe", "undecided"]);
  });

  it("keeps only analyses that use the matched MSA, so another sense is not confirmed", async () => {
    const other: Lexicon = {
      ...lexicon,
      msasByGloss: () => [{ entryId: ROOT_BACA, msaIds: ["00000000-0000-0000-0000-0000000000ff"] }],
    };
    const { screen } = screenOf({ membaca: "maybe" });
    const r = await searchFiles(
      { engine: withScreen(await engine(), screen), lexicon: other },
      { version: "motif.query.v2", from: "wordforms", where: { morph: "read" } },
      [{ path: "a.txt", text: "membaca" }],
    );
    expect(r.ok && r.value.hits).toEqual([]);
    expect(r.ok && r.value.counts.no).toBe(1);
  });

  it("passes the omitted files through and does not search a cancelled run's files", async () => {
    const { screen } = screenOf({});
    const omitted = { files: 3, oversize: 1, overTotal: 2 };
    const r = await searchFiles(
      { engine: withScreen(await engine(), screen), lexicon },
      { version: "motif.query.v2", from: "wordforms", where: { morph: `entry:${ROOT_BACA}` } },
      [{ path: "a.txt", text: "aa" }],
      { omitted },
    );
    expect(r.ok && r.value.omitted).toEqual(omitted);
  });
});

describe("collectFiles", () => {
  const cand = (path: string, size: number, text = path) => ({ path, size, read: () => text });

  it("counts a file over the per-file size, over the total, and past the file count separately", async () => {
    const r = await collectFiles(
      [cand("a", 40), cand("big", 500), cand("b", 40), cand("c", 40), cand("d", 1), cand("e", 1)],
      { maxFiles: 3, maxFileBytes: 100, maxTotalBytes: 100 },
    );
    // big is over the size limit; c would take the total past 100; d fits; e is past the count.
    expect(r.files.map((f) => f.path)).toEqual(["a", "b", "d"]);
    expect(r.omitted).toEqual({ files: 1, oversize: 1, overTotal: 1 });
  });

  it("does not read what it leaves out", async () => {
    const read = vi.fn(() => "x");
    await collectFiles(
      [
        { path: "big", size: 500, read },
        { path: "a", size: 1, read },
        { path: "b", size: 1, read },
      ],
      { maxFiles: 1, maxFileBytes: 100 },
    );
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("counts files past the count limit", async () => {
    const r = await collectFiles([cand("a", 1), cand("b", 1), cand("c", 1)], { maxFiles: 1 });
    expect(r.files).toHaveLength(1);
    expect(r.omitted).toEqual({ files: 2, oversize: 0, overTotal: 0 });
  });

  it("skips a file that cannot be read without failing", async () => {
    const r = await collectFiles(
      [
        {
          path: "gone",
          size: 1,
          read: () => {
            throw new Error("ENOENT");
          },
        },
        cand("a", 1),
      ],
      {},
    );
    expect(r.files.map((f) => f.path)).toEqual(["a"]);
  });

  it("stops when the signal aborts", async () => {
    const ac = new AbortController();
    ac.abort();
    expect((await collectFiles([cand("a", 1)], {}, { signal: ac.signal })).files).toEqual([]);
  });
});

describe("collectFiles, listing and yielding", () => {
  it("yields to the event loop between files", async () => {
    let ticks = 0;
    const timer = setInterval(() => ticks++, 0);
    const cands = Array.from({ length: 20 }, (_, i) => ({
      path: `f${i}`,
      size: 1,
      read: () => "x",
    }));
    await collectFiles(cands, {}, { sliceMs: 0 });
    clearInterval(timer);
    expect(ticks).toBeGreaterThan(0);
  });
});

describe("code files in findWordforms", () => {
  const require = createRequire(import.meta.url);
  const code = createCodeExtractors(async (file) => {
    const path =
      file === RUNTIME_FILE
        ? require.resolve("web-tree-sitter/web-tree-sitter.wasm")
        : join(
            dirname(require.resolve("@vscode/tree-sitter-wasm/package.json")),
            "wasm",
            `${file}.wasm`,
          );
    return new Uint8Array(await readFile(path));
  });
  const samples: [string, string, string][] = [
    ["a.ts", "// membaca buku\nconst x = 1;\n", "membaca"],
    ["a.js", "/* membaca buku */\nlet x;\n", "membaca"],
    ["a.py", "# membaca buku\nx = 1\n", "membaca"],
    ["a.cs", "// membaca buku\nint x;\n", "membaca"],
    ["a.rs", "// membaca buku\nfn f() {}\n", "membaca"],
  ];

  for (const [path, text, word] of samples) {
    it(`finds a comment word in ${path} at its raw place`, async () => {
      const { wordforms, skipped } = await findWordforms([{ path, text }], { segmenter, code });
      expect(skipped).toEqual([]);
      const o = wordforms.get(word)?.occurrences[0];
      expect(o && text.slice(o.start, o.end)).toBe(word);
      expect(wordforms.has("const")).toBe(false);
    });
  }

  it("picks the extractor by languageId when the name says nothing", async () => {
    const text = "# membaca buku\n";
    const { wordforms } = await findWordforms(
      [{ path: "Untitled-1", text, languageId: "python" }],
      { segmenter, code },
    );
    expect(wordforms.has("membaca")).toBe(true);
  });

  it("skips a code file when no code extractors are given", async () => {
    const { skipped } = await findWordforms([{ path: "a.ts", text: "// membaca\n" }], {
      segmenter,
    });
    expect(skipped).toEqual(["a.ts"]);
  });

  it("a grammar that fails to load is an error value for each file, apart from no reader, and the search goes on", async () => {
    const broken = createCodeExtractors(async () => {
      throw new Error("no wasm");
    });
    const { wordforms, skipped, errors } = await findWordforms(
      [
        { path: "a.ts", text: "// membaca\n" },
        { path: "b.txt", text: "baca" },
        { path: "c.exe", text: "x" },
        { path: "d.cs", text: "// x\n" },
      ],
      { segmenter, code: broken },
    );
    expect(skipped).toEqual(["c.exe"]);
    expect(errors).toEqual([
      { path: "a.ts", message: "could not load the TypeScript grammar: no wasm" },
      { path: "d.cs", message: "could not load the C# grammar: no wasm" },
    ]);
    expect(wordforms.has("baca")).toBe(true);
  });

  it("an extractor that throws is a per-file error and the other files are still read", async () => {
    const throwing = {
      get: async () => ({
        id: "x",
        kinds: [],
        extract: () => {
          throw new Error("parse blew up");
        },
      }),
    };
    const { wordforms, errors } = await findWordforms(
      [
        { path: "a.ts", text: "// membaca\n" },
        { path: "b.txt", text: "baca" },
      ],
      { segmenter, code: throwing },
    );
    expect(errors).toEqual([{ path: "a.ts", message: "extraction failed: parse blew up" }]);
    expect(wordforms.has("baca")).toBe(true);
  });

  it("lists the files whose extractor had something to say", async () => {
    const { diagnosed } = await findWordforms(
      [
        { path: "bad.json", text: '{"a": "membaca buku"' },
        { path: "ok.txt", text: "baca" },
      ],
      { segmenter },
    );
    expect(diagnosed).toEqual(["bad.json"]);
  });

  it("loads only the grammars of the languages searched", async () => {
    const asked: string[] = [];
    const lazy = createCodeExtractors(async (file) => {
      asked.push(file);
      return new Uint8Array(0);
    });
    await findWordforms([{ path: "a.txt", text: "baca" }], { segmenter, code: lazy });
    expect(asked).toEqual([]);
  });

  it("reports each read file's diagnostics, an empty list when it is clean, and never blocks", async () => {
    const seen: [string, string[]][] = [];
    const { wordforms } = await findWordforms(
      [
        { path: "bad.json", text: '{"a": "membaca buku"' },
        { path: "ok.txt", text: "baca" },
        { path: "x.exe", text: "zzz" },
      ],
      {
        segmenter,
        onDiagnostics: (file, diagnostics) =>
          seen.push([file.path, diagnostics.map((d) => d.code)]),
      },
    );
    expect(seen.map(([p]) => p)).toEqual(["bad.json", "ok.txt"]);
    expect(seen[0]?.[1][0]).toMatch(/^json\./);
    expect(seen[1]?.[1]).toEqual([]);
    expect(wordforms.has("baca")).toBe(true);
  });

  it("a throwing diagnostics callback does not stop the search", async () => {
    const { wordforms } = await findWordforms([{ path: "a.txt", text: "baca" }], {
      segmenter,
      onDiagnostics: () => {
        throw new Error("boom");
      },
    });
    expect(wordforms.has("baca")).toBe(true);
  });
});
