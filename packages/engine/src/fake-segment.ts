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
// With `hyphens: "join"` one hyphen (U+002D, U+2010, U+2011) between word-forming characters joins as well.
const WORD_JOIN =
  /[\p{L}\p{M}\p{N}]+(?:(?:['’]|\u200d|\u200c|[-\u2010\u2011])[\p{L}\p{M}\p{N}]+)*/gu;

// The refusals of serve-protocol.md ("Refusals, not truncation", "Lone surrogates") that are cheap to mirror.
const MAX_CHARS = 4096;
const MAX_TEXT_BYTES = 1_048_576;
const MAX_SPANS = 65_536;
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
const refuse = (code: string, message: string): Result<never> => ({
  ok: false,
  error: { code, message },
});

export function fakeSegment(req: SegmentRequest): Result<SegmentCharsResult | SegmentWordsResult> {
  const sent = req.mode === "words" ? req.text : req.chars.join("");
  // A lone surrogate is not valid JSON text for the real server: the whole line is refused.
  if (LONE_SURROGATE.test(sent)) return refuse("malformed_json", "lone surrogate in the request");
  if (req.mode !== "words" && req.chars.length > MAX_CHARS)
    return refuse(
      "bad_request",
      `"chars" has ${req.chars.length} entries; the most is ${MAX_CHARS}`,
    );
  if (req.mode === "words") {
    const bytes = Buffer.byteLength(req.text);
    if (bytes > MAX_TEXT_BYTES)
      return refuse("bad_request", `"text" is ${bytes} bytes; the most is ${MAX_TEXT_BYTES}`);
    if ((req.spans?.length ?? 0) > MAX_SPANS)
      return refuse("bad_request", `"spans" has more than ${MAX_SPANS} entries`);
  }
  if (req.mode !== "words") {
    const test = req.mode === "isWordForming" ? isWordForming : (c: string) => JOINERS.has(c);
    return { ok: true, value: { results: req.chars.map(test) } };
  }
  if (req.offsetMap) {
    return { ok: false, error: { code: "not_implemented", message: "the fake has no offsetMap" } };
  }
  const words: SegmentWord[] = [];
  for (const { start, end } of req.spans ?? [{ start: 0, end: req.text.length }]) {
    for (const m of req.text
      .slice(start, end)
      .matchAll(req.hyphens === "join" ? WORD_JOIN : WORD)) {
      words.push({ start: start + m.index, end: start + m.index + m[0].length, text: m[0] });
    }
  }
  return { ok: true, value: { words } };
}
