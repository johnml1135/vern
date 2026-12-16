import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { parseTranscript } from "../src/fake-pangloss.ts";
import { fakeSegment } from "../src/fake-segment.ts";
import { FakeEngine, type PanGlossEngine, type SegmentRequest, ServeEngine } from "../src/index.ts";

// Acceptance transcript for the `segment` op (O41): test/fixtures/segment.transcript.jsonl was
// recorded from pangloss v0.39.24 on a copy of an MIT conformance witness (scripts/record-transcript.mjs); the live test replays it
// against the real binary.
const fake = fileURLToPath(new URL("../src/fake-pangloss.ts", import.meta.url));
const transcriptPath = fileURLToPath(
  new URL("./fixtures/segment.transcript.jsonl", import.meta.url),
);
const recorded = parseTranscript(readFileSync(transcriptPath, "utf8")).entries;

const engines: ServeEngine[] = [];
afterEach(() => Promise.all(engines.splice(0).map((e) => e.dispose())));

async function loaded(): Promise<ServeEngine> {
  const e = new ServeEngine({
    command: process.execPath,
    prefixArgs: [fake],
    readyTimeoutMs: 10_000,
    requestTimeoutMs: 5_000,
  });
  engines.push(e);
  expect(await e.loadProject(transcriptPath)).toEqual({ ok: true, value: undefined });
  return e;
}

const asked = (n: number): SegmentRequest => {
  const { op: _op, ...req } = (recorded[n]?.request ?? {}) as Record<string, unknown>;
  return req as unknown as SegmentRequest;
};
const words = (r: Awaited<ReturnType<PanGlossEngine["segment"]>>) => {
  if (!r.ok) throw new Error(r.error.message);
  return (r.value as { words: { start: number; end: number; text: string }[] }).words.map(
    (w) => [w.start, w.end, w.text] as const,
  );
};

describe("segment over the recorded transcript", () => {
  it("answers per character, with the writing system that judged", async () => {
    const e = await loaded();
    expect(await e.segment(asked(0))).toEqual({
      ok: true,
      value: { results: [true, false, true, false, false, true], lang: "en" },
    });
    expect(await e.segment(asked(2))).toEqual({
      ok: true,
      value: { results: [true, true, true, true, false, false], lang: "en" },
    });
  });

  it("keeps an apostrophe inside a word and drops it at an edge; a hyphen ends a word", async () => {
    const e = await loaded();
    expect(words(await e.segment(asked(3)))).toEqual([
      [0, 5, "don't"],
      [6, 10, "well"],
      [11, 16, "known"],
      [17, 18, "é"],
    ]);
    expect(words(await e.segment(asked(4)))).toEqual([
      [1, 4, "tis"],
      [5, 9, "dogs"],
      [11, 12, "a"],
      [14, 15, "b"],
    ]);
  });

  it("counts UTF-16 code units: a surrogate pair is two", async () => {
    const e = await loaded();
    expect(words(await e.segment(asked(5)))).toEqual([
      [0, 4, "x\u{1d49c}y"],
      [5, 6, "z"],
    ]);
  });

  it("joins on a zero-width joiner, segments only inside spans, and returns the writing system", async () => {
    const e = await loaded();
    expect(words(await e.segment(asked(6)))).toEqual([
      [0, 3, "a‍b"],
      [4, 5, "a"],
      [6, 7, "b"],
    ]);
    const spanned = await e.segment(asked(7));
    expect(words(spanned)).toEqual([
      [0, 2, "ab"],
      [6, 8, "ef"],
    ]);
    expect(spanned.ok && (spanned.value as { words: { lang?: string }[] }).words[0]?.lang).toBe(
      "en",
    );
  });

  it("returns raw offsets when given an offsetMap, and no words for blank text", async () => {
    const e = await loaded();
    expect(words(await e.segment(asked(8)))).toEqual([
      [0, 5, "don't"],
      [6, 12, "é"],
    ]);
    expect(words(await e.segment(asked(9)))).toEqual([]);
  });

  it("surfaces an unknown writing system as bad_request", async () => {
    const e = await loaded();
    expect(await e.segment(asked(10))).toMatchObject({
      ok: false,
      error: { code: "bad_request", message: expect.stringContaining("zz") },
    });
  });
});

describe("FakeEngine segment follows the recorded answers it can", () => {
  it("agrees with the binary on characters and words without lang, spans' lang or offsetMap", async () => {
    const f = new FakeEngine({ analyses: {}, known: [] });
    await f.loadProject("p");
    for (const [i, entry] of recorded.entries()) {
      const req = asked(i);
      if (entry.response.type === "error") continue;
      if (req.mode === "words" && req.offsetMap) continue;
      const r = await f.segment(req);
      expect(r.ok, `request ${i}`).toBe(true);
      if (!r.ok) continue;
      const want = entry.response;
      if (req.mode === "words") {
        const got = (r.value as { words: { start: number; end: number; text: string }[] }).words;
        expect(
          got.map((w) => [w.start, w.end, w.text]),
          `request ${i}`,
        ).toEqual(
          (want.words as { start: number; end: number; text: string }[]).map((w) => [
            w.start,
            w.end,
            w.text,
          ]),
        );
      } else {
        expect((r.value as { results: boolean[] }).results, `request ${i}`).toEqual(want.results);
      }
    }
  });
});

describe("fakeSegment joins like PanGloss (the recorded hyphens:join requests)", () => {
  const joins = recorded.filter(
    (e) => (e.request as { hyphens?: string } | undefined)?.hyphens === "join",
  );

  it("has the eight recorded join requests", () => {
    expect(joins).toHaveLength(8);
  });

  it("finds the same words as the binary on each of them", () => {
    for (const e of joins) {
      const { op: _op, ...req } = e.request as Record<string, unknown>;
      const mine = fakeSegment(req as unknown as SegmentRequest);
      const want = (e.response as { words?: { start: number; end: number; text: string }[] }).words;
      expect(want, JSON.stringify(req)).toBeDefined();
      expect(words(mine), JSON.stringify(req)).toEqual(want?.map((w) => [w.start, w.end, w.text]));
    }
  });
});

describe("fakeSegment refuses what the binary refuses", () => {
  it("refuses a lone surrogate, too much text, too many spans and too many chars", () => {
    expect(fakeSegment({ mode: "words", text: "a\ud800b" })).toMatchObject({
      ok: false,
      error: { code: "malformed_json" },
    });
    expect(fakeSegment({ mode: "words", text: "a😀b" }).ok).toBe(true);
    expect(fakeSegment({ mode: "words", text: "a".repeat(1_048_577) })).toMatchObject({
      ok: false,
      error: { code: "bad_request" },
    });
    const spans = Array.from({ length: 65_537 }, () => ({ start: 0, end: 0 }));
    expect(fakeSegment({ mode: "words", text: "a", spans })).toMatchObject({ ok: false });
    expect(fakeSegment({ mode: "joinsWords", chars: Array(4097).fill("a") })).toMatchObject({
      ok: false,
    });
  });
});
