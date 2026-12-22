import { describe, expect, it } from "vitest";
import {
  type FileCandidate,
  type PanGlossEngine,
  type QueryAnswer,
  searchWorkspaceStream,
  searchWorkspaceStreamRouted,
  vernacularFilter,
} from "../src/index.ts";
import { segmenter } from "./segmenter.ts";

const ROOT = "01a13b0d-e5dc-9486-ae4f-d0b444394d3e";
const QUERY = { version: "motif.query.v2", from: "wordforms", where: { morph: `entry:${ROOT}` } };
const GO = "செல்";
const lexicon = {
  msasByGloss: () => [],
  stemMsasByCategory: () => [],
  classToken: () => undefined,
  entryOfForm: () => undefined,
};

/** A screen that keeps every word holding the root, and records each request: a stand-in for the tam grammar. */
function fakeEngine(hooks: { onScreen?: (call: number) => void } = {}) {
  const requests: string[][] = [];
  const track = { inFlight: 0, startedAfterAbort: 0 };
  const cancelledError = { ok: false as const, error: { code: "cancelled", message: "cancelled" } };
  const screen: PanGlossEngine["screen"] = async (_objects, words, opts) => {
    // Like the serve client: a request that starts after an abort is refused, one in flight ends cancelled.
    if (opts?.signal?.aborted) {
      track.startedAfterAbort++;
      return cancelledError;
    }
    track.inFlight++;
    try {
      requests.push([...words]);
      hooks.onScreen?.(requests.length);
      await new Promise((r) => setTimeout(r, 1));
      if (opts?.signal?.aborted) return cancelledError;
      return {
        ok: true,
        value: {
          rows: words.map((wordform, index) => ({
            index,
            wordform,
            answer: (wordform.includes(GO) ? "maybe" : "no") as QueryAnswer,
          })),
          status: { state: "followed", members: [] },
        },
      };
    } finally {
      track.inFlight--;
    }
  };
  const engine = {
    get state() {
      return segmenter.state;
    },
    segment: segmenter.segment.bind(segmenter),
    analyze: async () => ({ ok: false as const, error: { code: "unavailable", message: "stub" } }),
    readings: async () => ({ ok: false as const, error: { code: "unavailable", message: "stub" } }),
    screen,
  };
  return { engine, requests, track };
}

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
  it("finds a root's forms in Tamil files that follow thousands of English and code files, and says what the prescreen dropped", async () => {
    // 1600 noise files x 20 distinct words is 32000 distinct Latin words: more than the old 20000 cap.
    const { engine, requests } = fakeEngine();
    const c = corpus({ noise: 1600, tamil: 120 });
    const t0 = Date.now();
    const base = process.memoryUsage().heapUsed;
    let peak = 0;
    const r = await searchWorkspaceStream({ engine, lexicon }, QUERY, c.candidates, {
      vernacular: tamilVern(),
      onProgress: () => {
        peak = Math.max(peak, process.memoryUsage().heapUsed - base);
      },
    });
    const ms = Date.now() - t0;
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const forms = r.value.hits.map((h) => h.wordform);
    expect(forms.length).toBeGreaterThan(30);
    expect(forms.every((w) => w.includes(GO))).toBe(true);
    expect(r.value.counts.maybe).toBe(forms.length);
    // Only Tamil words were screened; the English, code and number tokens used no budget.
    expect(requests.flat().every((w) => /\p{Script=Tamil}/u.test(w))).toBe(true);
    expect(r.value.wordforms).toBe(requests.flat().length);
    expect(r.value.truncated).toBe(0);
    expect(r.value.prescreened).toBeGreaterThan(32_000);
    expect(r.value.files).toBe(1720);
    // Memory follows the vocabulary, not the 1720 files: a generous bound (measured about 16 MB).
    expect(peak).toBeLessThan(150_000_000);
    console.log(
      `large corpus: ${c.read()} files, ${(c.bytes() / 1e6).toFixed(1)} MB read, ${ms} ms, heap growth peak ${(peak / 1e6).toFixed(0)} MB, prescreen dropped ${r.value.prescreened} tokens, screened ${r.value.wordforms} distinct words in ${requests.length} requests`,
    );
  });

  it("reads one file at a time and screens while it reads: no whole-corpus array", async () => {
    const { engine, requests } = fakeEngine();
    const log: string[] = [];
    const c = corpus({ noise: 0, tamil: 300, log });
    let live = 0;
    let maxLive = 0;
    const r = await searchWorkspaceStream({ engine, lexicon }, QUERY, c.candidates, {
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
        log.push(`screens ${requests.length}`);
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
    // Batches went out long before the last file was read.
    const firstScreen = log.findIndex((l) => l === "screens 1");
    expect(firstScreen).toBeGreaterThan(0);
    expect(firstScreen).toBeLessThan(log.length / 2);
    expect(maxLive).toBe(1);
  });

  it("stops reading when cancelled", async () => {
    const { engine } = fakeEngine();
    const c = corpus({ noise: 0, tamil: 500 });
    const ac = new AbortController();
    const r = await searchWorkspaceStream({ engine, lexicon }, QUERY, c.candidates, {
      vernacular: tamilVern(),
      signal: ac.signal,
      onProgress: (p) => {
        if (p.files === 10) ac.abort();
      },
    });
    expect(r).toMatchObject({ ok: false, error: { code: "cancelled" } });
    expect(c.read()).toBeLessThanOrEqual(11);
  });

  it("cancelled during a screen batch: no further batch starts and none is left in flight", async () => {
    const ac = new AbortController();
    const { engine, requests, track } = fakeEngine({
      // The abort lands while the second batch is being screened.
      onScreen: (call) => {
        if (call === 2) ac.abort();
      },
    });
    const c = corpus({ noise: 0, tamil: 400 });
    const r = await searchWorkspaceStream({ engine, lexicon }, QUERY, c.candidates, {
      vernacular: tamilVern(),
      signal: ac.signal,
      batch: 20,
    });
    expect(r).toMatchObject({ ok: false, error: { code: "cancelled" } });
    expect(requests).toHaveLength(2);
    expect(track.startedAfterAbort).toBe(0);
    expect(track.inFlight).toBe(0);
    expect(c.read()).toBeLessThan(400);
  });

  it("reports what the limits left out, with the limits in force", async () => {
    const { engine } = fakeEngine();
    const big = { path: "big.txt", size: 5000, read: () => `${GO} `.repeat(10) };
    const mk = (i: number): FileCandidate => ({
      path: `t${i}.txt`,
      size: 20,
      read: () => `${GO}${"அ".repeat(i + 1)}`,
    });
    const r = await searchWorkspaceStream(
      { engine, lexicon },
      QUERY,
      [mk(0), big, mk(1), mk(2), mk(3), mk(4)],
      {
        vernacular: tamilVern(),
        limits: { maxFiles: 3, maxFileBytes: 1000, maxWordforms: 2, maxConfirm: 0 },
      },
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.omitted).toEqual({ files: 2, oversize: 1, overTotal: 0 });
    expect(r.value.wordforms).toBe(2);
    expect(r.value.truncated).toBe(1);
    expect(r.value.limits).toMatchObject({ maxFiles: 3, maxWordforms: 2, maxConfirm: 0 });
    // maxConfirm 0: every survivor keeps the screen's answer, marked as not parsed.
    expect(r.value.hits.every((h) => h.reason === "confirm.limit")).toBe(true);
  });

  it("keeps the places of a word that recurs across files, capped per word", async () => {
    const { engine } = fakeEngine();
    const files: FileCandidate[] = Array.from({ length: 150 }, (_, i) => ({
      path: `f${i}.txt`,
      size: 10,
      read: () => `${GO}\n`,
    }));
    const r = await searchWorkspaceStream({ engine, lexicon }, QUERY, files, {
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

describe("searchWorkspaceStream with Added stems (#592)", () => {
  const run = async (addedStems: number | undefined) => {
    const { engine } = fakeEngine();
    const c = corpus({ noise: 0, tamil: 1 });
    const r = await searchWorkspaceStream(
      { engine, lexicon, ...(addedStems === undefined ? {} : { addedStems }) },
      QUERY,
      c.candidates,
      { vernacular: tamilVern() },
    );
    if (!r.ok) throw new Error(r.error.message);
    return r.value;
  };

  it("marks the outcome when the searched project has Added stems, and not otherwise", async () => {
    expect((await run(2)).addedStems).toBe(true);
    expect("addedStems" in (await run(0))).toBe(false);
    expect("addedStems" in (await run(undefined))).toBe(false);
  });

  it("marks a routed search when any of its projects has them", async () => {
    const { engine } = fakeEngine();
    const c = corpus({ noise: 0, tamil: 2 });
    const r = await searchWorkspaceStreamRouted(
      {
        catalog: [
          { project: "plain", vernacular: ["en"] },
          { project: "stems", vernacular: ["ta"] },
        ],
        sources: (file) => ({ default: /[\u0B80-\u0BFF]/.test(file.text) ? "ta" : "en" }),
        depsFor: async (p) => ({
          ok: true,
          value: { engine, lexicon, addedStems: p === "stems" ? 1 : 0 },
        }),
      },
      QUERY,
      c.candidates,
    );
    expect(r.ok && r.value.addedStems).toBe(true);
  });
});
