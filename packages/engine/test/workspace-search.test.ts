import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  extractorForPath,
  findWordforms,
  type Lexicon,
  parseQueryText,
  type QueryScreen,
  type QueryScreenRow,
  resolveQuery,
  ServeEngine,
  searchWorkspace,
} from "../src/index.ts";

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const fakeServe = here("../src/fake-pangloss.ts");
const transcript = here("./fixtures/indonesian.transcript.jsonl");

const ROOT_BACA = "22821834-bee9-4902-a6bc-8507ab88dfc4";
const BUILD = "pangloss/0.39.21+55253ad82f7b2d7943985664989bd4826f67c27a";

const lexicon: Lexicon = {
  entriesByGloss: (g) => (g.toLowerCase() === "read" ? [ROOT_BACA] : []),
  stemEntriesByCategory: (c) => (c.toLowerCase() === "verb" ? [ROOT_BACA, "e2"] : []),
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

  it("turns a gloss into entry ids", () => {
    expect(resolveQuery(q("Read"), lexicon)).toEqual({
      ok: true,
      value: {
        query: { ...q("x"), where: { morph: `entry:${ROOT_BACA}` } },
        resolved: [{ token: "Read", kind: "gloss", entries: 1 }],
      },
    });
  });

  it("turns root.class:CATEGORY into stem entry ids and drops duplicates across items", () => {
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
          { token: "verb", kind: "category", entries: 2 },
          { token: "read", kind: "gloss", entries: 1 },
        ],
      },
    });
  });

  it("leaves entry:, msa: and other spellings for the compiler", () => {
    const query = q("entry:a", "form:b");
    expect(resolveQuery(query, lexicon)).toEqual({ ok: true, value: { query, resolved: [] } });
  });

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
  it("finds words with line, column and raw range, over CRLF too", () => {
    const text = "membaca baca\r\nBaca membaca\r\n";
    const { wordforms } = findWordforms([{ path: "a.txt", text }]);
    expect([...wordforms.keys()]).toEqual(["membaca", "baca", "Baca"]);
    const m = wordforms.get("membaca");
    expect(m?.count).toBe(2);
    expect(m?.occurrences).toEqual([
      { path: "a.txt", line: 0, column: 0, start: 0, end: 7 },
      { path: "a.txt", line: 1, column: 5, start: 19, end: 26 },
    ]);
    for (const o of m?.occurrences ?? []) expect(text.slice(o.start, o.end)).toBe("membaca");
  });

  it("reads prose only: Markdown code and markup are not words", () => {
    const text = "Saya **membaca** buku.\n\n```\nxqzvk\n```\n";
    const { wordforms } = findWordforms([{ path: "a.md", text }]);
    expect([...wordforms.keys()]).toEqual(["Saya", "membaca", "buku"]);
    const o = wordforms.get("membaca")?.occurrences[0];
    expect(text.slice(o?.start, o?.end)).toBe("membaca");
  });

  it("maps words in USFM back to the raw file", () => {
    const text = "\\id MAT\n\\c 1\n\\p\n\\v 1 membaca \\w baca|x\\w* buku\n";
    const { wordforms } = findWordforms([{ path: "a.usfm", text }]);
    const o = wordforms.get("membaca")?.occurrences[0];
    expect(o && text.slice(o.start, o.end)).toBe("membaca");
    expect(o?.line).toBe(3);
  });

  it("keeps apostrophes and hyphens inside words, not at their edges", () => {
    const { wordforms } = findWordforms([
      { path: "a.txt", text: "ka'bar rata-rata don\u2019t 'quoted' -dash- a--b" },
    ]);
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

  it("skips spans whose language set excludes the vernacular and counts spans with none", () => {
    const text = "The [kitabu]{ws=qaa} and [كتاب]{ws=ar}\n";
    const { wordforms } = findWordforms([{ path: "a.fw.md", text }], { vernacular: ["qaa"] });
    expect([...wordforms.keys()].sort()).toEqual(["The", "and", "kitabu"].sort());
    const all = findWordforms([{ path: "a.fw.md", text }]);
    expect(all.wordforms.has("كتاب")).toBe(true);
  });

  it("matches a language tag by its primary subtag", () => {
    const text = "[kitabu]{ws=id-ID} [buku]{ws=en}\n";
    const { wordforms } = findWordforms([{ path: "a.fw.md", text }], { vernacular: ["id"] });
    expect([...wordforms.keys()]).toEqual(["kitabu"]);
  });

  it("caps kept occurrences but counts all, and lists files it cannot read", () => {
    const { wordforms, skipped } = findWordforms(
      [
        { path: "a.txt", text: "x x x x" },
        { path: "b.bin", text: "x" },
      ],
      { maxOccurrences: 2 },
    );
    expect(wordforms.get("x")).toMatchObject({ count: 4 });
    expect(wordforms.get("x")?.occurrences).toHaveLength(2);
    expect(skipped).toEqual(["b.bin"]);
  });

  it("chooses the extractor by the longest known extension", () => {
    expect(extractorForPath("Notes.FW.MD")?.id).not.toBe(extractorForPath("notes.md")?.id);
    expect(extractorForPath("a.exe")).toBeUndefined();
  });
});

describe("searchWorkspace", () => {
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
  const screenOf = (answers: Record<string, QueryScreenRow["answer"]>) => {
    const asked: { objects: unknown; words: string[] } = { objects: undefined, words: [] };
    const screen: QueryScreen = {
      async screen(objects, words) {
        asked.objects = objects;
        asked.words = words;
        return {
          ok: true,
          value: {
            rows: words.map((wordform, index) => ({
              index,
              wordform,
              answer: answers[wordform] ?? "no",
            })),
            status: { state: "followed", members: [] },
            build: BUILD,
          },
        };
      },
    };
    return { screen, asked };
  };

  it("resolves a gloss, screens the distinct wordforms and attaches occurrences", async () => {
    const { screen, asked } = screenOf({ membaca: "maybe", bacaan: "undecided" });
    const r = await searchWorkspace(
      { screen, engine: await engine(), lexicon },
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
      wordforms: 3,
      truncated: 0,
      resolved: [{ token: "read", kind: "gloss", entries: 1 }],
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

  it("returns an unmatched gloss as an error and screens nothing", async () => {
    const { screen, asked } = screenOf({});
    const r = await searchWorkspace(
      { screen, engine: await engine(), lexicon },
      { version: "motif.query.v2", from: "wordforms", where: { morph: "nothing" } },
      [{ path: "a.txt", text: "membaca" }],
    );
    expect(r).toMatchObject({ ok: false, error: { code: "no_match" } });
    expect(asked.words).toEqual([]);
  });

  it("limits the wordforms screened and says how many were left out", async () => {
    const { screen, asked } = screenOf({});
    const r = await searchWorkspace(
      { screen, engine: await engine(), lexicon },
      { version: "motif.query.v2", from: "wordforms", where: { morph: `entry:${ROOT_BACA}` } },
      [{ path: "a.txt", text: "aa bb cc" }],
      { maxWordforms: 2 },
    );
    expect(asked.words).toEqual(["aa", "bb"]);
    expect(r.ok && r.value).toMatchObject({ wordforms: 3, truncated: 1 });
  });

  it("tries the lowercase form of a capitalised word the grammar does not accept", async () => {
    const { screen, asked } = screenOf({ membaca: "maybe" });
    const r = await searchWorkspace(
      { screen, engine: await engine(), lexicon },
      { version: "motif.query.v2", from: "wordforms", where: { morph: `entry:${ROOT_BACA}` } },
      [{ path: "a.txt", text: "Membaca buku\nXqzvk" }],
    );
    expect(asked.words).toEqual(["Membaca", "buku", "Xqzvk", "membaca", "xqzvk"]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // Reported under the surface form as written, with its place.
    expect(r.value.hits).toHaveLength(1);
    expect(r.value.hits[0]).toMatchObject({
      wordform: "Membaca",
      answer: "confirmed",
      occurrenceCount: 1,
      occurrences: [{ path: "a.txt", line: 0, column: 0 }],
    });
    expect(r.value.counts).toEqual({ confirmed: 1, maybe: 0, no: 2, undecided: 0 });
    expect(r.value.wordforms).toBe(3);
  });

  it("keeps a capitalised word's own answer when the grammar accepts it", async () => {
    const { screen } = screenOf({ Bacaan: "undecided", bacaan: "maybe" });
    const r = await searchWorkspace(
      { screen, engine: await engine(), lexicon },
      { version: "motif.query.v2", from: "wordforms", where: { morph: `entry:${ROOT_BACA}` } },
      [{ path: "a.txt", text: "Bacaan" }],
    );
    expect(r.ok && r.value.hits.map((h) => [h.wordform, h.answer])).toEqual([
      ["Bacaan", "undecided"],
    ]);
  });

  it("finds no words in files with nothing readable and still answers", async () => {
    const { screen } = screenOf({});
    const r = await searchWorkspace(
      { screen, engine: await engine(), lexicon },
      { version: "motif.query.v2", from: "wordforms", where: { morph: `entry:${ROOT_BACA}` } },
      [],
    );
    expect(r).toMatchObject({ ok: true, value: { hits: [], wordforms: 0 } });
  });

  it("passes a screen's refusal and a cancel through", async () => {
    const ac = new AbortController();
    ac.abort();
    const { screen } = screenOf({ membaca: "maybe" });
    const r = await searchWorkspace(
      { screen, engine: await engine(), lexicon },
      { version: "motif.query.v2", from: "wordforms", where: { morph: `entry:${ROOT_BACA}` } },
      [{ path: "a.txt", text: "membaca" }],
      { signal: ac.signal },
    );
    expect(r).toMatchObject({ ok: false, error: { code: "cancelled" } });
  });
});
