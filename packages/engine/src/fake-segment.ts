import type {
  Result,
  SegmentCharsResult,
  SegmentRequest,
  SegmentWord,
  SegmentWordsResult,
} from "./types.ts";

// PanGloss's `segment` op by its documented rules (serve-protocol.md, "Op segment"), for the fakes:
// the Unicode set alone, with no writing-system profile, no `lang` in the answer and no `offsetMap`.
// The recorded answers of the real binary are in test/fixtures/segment.transcript.jsonl, and a test
// holds this function to them.

/** Joiners stay in a word only directly between two word-forming characters. */
const JOINERS = new Set(["'", "’", "‍", "‌"]);
const isWordForming = (c: string): boolean => /^[\p{L}\p{M}\p{N}]$/u.test(c) && c !== "​";
const WORD = /[\p{L}\p{M}\p{N}]+(?:(?:['’]|‍|‌)[\p{L}\p{M}\p{N}]+)*/gu;

export function fakeSegment(req: SegmentRequest): Result<SegmentCharsResult | SegmentWordsResult> {
  if (req.mode !== "words") {
    const test = req.mode === "isWordForming" ? isWordForming : (c: string) => JOINERS.has(c);
    return { ok: true, value: { results: req.chars.map(test) } };
  }
  if (req.offsetMap) {
    return { ok: false, error: { code: "not_implemented", message: "the fake has no offsetMap" } };
  }
  const words: SegmentWord[] = [];
  for (const { start, end } of req.spans ?? [{ start: 0, end: req.text.length }]) {
    for (const m of req.text.slice(start, end).matchAll(WORD)) {
      words.push({ start: start + m.index, end: start + m.index + m[0].length, text: m[0] });
    }
  }
  return { ok: true, value: { words } };
}
