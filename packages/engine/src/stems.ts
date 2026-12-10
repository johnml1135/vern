import { isObj } from "./internal/util.ts";
import { isClassSignature } from "./roots/document.ts";
import type { ClassSignature } from "./roots/types.ts";
import type { ServeResult } from "./serve-client.ts";
import type {
  EngineError,
  Result,
  StemChoice,
  StemParse,
  StemPreview,
  StemsOutcome,
  WordStems,
} from "./types.ts";

// Maps the answer shapes of PanGloss `stems` (#1090, v0.39.26): per word
//   {word, form, status: "choices"|"none"|"unavailable", choices: [{stem, class, parse: {morphemes, rootIndex}}],
//    complete, stopReason?}
// `unavailable` is a grammar with a lexicon but no pattern to guess from; `none` is a word nothing explains.

const bad = (message: string): { ok: false; error: EngineError } => ({
  ok: false,
  error: { code: "bad_reply", message: `stems: ${message}` },
});

function mapParse(raw: unknown): StemParse | undefined {
  if (!isObj(raw) || !Array.isArray(raw.morphemes)) return undefined;
  if (!raw.morphemes.every((m) => typeof m === "string")) return undefined;
  const morphemes = raw.morphemes as string[];
  const i = raw.rootIndex;
  if (typeof i !== "number" || !Number.isInteger(i) || i < 0 || i >= morphemes.length)
    return undefined;
  return { morphemes, rootIndex: i };
}

function mapChoice(c: unknown, word: string): Result<StemChoice> {
  const parse = isObj(c) ? mapParse(c.parse) : undefined;
  if (
    !isObj(c) ||
    typeof c.stem !== "string" ||
    c.stem === "" ||
    !isClassSignature(c.class) ||
    !/^sig_[0-9a-f]{64}$/.test(c.class.id) ||
    !parse
  )
    return bad(
      `a choice for ${JSON.stringify(word)} lacks a stem, a class signature or a {morphemes, rootIndex} parse`,
    );
  // `properNoun` rides on the wire class (derived by PanGloss from the GOLD ProperNoun POS) but is not part of the
  // signature that is saved, so it is lifted onto the choice.
  const { properNoun: flag, ...signature } = c.class as ClassSignature & { properNoun?: boolean };
  return {
    ok: true,
    value: {
      stem: c.stem,
      class: signature,
      parse,
      ...(flag === true ? { properNoun: true as const } : {}),
    },
  };
}

/**
 * The outcome of a batch `stems` reply for `asked` words (PanGloss #1084, not shipped in v0.39.26: the per-word
 * shape below is #1090's, `{word, status, choices}`, and is re-checked against the real batch op). The results must
 * be a prefix of the request in order; a complete answer has one per word. A malformed choice fails the whole reply.
 */
export function mapStems(reply: ServeResult, asked: readonly string[]): Result<StemsOutcome> {
  const { results, complete, stopReason } = reply;
  if (!Array.isArray(results)) return bad("results must be a list");
  if (typeof complete !== "boolean") return bad("complete must be a boolean");
  if (results.length > asked.length) return bad("more results than words asked");
  if (complete && results.length !== asked.length)
    return bad(`a complete answer has ${asked.length} results, got ${results.length}`);
  const out: WordStems[] = [];
  for (const [i, raw] of results.entries()) {
    if (!isObj(raw) || raw.word !== asked[i])
      return bad(`result ${i} is not the answer for ${JSON.stringify(asked[i])}`);
    // `none`, `accepted` and `unavailable` carry no choices.
    const list = raw.status === "choices" ? raw.choices : [];
    if (!Array.isArray(list) || (raw.status !== "choices" && !STATUSES.has(String(raw.status))))
      return bad(`result ${i} has status ${JSON.stringify(raw.status)}`);
    const choices: StemChoice[] = [];
    for (const c of list) {
      const m = mapChoice(c, asked[i] as string);
      if (!m.ok) return m;
      choices.push(m.value);
    }
    out.push({ word: asked[i] as string, choices });
  }
  return {
    ok: true,
    value: {
      results: out,
      complete,
      ...(typeof stopReason === "string" ? { stopReason } : {}),
    },
  };
}

const STATUSES = new Set(["none", "accepted", "unavailable"]);

/** The answer of a preview request (`stems {word, stem, class}`): `choices` holds the one stem when the word parses. A stopped answer is an error, never a "no". */
export function mapStemPreview(reply: ServeResult): Result<StemPreview> {
  if (reply.complete === false)
    return {
      ok: false,
      error: {
        code: "stopped",
        message: `stems preview stopped (${typeof reply.stopReason === "string" ? reply.stopReason : "no reason"})`,
      },
    };
  if (typeof reply.word !== "string") return bad("the reply names no word");
  if (reply.status === "none" || reply.status === "unavailable" || reply.status === "accepted")
    return { ok: true, value: { parses: false } };
  if (reply.status !== "choices" || !Array.isArray(reply.choices) || reply.choices.length === 0)
    return bad(`status ${JSON.stringify(reply.status)} has no choice`);
  const parse = isObj(reply.choices[0]) ? mapParse(reply.choices[0].parse) : undefined;
  if (!parse) return bad("the choice has no {morphemes, rootIndex} parse");
  return { ok: true, value: { parses: true, parse } };
}
