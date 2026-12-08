import type { ServeResult } from "./serve-client.ts";
import type {
  EngineError,
  Result,
  SegmentCharsResult,
  SegmentRequest,
  SegmentWord,
  SegmentWordsResult,
} from "./types.ts";

// Maps a serve `segment` result (serve-protocol.md, "Op `segment`") to the engine's types.

const bad = (message: string): { ok: false; error: EngineError } => ({
  ok: false,
  error: { code: "bad_reply", message: `segment: ${message}` },
});

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function mapWord(w: unknown): SegmentWord | undefined {
  if (!isObj(w) || typeof w.text !== "string") return undefined;
  if (!Number.isInteger(w.start) || !Number.isInteger(w.end)) return undefined;
  return {
    start: w.start as number,
    end: w.end as number,
    ...(typeof w.lang === "string" ? { lang: w.lang } : {}),
    text: w.text,
  };
}

export function mapSegment(
  mode: SegmentRequest["mode"],
  reply: ServeResult,
): Result<SegmentWordsResult | SegmentCharsResult> {
  // A stopped run keeps the words done so far and names why; vern never takes that for the whole answer.
  if (typeof reply.stopReason === "string") {
    return {
      ok: false,
      error: {
        code: reply.stopReason,
        message:
          reply.stopReason === "cancelled"
            ? "segment cancelled"
            : `segment stopped early: ${reply.stopReason}`,
      },
    };
  }
  if (reply.mode !== mode) return bad(`answered mode ${String(reply.mode)}, asked ${mode}`);
  if (mode === "words") {
    if (!Array.isArray(reply.words)) return bad("no words array");
    const words: SegmentWord[] = [];
    for (const raw of reply.words) {
      const w = mapWord(raw);
      if (!w) return bad("a word lacks start, end or text");
      words.push(w);
    }
    return { ok: true, value: { words } };
  }
  const { results } = reply;
  if (!Array.isArray(results) || !results.every((r) => typeof r === "boolean"))
    return bad("no boolean results");
  return {
    ok: true,
    value: { results, ...(typeof reply.lang === "string" ? { lang: reply.lang } : {}) },
  };
}
