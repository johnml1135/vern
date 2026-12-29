import { isObj } from "./internal/util.ts";
import type { ServeResult } from "./serve-client.ts";
import type {
  EngineError,
  QueryMember,
  QueryWordAnswer,
  QueryWordRow,
  ReadingMorph,
  Result,
} from "./types.ts";

// Maps a serve `queryWords` result (serve-protocol.md, "Op `queryWords`") to the engine's types.

/** serve takes 10,000 words a request (`too_many_words` above) and discards a line over 1 MiB. */
export const QUERY_REQUEST_WORDS = 10_000;
export const QUERY_REQUEST_BYTES = 800_000;

const bad = (message: string): { ok: false; error: EngineError } => ({
  ok: false,
  error: { code: "bad_reply", message: `queryWords: ${message}` },
});

/** How many of `words` from `at` one request takes; at least one. */
export function queryRequestEnd(words: readonly string[], at: number): number {
  let end = at;
  let bytes = 0;
  while (end < words.length && end - at < QUERY_REQUEST_WORDS) {
    bytes += Buffer.byteLength(JSON.stringify(words[end])) + 1;
    if (bytes > QUERY_REQUEST_BYTES && end > at) break;
    end++;
  }
  return end;
}

const ANSWERS: readonly QueryWordAnswer[] = ["used", "not-used", "undecided", "ignored"];
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const count = (v: unknown): number => (typeof v === "number" ? v : 0);

function readMorph(m: Record<string, unknown>): ReadingMorph {
  return {
    form: str(m.form),
    msa: str(m.msa),
    ...(typeof m.inflType === "string" ? { inflType: m.inflType } : {}),
    ...(typeof m.suppliedEntry === "string" ? { suppliedEntry: m.suppliedEntry } : {}),
  };
}

/** The morph ids of the readings `matched` names; undefined when a name or a reading is not as the protocol says. */
function matchedReadings(analyses: unknown, matched: unknown): ReadingMorph[][] | undefined {
  if (!Array.isArray(analyses) || !Array.isArray(matched) || matched.length === 0) return undefined;
  const out: ReadingMorph[][] = [];
  for (const at of matched) {
    const a: unknown = typeof at === "number" ? analyses[at] : undefined;
    if (!isObj(a) || !Array.isArray(a.morphs)) return undefined;
    out.push(a.morphs.filter(isObj).map(readMorph));
  }
  return out;
}

export interface QueryWordsReply {
  rows: QueryWordRow[];
  members: QueryMember[];
  stopReason?: string;
}

/** The rows are the settled prefix of `words`; the caller sends the rest again unless it cancelled. */
export function mapQueryWords(
  reply: ServeResult,
  words: readonly string[],
): Result<QueryWordsReply> {
  const status = isObj(reply.queryStatus) ? reply.queryStatus : undefined;
  if (!status || !Array.isArray(status.members)) return bad("no queryStatus");
  if (!Array.isArray(reply.rows) || reply.rows.length > words.length) return bad("no rows array");
  const stopReason = typeof reply.stopReason === "string" ? reply.stopReason : undefined;
  if (reply.rows.length < words.length && stopReason === undefined)
    return bad(`${reply.rows.length} rows for ${words.length} wordforms and no stop reason`);
  const rows: QueryWordRow[] = [];
  for (const [at, raw] of reply.rows.entries()) {
    if (!isObj(raw) || raw.index !== at || raw.wordform !== words[at])
      return bad(`row ${at} is not for the word sent there`);
    const answer = ANSWERS.find((a) => a === raw.answer);
    if (!answer) return bad(`row ${at} has the answer ${JSON.stringify(raw.answer)}`);
    let readings: ReadingMorph[][] | undefined;
    if (answer === "used") {
      readings = matchedReadings(raw.analyses, raw.matched);
      if (!readings) return bad(`row ${at} is used and does not say which readings matched`);
    }
    const form = raw.form === "written" || raw.form === "lowercase" ? raw.form : undefined;
    rows.push({
      wordform: words[at] as string,
      answer,
      ...(typeof raw.reason === "string" ? { reason: raw.reason } : {}),
      ...(form !== undefined ? { form } : {}),
      ...(readings ? { readings } : {}),
    });
  }
  const members = status.members.filter(isObj).map(
    (m): QueryMember => ({
      token: str(m.token),
      kind: str(m.kind),
      status: m.status === "absent" ? "absent" : "followed",
      entries: count(m.entries),
      msas: count(m.msas),
      suppliedEntries: count(m.suppliedEntries),
    }),
  );
  return { ok: true, value: { rows, members, ...(stopReason ? { stopReason } : {}) } };
}
