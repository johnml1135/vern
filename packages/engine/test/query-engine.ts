import type { Analysis, PanGlossEngine, QueryMember, QueryWordRow } from "../src/index.ts";
import { segmenter } from "./segmenter.ts";

export const ROOT = "01a13b0d-e5dc-9486-ae4f-d0b444394d3e";
export const QUERY = {
  version: "motif.query.v2",
  from: "wordforms",
  where: { morph: `entry:${ROOT}` },
} as const;
export const GO = "செல்";

export const member = (token: string, over: Partial<QueryMember> = {}): QueryMember => ({
  token,
  kind: "entry",
  status: "followed",
  entries: 1,
  msas: 1,
  suppliedEntries: 0,
  ...over,
});

export const analysisOfRoot = (word: string, msaId = "m"): Analysis => ({
  id: `a-${word}-${msaId}`,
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
      msaId,
    },
  ],
});

export interface QueryEngineHooks {
  /** How PanGloss answers a word; default: `used` for a word holding the root, else `not-used`. */
  answer?: (word: string) => Partial<QueryWordRow> & Pick<QueryWordRow, "answer">;
  members?: QueryMember[];
  /** Before chunk `call` (1-based) is answered. */
  onChunk?: (call: number) => unknown;
  /** After an abort, how many words of the chunk in flight were already settled. Default: none. */
  settledOnCancel?: number;
}

/** A stand-in for serve's `queryWords` over the tam root: it records each chunk asked for and each trace. */
export function queryEngine(hooks: QueryEngineHooks = {}) {
  const chunks: string[][] = [];
  const traces: string[] = [];
  const answer =
    hooks.answer ??
    ((w: string) => ({ answer: w.includes(GO) ? ("used" as const) : ("not-used" as const) }));
  const queryWords: PanGlossEngine["queryWords"] = async (_query, words, opts) => {
    if (opts?.signal?.aborted)
      return { ok: true, value: { rows: [], members: [], cancelled: true } };
    chunks.push([...words]);
    await hooks.onChunk?.(chunks.length);
    await new Promise((r) => setTimeout(r, 1));
    const cancelled = opts?.signal?.aborted === true;
    const settled = cancelled ? words.slice(0, hooks.settledOnCancel ?? 0) : words;
    return {
      ok: true,
      value: {
        rows: settled.map((wordform): QueryWordRow => {
          const a = answer(wordform);
          return {
            wordform,
            ...(a.answer === "used" ? { readings: [[{ form: "f", msa: "m" }]] } : {}),
            ...a,
          };
        }),
        members: hooks.members ?? [member(`entry:${ROOT}`)],
        cancelled,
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
        analyses: [analysisOfRoot(word), analysisOfRoot(word, "other")],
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
    queryWords,
  };
  return { engine, chunks, traces };
}
