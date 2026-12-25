import { describe, expect, it } from "vitest";
import {
  type Analysis,
  exportSearch,
  type FileCandidate,
  needsTrace,
  type PanGlossEngine,
  type QueryAnswer,
  type StreamControl,
  type StreamProgress,
  searchMostFrequent,
  searchWorkspaceStream,
  traceHits,
  vernacularFilter,
  type WorkspaceHit,
} from "../src/index.ts";
import { segmenter } from "./segmenter.ts";

const ROOT = "01a13b0d-e5dc-9486-ae4f-d0b444394d3e";
const QUERY = { version: "motif.query.v2", from: "wordforms", where: { morph: `entry:${ROOT}` } };
const GO = "செல்";
const lexicon = {
  msasByGloss: () => [],
  stemMsasByCategory: () => [],
  classToken: () => undefined,
  entryOfForm: (f: string) => (f === "f" ? ROOT : undefined),
};
const tamil = () => vernacularFilter(["ta"], () => ({ default: "ta" }));

const usesRoot = (word: string): Analysis => ({
  id: `a-${word}`,
  index: 0,
  surface: word,
  guessed: false,
  morphs: [
    {
      form: GO,
      formWs: "ta",
      headword: GO,
      gloss: "go",
      glossWs: "en",
      kind: "stem",
      guessed: false,
      entryId: ROOT,
      formId: "f",
      msaId: "m",
    },
  ],
});

/**
 * A grammar stand-in: the screen keeps every word holding the root; an untraced parse (`readings`, what settles a
 * survivor) confirms it unless `decide` says otherwise; only a confirmed word is traced (`analyze`, for display).
 * `parses` records the untraced parses in order, `traces` the traced ones.
 */
function engineWith(
  decide: (word: string) => "uses" | "no" | "fail" = () => "uses",
  hooks: { onParse?: (n: number) => unknown } = {},
) {
  const parses: string[] = [];
  const traces: string[] = [];
  const screen: PanGlossEngine["screen"] = async (_o, words) => ({
    ok: true,
    value: {
      rows: words.map((wordform, index) => ({
        index,
        wordform,
        answer: (wordform.includes(GO) ? "maybe" : "no") as QueryAnswer,
      })),
      status: { state: "followed", members: [] },
    },
  });
  const readings: PanGlossEngine["readings"] = async (word) => {
    parses.push(word);
    hooks.onParse?.(parses.length);
    const d = decide(word);
    if (d === "fail") return { ok: false, error: { code: "deadline", message: "slow" } };
    return {
      ok: true,
      value: {
        word,
        status: d === "uses" ? "ok" : "no-parse",
        capped: false,
        unavailable: 0,
        readings: d === "uses" ? [[{ form: "f", msa: "m" }]] : [],
      },
    };
  };
  const analyze: PanGlossEngine["analyze"] = async (word) => {
    traces.push(word);
    return {
      ok: true,
      value: {
        word,
        detail: "full",
        status: "ok",
        analyses: [usesRoot(word)],
        capped: false,
        guessed: false,
        workSteps: 1,
        elapsedMs: 1,
      },
    };
  };
  const engine = {
    get state() {
      return segmenter.state;
    },
    segment: segmenter.segment.bind(segmenter),
    analyze,
    readings,
    screen,
  };
  return { engine, parses, traces };
}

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

describe("confirming every survivor (#221)", () => {
  it("parses all 1500 survivors of a common root, none left as a limit-cut Maybe", async () => {
    const { engine, parses } = engineWith();
    const r = await searchWorkspaceStream({ engine, lexicon }, QUERY, files(forms(1500)), {
      vernacular: tamil(),
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.counts).toMatchObject({ confirmed: 1500, maybe: 0 });
    // Untraced until a row is shown (#284).
    expect(
      r.value.hits.every((h) => h.answer === "confirmed" && h.untraced?.form === h.wordform),
    ).toBe(true);
    expect(parses).toHaveLength(1500);
    expect(r.value.confirm).toEqual({ survivors: 1500, parsed: 1500, stopped: false });
  });

  it("reports progress through the parses and parses the most frequent words first", async () => {
    const { engine, parses } = engineWith();
    const seen: NonNullable<StreamProgress["confirming"]>[] = [];
    const list = forms(40);
    // The last file's word is by far the most frequent.
    const r = await searchWorkspaceStream(
      { engine, lexicon },
      QUERY,
      files(list, (i) => (i === 39 ? 9 : 1)),
      {
        vernacular: tamil(),
        onProgress: (p) => {
          if (p.confirming) seen.push(p.confirming);
        },
      },
    );
    expect(r.ok).toBe(true);
    expect(parses[0]).toBe(list[39]);
    expect(seen.at(0)).toEqual({ done: 0, total: 40 });
    expect(seen.at(-1)).toEqual({ done: 40, total: 40 });
    expect(seen.filter((c) => c.done === 7)).toHaveLength(1);
  });

  it("settles survivors with the untraced parse and traces none of them: a trace waits for a shown row (S1, #284)", async () => {
    const list = forms(30);
    const { engine, parses, traces } = engineWith((w) =>
      list.indexOf(w) % 3 === 0 ? "uses" : "no",
    );
    const r = await searchWorkspaceStream({ engine, lexicon }, QUERY, files(list), {
      vernacular: tamil(),
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(parses).toHaveLength(30);
    expect(traces).toHaveLength(0);
    expect(r.value.counts).toMatchObject({ confirmed: 10, no: 20 });
    expect(r.value.hits.every((h) => h.analyses.length === 0 && h.untraced)).toBe(true);
  });

  it("traceHits traces only the hits it is given, once, and the rows then look as an eager trace made them (#284)", async () => {
    const list = forms(30);
    const { engine, traces } = engineWith((w) => (list.indexOf(w) % 3 === 0 ? "uses" : "no"));
    const deps = { engine, lexicon };
    const r = await searchWorkspaceStream(deps, QUERY, files(list), { vernacular: tamil() });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const first = r.value.hits.slice(0, 4);
    const done = await traceHits(async () => ({ ok: true, value: deps }), QUERY, first);
    expect(done).toEqual({ ok: true, value: 4 });
    expect(traces).toHaveLength(4);
    expect(first.every((h) => h.analyses.length === 1 && h.untraced === undefined)).toBe(true);
    expect(r.value.hits.filter(needsTrace)).toHaveLength(6);
    // A second call over the same hits traces nothing.
    await traceHits(async () => ({ ok: true, value: deps }), QUERY, r.value.hits.slice(0, 4));
    expect(traces).toHaveLength(4);
    await traceHits(async () => ({ ok: true, value: deps }), QUERY, r.value.hits);
    expect(traces).toHaveLength(10);
    expect(r.value.hits.every((h) => h.analyses.length === 1 && !needsTrace(h))).toBe(true);
  });

  it("traceHits reports progress after each trace, and a cancel part way keeps the traced hits (#322)", async () => {
    const { engine } = engineWith();
    const deps = { engine, lexicon };
    const r = await searchWorkspaceStream(deps, QUERY, files(forms(10)), { vernacular: tamil() });
    if (!r.ok) throw new Error("search failed");
    const stop = new AbortController();
    const seen: [number, number][] = [];
    const done = await traceHits(
      async () => ({ ok: true, value: deps }),
      QUERY,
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
      onParse: (n) => {
        // Ask once, part way through the parsing, for the first partial's first three confirmed hits.
        if (n !== 15 || asked.length > 0) return;
        asked = latest
          .filter((h) => h.answer === "confirmed" && h.untraced)
          .slice(0, 3)
          .map((h) => h.wordform);
        void control.trace?.(asked.map((wordform) => ({ wordform })));
      },
    });
    let latest: WorkspaceHit[] = [];
    const r = await searchWorkspaceStream({ engine, lexicon }, QUERY, files(list), {
      vernacular: tamil(),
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
      searchWorkspaceStream({ engine, lexicon }, QUERY, files(list, tokens), {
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
        searchWorkspaceStream({ engine, lexicon }, QUERY, files(list), {
          vernacular: tamil(),
          ...extra,
        }),
      100,
    );
    expect(roomy.ok && roomy.value.hits).toHaveLength(30);
  });

  it("traceHits stops on a cancel and keeps what it traced (#284)", async () => {
    const { engine } = engineWith();
    const deps = { engine, lexicon };
    const r = await searchWorkspaceStream(deps, QUERY, files(forms(10)), { vernacular: tamil() });
    if (!r.ok) throw new Error("search failed");
    const stop = new AbortController();
    stop.abort();
    const done = await traceHits(
      async () => ({ ok: true, value: deps }),
      QUERY,
      r.value.hits,
      stop.signal,
    );
    expect(done.ok).toBe(false);
    expect(r.value.hits.every(needsTrace)).toBe(true);
  });

  it("a partial outcome lists a capped number of hits, with exact counts; the final one lists all (S2)", async () => {
    const { engine } = engineWith();
    const partials: { listed: number; confirmed: number; places: number }[] = [];
    const r = await searchWorkspaceStream({ engine, lexicon }, QUERY, files(forms(700)), {
      vernacular: tamil(),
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
    // Hits show while parsing: some partial already counts confirmed words.
    expect(partials.some((p) => p.confirmed > 0 && p.confirmed < 700)).toBe(true);
  });

  it("a cancel while parsing keeps what was parsed and marks the rest as stopped, not as a failed search", async () => {
    const ac = new AbortController();
    const { engine } = engineWith(() => "uses", { onParse: (n) => n === 10 && ac.abort() });
    const r = await searchWorkspaceStream({ engine, lexicon }, QUERY, files(forms(50)), {
      vernacular: tamil(),
      signal: ac.signal,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.confirm.stopped).toBe(true);
    expect(r.value.counts.confirmed).toBeGreaterThanOrEqual(9);
    expect(r.value.counts.confirmed).toBeLessThan(50);
    const unparsed = r.value.hits.filter((h) => h.answer !== "confirmed");
    expect(unparsed.length).toBe(50 - r.value.counts.confirmed);
    expect(unparsed.every((h) => h.answer === "maybe" && h.reason === "confirm.stopped")).toBe(
      true,
    );
  });

  it("a cancel before the parses is still a cancelled search", async () => {
    const ac = new AbortController();
    ac.abort();
    const { engine } = engineWith();
    const r = await searchWorkspaceStream({ engine, lexicon }, QUERY, files(forms(5)), {
      vernacular: tamil(),
      signal: ac.signal,
    });
    expect(r).toMatchObject({ ok: false, error: { code: "cancelled" } });
  });

  it("a parse that finds no use turns the word into No; a parse that fails keeps it Maybe with the reason", async () => {
    const list = forms(6);
    const { engine } = engineWith((w) => (w === list[0] ? "no" : w === list[1] ? "fail" : "uses"));
    const r = await searchWorkspaceStream({ engine, lexicon }, QUERY, files(list), {
      vernacular: tamil(),
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.counts).toMatchObject({ confirmed: 4, maybe: 1, no: 1 });
    expect(r.value.hits.find((h) => h.wordform === list[0])).toBeUndefined();
    expect(r.value.hits.find((h) => h.wordform === list[1])).toMatchObject({
      answer: "maybe",
      reason: "confirm.deadline",
    });
  });

  it("uses parse casePolicy written-then-lower in a single call and marks lowercase hits (#524)", async () => {
    const { engine } = engineWith();
    const policies: (string | undefined)[] = [];
    const parses: string[] = [];
    const readings: PanGlossEngine["readings"] = async (word, opts) => {
      parses.push(word);
      policies.push(opts?.casePolicy);
      return {
        ok: true,
        value: {
          word,
          status: "ok",
          capped: false,
          unavailable: 0,
          form: "lowercase",
          readings: [[{ form: "f", msa: "m" }]],
        },
      };
    };
    const latin = vernacularFilter(["en"], () => ({ default: "en" }));
    const screenAll: PanGlossEngine["screen"] = async (_o, words) => ({
      ok: true,
      value: {
        rows: words.map((wordform, index) => ({
          index,
          wordform,
          answer: "maybe" as const,
          form: "lowercase" as const,
        })),
        status: { state: "followed", members: [] },
      },
    });
    const r = await searchWorkspaceStream(
      { engine: { ...engine, screen: screenAll, readings }, lexicon },
      QUERY,
      [{ path: "a.txt", size: 5, read: () => "Selu\n" }],
      { vernacular: latin },
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(parses).toEqual(["Selu"]);
    expect(policies).toEqual(["written-then-lower"]);
    expect(r.value.hits).toMatchObject([
      { wordform: "Selu", answer: "confirmed", via: "lowercase" },
    ]);
  });

  it("a caller that must stay short can still cap the parses; the rest say so", async () => {
    const { engine, parses } = engineWith();
    const r = await searchWorkspaceStream({ engine, lexicon }, QUERY, files(forms(30)), {
      vernacular: tamil(),
      limits: { maxConfirm: 10 },
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(parses).toHaveLength(10);
    expect(r.value.counts).toMatchObject({ confirmed: 10, maybe: 20 });
    expect(r.value.hits.filter((h) => h.reason === "confirm.limit")).toHaveLength(20);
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
    const r = await searchWorkspaceStream({ engine, lexicon }, QUERY, cands, {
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
    const r = await searchWorkspaceStream({ engine, lexicon }, QUERY, cands, {
      vernacular: tamil(),
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.coverage.words).toEqual({ searched: 25_000, total: 25_000 });
    expect(r.value.truncated).toBe(0);
  });

  it("counts files the limits left out in the total", async () => {
    const { engine } = engineWith();
    const r = await searchWorkspaceStream({ engine, lexicon }, QUERY, files(forms(8)), {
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
      { engine, lexicon },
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
    expect(r.value.tokens).toMatchObject({ confirmed: 4, maybe: 0 });
  });
});

describe("exporting a search (#227)", () => {
  it("writes one row per confirmed hit with its token count, the same numbers the results show", async () => {
    const { engine } = engineWith();
    const list = forms(12);
    const r = await searchWorkspaceStream(
      { engine, lexicon },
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
