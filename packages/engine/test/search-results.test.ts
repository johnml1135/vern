import { describe, expect, it } from "vitest";
import {
  exportSearch,
  type FileCandidate,
  needsTrace,
  type StreamControl,
  searchMostFrequent,
  searchWorkspaceStream,
  traceHits,
  vernacularFilter,
  type WorkspaceHit,
} from "../src/index.ts";
import { GO, QUERY, queryEngine } from "./query-engine.ts";

const tamil = () => vernacularFilter(["ta"], () => ({ default: "ta" }));

/** A grammar where `decide` says which of the root's forms use it. */
const engineWith = (
  decide: (word: string) => "uses" | "no" = () => "uses",
  hooks: { onChunk?: (call: number) => unknown } = {},
) =>
  queryEngine({
    answer: (w) => ({ answer: w.includes(GO) && decide(w) === "uses" ? "used" : "not-used" }),
    ...hooks,
  });

/** `n` distinct Tamil forms of the root, each in its own file, form i written i+1 times in file i... (see `tokens`). */
function files(forms: string[], tokens: (i: number) => number = () => 1): FileCandidate[] {
  return forms.map((w, i) => {
    const text = `${Array.from({ length: tokens(i) }, () => w).join(" ")}\n`;
    return { path: `f${i}.txt`, size: text.length, read: () => text };
  });
}
const forms = (n: number) =>
  Array.from(
    { length: n },
    (_, i) => `${GO}${"அ".repeat(1 + (i % 5))}${"ஆ".repeat(1 + Math.floor(i / 5))}`,
  );

describe("traced morph lines (#284)", () => {
  it("answers every word in chunks and traces none of them: a trace waits for a shown row", async () => {
    const list = forms(1500);
    const { engine, chunks, traces } = engineWith((w) =>
      list.indexOf(w) % 3 === 0 ? "uses" : "no",
    );
    const r = await searchWorkspaceStream({ engine }, QUERY, files(list), { vernacular: tamil() });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(chunks.flat()).toHaveLength(1500);
    expect(traces).toHaveLength(0);
    expect(r.value.counts).toEqual({ confirmed: 500, undecided: 0, no: 1000 });
    expect(r.value.hits.every((h) => h.analyses.length === 0 && h.untraced)).toBe(true);
  });

  it("a traced row keeps only the analyses whose morph ids are those of a matched reading", async () => {
    const { engine } = engineWith();
    const deps = { engine };
    const r = await searchWorkspaceStream(deps, QUERY, files(forms(1)), { vernacular: tamil() });
    if (!r.ok) throw new Error("search failed");
    await traceHits(async () => ({ ok: true, value: deps }), r.value.hits);
    // The trace found two readings; only the one PanGloss matched (msa "m") is shown.
    expect(r.value.hits[0]?.analyses.map((a) => a.morphs[0]?.msaId)).toEqual(["m"]);
  });

  it("traceHits traces only the hits it is given, once, and the rows then look as an eager trace made them (#284)", async () => {
    const list = forms(30);
    const { engine, traces } = engineWith((w) => (list.indexOf(w) % 3 === 0 ? "uses" : "no"));
    const deps = { engine };
    const r = await searchWorkspaceStream(deps, QUERY, files(list), { vernacular: tamil() });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const first = r.value.hits.slice(0, 4);
    const done = await traceHits(async () => ({ ok: true, value: deps }), first);
    expect(done).toEqual({ ok: true, value: 4 });
    expect(traces).toHaveLength(4);
    expect(first.every((h) => h.analyses.length === 1 && h.untraced === undefined)).toBe(true);
    expect(r.value.hits.filter(needsTrace)).toHaveLength(6);
    // A second call over the same hits traces nothing.
    await traceHits(async () => ({ ok: true, value: deps }), r.value.hits.slice(0, 4));
    expect(traces).toHaveLength(4);
    await traceHits(async () => ({ ok: true, value: deps }), r.value.hits);
    expect(traces).toHaveLength(10);
    expect(r.value.hits.every((h) => h.analyses.length === 1 && !needsTrace(h))).toBe(true);
  });

  it("traceHits reports progress after each trace, and a cancel part way keeps the traced hits (#322)", async () => {
    const { engine } = engineWith();
    const deps = { engine };
    const r = await searchWorkspaceStream(deps, QUERY, files(forms(10)), { vernacular: tamil() });
    if (!r.ok) throw new Error("search failed");
    const stop = new AbortController();
    const seen: [number, number][] = [];
    const done = await traceHits(
      async () => ({ ok: true, value: deps }),
      r.value.hits,
      stop.signal,
      (n, total) => {
        seen.push([n, total]);
        if (n === 4) stop.abort();
      },
    );
    expect(done.ok).toBe(false);
    expect(seen).toEqual([1, 2, 3, 4].map((n) => [n, 10]));
    expect(r.value.hits.filter((h) => !needsTrace(h))).toHaveLength(4);
  });

  it("control.trace gives a running search's shown hits their morph lines before it ends, and the final outcome keeps them (#322)", async () => {
    const list = forms(40);
    const control: StreamControl = {};
    let asked: string[] = [];
    let tracedBefore = 0;
    let partialsWithLine = 0;
    const { engine, traces } = engineWith(() => "uses", {
      onChunk: (n) => {
        // Ask once, part way through the search, for the first partial's first three confirmed hits.
        if (n !== 3 || asked.length > 0) return;
        asked = latest
          .filter((h) => h.answer === "confirmed" && h.untraced)
          .slice(0, 3)
          .map((h) => h.wordform);
        void control.trace?.(asked.map((wordform) => ({ wordform })));
      },
    });
    let latest: WorkspaceHit[] = [];
    const r = await searchWorkspaceStream({ engine }, QUERY, files(list), {
      vernacular: tamil(),
      batch: 10,
      partialMs: 0,
      control,
      onPartial: (o) => {
        latest = o.hits;
        if (asked.length > 0 && o.hits.some((h) => h.analyses.length > 0)) partialsWithLine++;
        if (asked.length > 0 && tracedBefore === 0) tracedBefore = traces.length;
      },
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(asked).toHaveLength(3);
    // The three were traced while the search ran: a partial shows their lines, and the final hits (the stream's own
    // objects) hold them, with every other confirmed hit still untraced.
    expect(tracedBefore).toBeGreaterThan(0);
    expect(partialsWithLine).toBeGreaterThan(0);
    for (const w of asked) {
      const h = r.value.hits.find((x) => x.wordform === w);
      expect(h?.analyses).toHaveLength(1);
      expect(h?.untraced).toBeUndefined();
    }
    expect(r.value.hits.filter(needsTrace)).toHaveLength(37);
    expect(traces).toHaveLength(3);
  });

  it("at the word limit the search keeps the most frequent words, not the first in file order, and says what it left out (#282)", async () => {
    const list = forms(30);
    const { engine } = engineWith();
    // The last 10 files hold the most tokens; file order alone would keep the first 10.
    const tokens = (i: number) => (i >= 20 ? 5 : 1);
    const run = (extra: Parameters<Parameters<typeof searchMostFrequent>[0]>[0]) =>
      searchWorkspaceStream({ engine }, QUERY, files(list, tokens), {
        vernacular: tamil(),
        limits: { maxWordforms: 10 },
        ...extra,
      });
    const plain = await run({});
    expect(plain.ok && plain.value.hits.map((h) => h.wordform).sort()).toEqual(
      list.slice(0, 10).sort(),
    );
    const r = await searchMostFrequent(run, 10);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.hits.map((h) => h.wordform).sort()).toEqual(list.slice(20).sort());
    expect(r.value.coverage.words).toEqual({ searched: 10, total: 30 });
    // Nothing was cut: one pass, the first outcome.
    const roomy = await searchMostFrequent(
      (extra) =>
        searchWorkspaceStream({ engine }, QUERY, files(list), {
          vernacular: tamil(),
          ...extra,
        }),
      100,
    );
    expect(roomy.ok && roomy.value.hits).toHaveLength(30);
  });

  it("traceHits stops on a cancel and keeps what it traced (#284)", async () => {
    const { engine } = engineWith();
    const deps = { engine };
    const r = await searchWorkspaceStream(deps, QUERY, files(forms(10)), { vernacular: tamil() });
    if (!r.ok) throw new Error("search failed");
    const stop = new AbortController();
    stop.abort();
    const done = await traceHits(
      async () => ({ ok: true, value: deps }),
      r.value.hits,
      stop.signal,
    );
    expect(done.ok).toBe(false);
    expect(r.value.hits.every(needsTrace)).toBe(true);
  });

  it("a partial outcome lists a capped number of hits, with exact counts; the final one lists all (S2)", async () => {
    const { engine } = engineWith();
    const partials: { listed: number; confirmed: number; places: number }[] = [];
    const r = await searchWorkspaceStream({ engine }, QUERY, files(forms(700)), {
      vernacular: tamil(),
      batch: 50,
      partialMs: 0,
      onPartial: (o) =>
        partials.push({
          listed: o.hits.length,
          confirmed: o.counts.confirmed,
          places: Math.max(0, ...o.hits.map((h) => h.occurrences.length)),
        }),
    });
    expect(r.ok && r.value.hits).toHaveLength(700);
    expect(partials.length).toBeGreaterThan(10);
    expect(Math.max(...partials.map((p) => p.listed))).toBe(500);
    expect(Math.max(...partials.map((p) => p.places))).toBeLessThanOrEqual(3);
    // Hits show while searching: some partial already counts confirmed words.
    expect(partials.some((p) => p.confirmed > 0 && p.confirmed < 700)).toBe(true);
  });

  it("a cancel between chunks keeps what was answered, as a stopped search, not a failed one", async () => {
    const ac = new AbortController();
    const { engine } = engineWith(() => "uses", { onChunk: (n) => n === 3 && ac.abort() });
    const r = await searchWorkspaceStream({ engine }, QUERY, files(forms(50)), {
      vernacular: tamil(),
      signal: ac.signal,
      batch: 10,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.coverage.stopped).toEqual({ unreadFiles: true });
    expect(r.value.counts).toEqual({ confirmed: 20, undecided: 0, no: 0 });
    expect(exportSearch(r.value, "tsv").split("\n")[0]).toContain("stopped before");
  });
});

describe("coverage, tokens and per-file counts (#220, #227)", () => {
  it("says how many words and files were searched of how many there were when a limit cut the run", async () => {
    // 30,000 distinct forms, the root's only in the last 5,000: the first 20,000 never reach it.
    const { engine } = engineWith();
    const plain = Array.from(
      { length: 25_000 },
      (_, i) => `அ${"க".repeat(1 + (i % 40))}${"ங".repeat(1 + Math.floor(i / 40))}`,
    );
    const rooty = forms(5_000);
    const all = [...plain, ...rooty];
    // 500 words to a file keeps the file count small.
    const cands: FileCandidate[] = [];
    for (let i = 0; i < all.length; i += 500) {
      const text = all.slice(i, i + 500).join(" ");
      cands.push({ path: `c${i / 500}.txt`, size: text.length, read: () => text });
    }
    const r = await searchWorkspaceStream({ engine }, QUERY, cands, {
      vernacular: tamil(),
      limits: { maxWordforms: 20_000 },
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.coverage.words).toEqual({ searched: 20_000, total: 30_000 });
    expect(r.value.coverage.files).toEqual({ searched: 60, total: 60 });
    expect(r.value.truncated).toBe(10_000);
    expect(r.value.counts.confirmed).toBe(0);
  });

  it("searches every word under the default limits, past the 20,000 the old cap stopped at", async () => {
    const { engine } = engineWith();
    const all = Array.from(
      { length: 25_000 },
      (_, i) => `அ${"க".repeat(1 + (i % 40))}${"ங".repeat(1 + Math.floor(i / 40))}`,
    );
    const cands: FileCandidate[] = [];
    for (let i = 0; i < all.length; i += 500) {
      const text = all.slice(i, i + 500).join(" ");
      cands.push({ path: `c${i / 500}.txt`, size: text.length, read: () => text });
    }
    const r = await searchWorkspaceStream({ engine }, QUERY, cands, {
      vernacular: tamil(),
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.coverage.words).toEqual({ searched: 25_000, total: 25_000 });
    expect(r.value.truncated).toBe(0);
  });

  it("counts files the limits left out in the total", async () => {
    const { engine } = engineWith();
    const r = await searchWorkspaceStream({ engine }, QUERY, files(forms(8)), {
      vernacular: tamil(),
      limits: { maxFiles: 5 },
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.coverage.files).toEqual({ searched: 5, total: 8 });
  });

  it("gives each hit's tokens and tokens per file, and the totals by answer", async () => {
    const { engine } = engineWith();
    const w = forms(1)[0] as string;
    const r = await searchWorkspaceStream(
      { engine },
      QUERY,
      [
        { path: "a.txt", size: 10, read: () => `${w} ${w} ${w}\n` },
        { path: "b.txt", size: 10, read: () => `${w}\n` },
      ],
      { vernacular: tamil() },
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.hits).toMatchObject([
      { wordform: w, occurrenceCount: 4, perFile: { "a.txt": 3, "b.txt": 1 } },
    ]);
    expect(r.value.tokens).toMatchObject({ confirmed: 4, undecided: 0 });
  });
});

describe("exporting a search (#227)", () => {
  it("writes one row per confirmed hit with its token count, the same numbers the results show", async () => {
    const { engine } = engineWith();
    const list = forms(12);
    const r = await searchWorkspaceStream(
      { engine },
      QUERY,
      files(list, (i) => 1 + (i % 4)),
      { vernacular: tamil() },
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const rows = exportSearch(r.value, "tsv")
      .trimEnd()
      .split("\n")
      .slice(2)
      .map((l) => l.split("\t"));
    const confirmed = r.value.hits.filter((h) => h.answer === "confirmed");
    expect(rows.map((x) => [x[0], x[1], Number(x[2])])).toEqual(
      confirmed.map((h) => [h.wordform, "confirmed", h.occurrenceCount]),
    );
    expect(rows.reduce((n, x) => n + Number(x[2]), 0)).toBe(r.value.tokens.confirmed);
    expect(rows.length).toBe(12);
  });
});
