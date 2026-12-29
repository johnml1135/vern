import { describe, expect, it } from "vitest";
import {
  exportSearch,
  type FileCandidate,
  searchFiles,
  searchFilesRouted,
  searchMostFrequent,
  searchWorkspaceStream,
  vernacularFilter,
} from "../src/index.ts";
import { GO, member, QUERY, type QueryEngineHooks, queryEngine } from "./query-engine.ts";

const tamilVern = () => vernacularFilter(["ta"], () => ({ default: "ta" }));
const SUFFIXES = ["கிறான்", "ந்தான்", "வதற்காக", "ல்ல", "வோம்", "ல்லுங்கள்"];

/** English prose and code-ish JSON first, then Tamil files: the order that starved the old first-20000 cap. */
function corpus(opts: { noise: number; tamil: number; log?: string[] }): {
  candidates: AsyncGenerator<FileCandidate>;
  read: () => number;
  bytes: () => number;
} {
  let reads = 0;
  let bytes = 0;
  async function* gen(): AsyncGenerator<FileCandidate> {
    for (let i = 0; i < opts.noise; i++) {
      const json = i % 2 === 0;
      const words = Array.from({ length: 20 }, (_, k) => `word${i}x${k}`);
      const text = json
        ? JSON.stringify({ [`key_${i}`]: words.join(" "), n: i })
        : `${words.join(" ")} 2024 foo_bar baseline\n`;
      yield {
        path: `noise/${i}.${json ? "json" : "txt"}`,
        size: text.length,
        read: () => {
          reads++;
          bytes += text.length;
          opts.log?.push(`read ${i}`);
          return text;
        },
      };
    }
    for (let i = 0; i < opts.tamil; i++) {
      const text = `${GO}${SUFFIXES[i % SUFFIXES.length]}${"அ".repeat(i % 7)} வந்தான் hello ${i}\n`;
      yield {
        path: `tamil/${i}.txt`,
        size: text.length,
        read: () => {
          reads++;
          bytes += text.length;
          opts.log?.push(`read t${i}`);
          return text;
        },
      };
    }
  }
  return { candidates: gen(), read: () => reads, bytes: () => bytes };
}

describe("searchWorkspaceStream", () => {
  it("finds a root's forms in Tamil files that follow thousands of English and code files, and counts the tokens PanGloss ignores", async () => {
    // 1600 noise files x 20 distinct words is 32000 distinct Latin words, none of them a word of the grammar.
    const { engine, chunks } = queryEngine({
      answer: (w) =>
        /\p{Script=Tamil}/u.test(w)
          ? { answer: w.includes(GO) ? "used" : "not-used" }
          : { answer: "ignored", reason: "script.outside" },
    });
    const c = corpus({ noise: 1600, tamil: 120 });
    const base = process.memoryUsage().heapUsed;
    let peak = 0;
    const r = await searchWorkspaceStream({ engine }, QUERY, c.candidates, {
      vernacular: tamilVern(),
      limits: { maxWordforms: 20_000 },
      onProgress: () => {
        peak = Math.max(peak, process.memoryUsage().heapUsed - base);
      },
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const forms = r.value.hits.map((h) => h.wordform);
    expect(forms.length).toBeGreaterThan(30);
    expect(forms.every((w) => w.includes(GO))).toBe(true);
    expect(r.value.counts.confirmed).toBe(forms.length);
    // An ignored word uses no word budget and is neither listed nor counted as searched.
    const tamil = chunks.flat().filter((w) => /\p{Script=Tamil}/u.test(w));
    expect(r.value.wordforms).toBe(tamil.length);
    expect(r.value.truncated).toBe(0);
    expect(r.value.prescreened).toBeGreaterThan(32_000);
    expect(r.value.files).toBe(1720);
    // Memory follows the vocabulary, not the 1720 files: a generous bound.
    expect(peak).toBeLessThan(150_000_000);
  });

  it("reads one file at a time and asks while it reads: no whole-corpus array", async () => {
    const { engine, chunks } = queryEngine();
    const log: string[] = [];
    const c = corpus({ noise: 0, tamil: 300, log });
    let live = 0;
    let maxLive = 0;
    const r = await searchWorkspaceStream({ engine }, QUERY, c.candidates, {
      vernacular: tamilVern(),
      batch: 20,
      onDiagnostics: () => {
        live++;
        maxLive = Math.max(maxLive, live);
        // The file is processed in the same turn it was read: the next read comes after.
        live--;
      },
      onProgress: (p) => {
        log.push(`done ${p.files}`);
        log.push(`chunks ${chunks.length}`);
      },
    });
    expect(r.ok).toBe(true);
    // Each read is followed by that file's own completion before the next read.
    const reads = log.filter((l) => l.startsWith("read "));
    expect(reads).toHaveLength(300);
    for (let k = 1; k < 300; k++) {
      const at = log.indexOf(reads[k] as string);
      expect(log[at - 2]).toBe(`done ${k}`);
    }
    // Chunks went out long before the last file was read, each of exactly the chunk size but the last.
    expect(chunks.slice(0, -1).every((c) => c.length === 20)).toBe(true);
    const firstScreen = log.indexOf("chunks 1");
    expect(firstScreen).toBeGreaterThan(0);
    expect(firstScreen).toBeLessThan(log.length / 2);
    expect(maxLive).toBe(1);
  });

  it("a cancel while reading stops reading and keeps every settled word, saying files were left unread", async () => {
    const ac = new AbortController();
    const { engine } = queryEngine();
    const c = corpus({ noise: 0, tamil: 500 });
    const r = await searchWorkspaceStream({ engine }, QUERY, c.candidates, {
      vernacular: tamilVern(),
      signal: ac.signal,
      batch: 5,
      onProgress: (p) => {
        if (p.files === 10) ac.abort();
      },
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(c.read()).toBeLessThanOrEqual(11);
    expect(r.value.coverage.stopped).toEqual({ unreadFiles: true });
    expect(r.value.counts.confirmed).toBeGreaterThan(0);
    expect(r.value.coverage.words.searched).toBeLessThanOrEqual(r.value.coverage.words.total);
    expect(r.value.coverage.words.searched).toBe(r.value.counts.confirmed + r.value.counts.no);
  });

  it("a cancel during a chunk keeps the rows that chunk settled, and no further chunk is asked", async () => {
    const ac = new AbortController();
    const { engine, chunks } = queryEngine({
      onChunk: (call) => {
        if (call === 2) ac.abort();
      },
      settledOnCancel: 3,
    });
    const c = corpus({ noise: 0, tamil: 400 });
    const r = await searchWorkspaceStream({ engine }, QUERY, c.candidates, {
      vernacular: tamilVern(),
      signal: ac.signal,
      batch: 20,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(chunks).toHaveLength(2);
    expect(r.value.wordforms).toBe(23);
    expect(r.value.coverage.stopped).toEqual({ unreadFiles: true });
    expect(c.read()).toBeLessThan(400);
  });

  it("a cancel after every file was read says so: words were left, no file was", async () => {
    const ac = new AbortController();
    const { engine } = queryEngine({ onChunk: () => ac.abort() });
    const r = await searchWorkspaceStream(
      { engine },
      QUERY,
      [{ path: "a.txt", size: 10, read: () => `${GO} ${GO}அ` }],
      { vernacular: tamilVern(), signal: ac.signal },
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.coverage.stopped).toEqual({ unreadFiles: false });
    expect(r.value.coverage.words).toEqual({ searched: 0, total: 2 });
  });

  it("lists confirmed words first, then undecided, most tokens first and then as first seen", async () => {
    const [a, b, d, e] = [`${GO}அ`, `${GO}ஆ`, `${GO}இ`, `${GO}ஈ`];
    const { engine } = queryEngine({
      answer: (w) =>
        w === a ? { answer: "undecided", reason: "parse.work_limit" } : { answer: "used" },
    });
    const partials: string[][] = [];
    const r = await searchWorkspaceStream(
      { engine },
      QUERY,
      [{ path: "a.txt", size: 10, read: () => `${a} ${a} ${a} ${b} ${d} ${e} ${e}` }],
      {
        vernacular: tamilVern(),
        batch: 2,
        partialMs: 0,
        onPartial: (o) => partials.push(o.hits.map((h) => h.wordform)),
      },
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.hits.map((h) => h.wordform)).toEqual([e, b, d, a]);
    expect(r.value.hits.at(-1)).toMatchObject({ answer: "undecided", reason: "parse.work_limit" });
    expect(r.value.tokens).toEqual({ confirmed: 4, undecided: 3, no: 0 });
    // The live list is in the same order.
    expect(partials.at(-1)).toEqual([e, b, d, a]);
  });

  it("names the item that matched nothing beside the ones that did", async () => {
    const { engine } = queryEngine({
      members: [
        member("go", { kind: "class", entries: 2, msas: 3, suppliedEntries: 1 }),
        member("zzz", { kind: "class", status: "absent", entries: 0, msas: 0 }),
      ],
    });
    const r = await searchWorkspaceStream(
      { engine },
      QUERY,
      [{ path: "a.txt", size: 10, read: () => GO }],
      { vernacular: tamilVern() },
    );
    expect(r.ok && r.value.resolved).toEqual([
      { token: "go", kind: "class", entries: 3, msas: 4 },
      { token: "zzz", kind: "class", entries: 0, msas: 0, absent: true },
    ]);
  });

  it("is a no_match error naming the items when the grammar has none of them, after the first chunk", async () => {
    const { engine, chunks } = queryEngine({
      members: [member("zzz", { kind: "class", status: "absent", entries: 0, msas: 0 })],
    });
    const c = corpus({ noise: 0, tamil: 300 });
    const r = await searchWorkspaceStream({ engine }, QUERY, c.candidates, {
      vernacular: tamilVern(),
      batch: 5,
    });
    expect(r).toMatchObject({ ok: false, error: { code: "no_match" } });
    expect(!r.ok && r.error.message).toContain('"zzz"');
    expect(chunks).toHaveLength(1);
    expect(c.read()).toBeLessThan(300);
  });

  it("reports what the limits left out, with the limits in force", async () => {
    const { engine } = queryEngine();
    const big = { path: "big.txt", size: 5000, read: () => `${GO} `.repeat(10) };
    const mk = (i: number): FileCandidate => ({
      path: `t${i}.txt`,
      size: 20,
      read: () => `${GO}${"அ".repeat(i + 1)}`,
    });
    const r = await searchWorkspaceStream(
      { engine },
      QUERY,
      [mk(0), big, mk(1), mk(2), mk(3), mk(4)],
      {
        vernacular: tamilVern(),
        limits: { maxFiles: 3, maxFileBytes: 1000, maxWordforms: 2 },
      },
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.omitted).toEqual({ files: 2, oversize: 1, overTotal: 0 });
    expect(r.value.wordforms).toBe(2);
    expect(r.value.truncated).toBe(1);
    expect(r.value.limits).toMatchObject({ maxFiles: 3, maxWordforms: 2 });
  });

  it("keeps the places of a word that recurs across files, capped per word", async () => {
    const { engine } = queryEngine();
    const files: FileCandidate[] = Array.from({ length: 150 }, (_, i) => ({
      path: `f${i}.txt`,
      size: 10,
      read: () => `${GO}\n`,
    }));
    const r = await searchWorkspaceStream({ engine }, QUERY, files, {
      vernacular: tamilVern(),
      batch: 10,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const [hit] = r.value.hits;
    expect(hit?.wordform).toBe(GO);
    expect(hit?.occurrenceCount).toBe(150);
    expect(hit?.occurrences).toHaveLength(100);
  });
});

const textFiles = (texts: string[]) =>
  texts.map((text, i) => ({ path: `f${i}.txt`, text, languageId: "plaintext" }));

describe("the export of a stopped search", () => {
  it("starts with Partial: and says the files left were not read (vern#776)", async () => {
    const ctl = new AbortController();
    const { engine } = queryEngine();
    const r = await searchFiles({ engine }, QUERY, textFiles([`${GO} வா`, "மரம்", "வீடு"]), {
      signal: ctl.signal,
      batch: 2,
      onProgress: () => ctl.abort(),
    });
    expect(r.ok && exportSearch(r.value, "tsv").split("\n")[0]).toContain(
      "# Partial: searched 2 of 2 words found in the 1 file read; stopped before the rest were read;",
    );
  });
});

describe("searchMostFrequent (#282)", () => {
  it("fills the word limit with words PanGloss does not ignore, also ones first seen after the cut", async () => {
    const files = textFiles(["கல் பல் சொல்", "the the the and and and for for for", "நெல் நெல்"]);
    const { engine } = queryEngine({
      answer: (w) => ({ answer: /^[a-z]+$/.test(w) ? "ignored" : "used" }),
    });
    const r = await searchMostFrequent(
      (extra) =>
        searchFiles({ engine }, QUERY, files, {
          ...extra,
          limits: { maxWordforms: 3 },
          batch: 2,
        }),
      3,
    );
    expect(r.ok && r.value.hits.map((h) => h.wordform)).toEqual(["நெல்", "கல்", "சொல்"]);
    expect(r.ok && r.value.coverage.words).toEqual({ searched: 3, total: 4 });
  });
});

const latinIgnored: QueryEngineHooks["answer"] = (w) => ({
  answer: /^[a-z]+$/.test(w) ? "ignored" : "used",
});

describe("searchMostFrequent with a project whose grammar refuses the query (vern#776)", () => {
  const good = () => queryEngine({ answer: latinIgnored }).engine;
  /** `asked` gets the size of each request. */
  const refusing = (asked: number[] = []) => ({
    ...good(),
    queryWords: async (_query: unknown, words: readonly string[]) => {
      asked.push(words.length);
      return { ok: false as const, error: { code: "query_refused", message: "no such entry" } };
    },
  });
  const file = (path: string, text: string) => ({ path, text, languageId: "plaintext" });
  const hindi = file("h.txt", "घर पानी");
  const tamil = [file("t0.txt", "கல் பல்"), file("t1.txt", "சொல் சொல் நெல் நெல் வீடு வீடு")];

  it.each([
    ["first", [hindi, ...tamil]],
    ["last", [...tamil, hindi]],
  ])("gives its words no place and names it, read %s", async (_name, files) => {
    const tam = good();
    const oth = refusing();
    const r = await searchMostFrequent(
      (extra) =>
        searchFilesRouted(
          {
            catalog: [
              { project: "tam", vernacular: ["ta"] },
              { project: "oth", vernacular: ["hi"] },
            ],
            sources: (f) => ({ default: f.path.startsWith("h") ? "hi" : "ta" }),
            depsFor: async (p) => ({ ok: true, value: { engine: p === "tam" ? tam : oth } }),
          },
          QUERY,
          files,
          { ...extra, limits: { maxWordforms: 3 } },
        ),
      3,
    );
    expect(r.ok && r.value.hits.map((h) => h.wordform)).toEqual(["சொல்", "நெல்", "வீடு"]);
    expect(r.ok && r.value.coverage.words).toEqual({ searched: 3, total: 7 });
    expect(r.ok && r.value.refused).toEqual([{ project: "oth", message: "no such entry" }]);
  });

  it("holds no place for the word that made the request at the limit refused (vern#778)", async () => {
    const tam = good();
    const asked: number[] = [];
    const oth = refusing(asked);
    const r = await searchFilesRouted(
      {
        catalog: [
          { project: "tam", vernacular: ["ta"] },
          { project: "oth", vernacular: ["hi"] },
        ],
        sources: (f) => ({ default: f.path.startsWith("h") ? "hi" : "ta" }),
        depsFor: async (p) => ({ ok: true, value: { engine: p === "tam" ? tam : oth } }),
      },
      QUERY,
      [file("h.txt", "घर पानी आम नमक दूध"), file("t.txt", "கல் பல் சொல்")],
      { limits: { maxWordforms: 3 } },
    );
    expect(r.ok && r.value.hits.map((h) => h.wordform)).toEqual(["கல்", "பல்", "சொல்"]);
    expect(r.ok && r.value.coverage.words).toEqual({ searched: 3, total: 8 });
    expect(asked).toEqual([3]);
  });

  it("asks a project none of whose words came up while choosing one word, so it is named", async () => {
    const tam = good();
    const asked: number[] = [];
    const oth = refusing(asked);
    const many = Array.from({ length: 600 }, (_, i) => `க${"அ".repeat(i)}`).join(" ");
    const r = await searchMostFrequent(
      (extra) =>
        searchFilesRouted(
          {
            catalog: [
              { project: "tam", vernacular: ["ta"] },
              { project: "oth", vernacular: ["hi"] },
            ],
            sources: (f) => ({ default: f.path.startsWith("h") ? "hi" : "ta" }),
            depsFor: async (p) => ({ ok: true, value: { engine: p === "tam" ? tam : oth } }),
          },
          QUERY,
          [file("t.txt", `${many} ${many}`), hindi],
          // The first pass counts four times the limit, more than the files hold here.
          { ...extra, limits: { maxWordforms: 200 } },
        ),
      200,
    );
    expect(r.ok && r.value.refused?.map((x) => x.project)).toEqual(["oth"]);
    expect(asked).toEqual([1]);
  });
});

describe("searchMostFrequent while choosing", () => {
  const files = textFiles(["கல் பல்", "the and for", "சொல் சொல் நெல் நெல்"]);
  const search = (engine: ReturnType<typeof queryEngine>["engine"], signal?: AbortSignal) =>
    searchMostFrequent(
      (extra) =>
        searchFiles({ engine }, QUERY, files, {
          ...extra,
          ...(signal ? { signal } : {}),
          limits: { maxWordforms: 2 },
        }),
      2,
    );

  it("asks a whole chunk, not only the places left", async () => {
    const { engine, chunks } = queryEngine({ answer: latinIgnored });
    await search(engine);
    // The first pass, one request for every word it left out, then the second pass.
    expect(chunks.map((c) => c.length)).toEqual([2, 5, 2]);
  });

  it("reports progress", async () => {
    const { engine } = queryEngine({ answer: latinIgnored });
    const seen: number[] = [];
    await searchMostFrequent(
      (extra) => searchFiles({ engine }, QUERY, files, { ...extra, limits: { maxWordforms: 2 } }),
      2,
      (p) => seen.push(p.searched),
    );
    expect(seen).toEqual([4]);
  });

  it.each([2, 3])("a cancel in request %i gives the first pass, marked stopped", async (call) => {
    const ctl = new AbortController();
    const { engine } = queryEngine({
      answer: latinIgnored,
      onChunk: (n) => n === call && ctl.abort(),
    });
    const r = await search(engine, ctl.signal);
    expect(r.ok && r.value.hits.map((h) => h.wordform)).toEqual(["கல்", "பல்"]);
    expect(r.ok && r.value.coverage).toMatchObject({
      words: { searched: 2 },
      files: { searched: 3, total: 3 },
      stopped: { unreadFiles: false },
    });
  });
});

describe("a cancel while the last file's words are asked (vern#776)", () => {
  it.each([
    [1, false],
    [2, true],
  ])("with %i file(s) says files were left unread: %s", async (count, unreadFiles) => {
    const ctl = new AbortController();
    const { engine } = queryEngine({ onChunk: () => ctl.abort() });
    const r = await searchFiles({ engine }, QUERY, textFiles([`${GO} வா`, "மரம்"].slice(0, count)), {
      signal: ctl.signal,
      batch: 2,
    });
    expect(r.ok && r.value.coverage.stopped).toEqual({ unreadFiles });
  });
});
