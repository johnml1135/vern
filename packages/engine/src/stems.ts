import { mapClassInfo } from "./class-info.ts";
import { isObj } from "./internal/util.ts";
import { isClassSignature } from "./roots/document.ts";
import type { ClassSignature } from "./roots/types.ts";
import type { ServeResult } from "./serve-client.ts";
import type {
  ClassInfo,
  EngineError,
  Result,
  StemChoice,
  StemParse,
  StemPreview,
  StemsOutcome,
  StemsStatus,
  WordStems,
} from "./types.ts";

// Maps a serve `stems` reply (PanGloss #1122, #1269 in v0.40.0: one choice per stem with its ranked `classes`): proposals answer
// {results:[{word, form, status, choices:[{stem, classes:[class, ...], parse:{morphemes, rootIndex}}], complete, stopReason?}],
// complete, stopReason?}, one result per word in input order; the preview answers one result alone.

const bad = (message: string): { ok: false; error: EngineError } => ({
  ok: false,
  error: { code: "bad_reply", message: `stems: ${message}` },
});

const STATUSES: readonly string[] = ["choices", "none", "accepted", "unavailable"];

function mapParse(raw: unknown): StemParse | undefined {
  if (!isObj(raw) || !Array.isArray(raw.morphemes)) return undefined;
  // An affix may be empty (a null affix, v0.39.32 on tam); the root is not.
  if (raw.morphemes.length === 0 || !raw.morphemes.every((m) => typeof m === "string"))
    return undefined;
  const root = raw.rootIndex;
  if (
    typeof root !== "number" ||
    !Number.isInteger(root) ||
    root < 0 ||
    root >= raw.morphemes.length ||
    raw.morphemes[root] === ""
  )
    return undefined;
  return { morphemes: raw.morphemes as string[], rootIndex: root };
}

const isWireClass = (c: unknown): c is ClassSignature & { properNoun?: boolean } =>
  isClassSignature(c) && /^sig_[0-9a-f]{64}$/.test(c.id);

function mapChoices(raw: unknown[], who: string, classInfo: unknown): Result<StemChoice[]> {
  if (!isObj(classInfo)) return bad("classInfo must be an object");
  const choices: StemChoice[] = [];
  for (const c of raw) {
    const parse = isObj(c) ? mapParse(c.parse) : undefined;
    if (
      !isObj(c) ||
      typeof c.stem !== "string" ||
      c.stem === "" ||
      !Array.isArray(c.classes) ||
      c.classes.length === 0 ||
      !c.classes.every(isWireClass) ||
      !parse
    )
      return bad(`a choice for ${who} lacks a stem, a ranked list of class signatures or a parse`);
    // `properNoun` rides on each wire class (derived by PanGloss from the GOLD ProperNoun POS) but is not part of the
    // signature that is saved, so the ids it flags are lifted onto the choice.
    const classes: ClassSignature[] = [];
    const names: string[] = [];
    const info: Record<string, ClassInfo> = {};
    for (const w of c.classes as (ClassSignature & { properNoun?: boolean })[]) {
      const { properNoun: flag, ...signature } = w;
      if (classes.some((k) => k.id === signature.id))
        return bad(`a choice for ${who} lists class ${signature.id} twice`);
      classes.push(signature);
      const named = mapClassInfo(classInfo[signature.id]);
      if (!named)
        return bad(`a choice for ${who} has no valid classInfo for class ${signature.id}`);
      info[signature.id] = named;
      if (flag === true) names.push(signature.id);
    }
    choices.push({
      stem: c.stem,
      classes,
      info,
      parse,
      ...(names.length > 0 ? { properNoun: names } : {}),
    });
  }
  return { ok: true, value: choices };
}

/** One per-word answer, as a batch result and as the preview both give it. */
function mapWord(raw: unknown, asked: string | undefined, classInfo: unknown): Result<WordStems> {
  const who = JSON.stringify(asked);
  if (
    !isObj(raw) ||
    raw.word !== asked ||
    !Array.isArray(raw.choices) ||
    typeof raw.status !== "string" ||
    !STATUSES.includes(raw.status) ||
    typeof raw.complete !== "boolean"
  )
    return bad(`a result is not the answer for ${who}`);
  const choices = mapChoices(raw.choices, who, classInfo);
  if (!choices.ok) return choices;
  return {
    ok: true,
    value: {
      word: raw.word as string,
      status: raw.status as StemsStatus,
      choices: choices.value,
      complete: raw.complete,
      ...(typeof raw.stopReason === "string" ? { stopReason: raw.stopReason } : {}),
    },
  };
}

/**
 * The outcome of a `stems` reply for `asked` words. The results must be a prefix of the request in order; a
 * complete answer has one per word, and a deadline reports at least the first word (so `results.length` always makes
 * progress). A cancel may report none. A malformed result fails the whole reply (never a half-read answer).
 */
export function mapStems(reply: ServeResult, asked: readonly string[]): Result<StemsOutcome> {
  const { results, complete, stopReason } = reply;
  if (!Array.isArray(results)) return bad("results must be a list");
  if (typeof complete !== "boolean") return bad("complete must be a boolean");
  if (results.length > asked.length) return bad("more results than words asked");
  if (complete && results.length !== asked.length)
    return bad(`a complete answer has ${asked.length} results, got ${results.length}`);
  if (!complete && results.length === 0 && stopReason !== "cancelled")
    return bad(
      "a stopped answer with no result must be a cancel: a deadline reports the first word",
    );
  const out: WordStems[] = [];
  for (const [i, raw] of results.entries()) {
    const w = mapWord(raw, asked[i], reply.classInfo);
    if (!w.ok) return w;
    out.push(w.value);
  }
  // A stop reason PanGloss adds later (v0.39.29 brings `max_choices` per result and `classes_capped`) is kept as the
  // string it is: nothing here switches on it, so an unknown one never fails the reply.
  return {
    ok: true,
    value: { results: out, complete, ...(typeof stopReason === "string" ? { stopReason } : {}) },
  };
}

/**
 * Whether `pangloss --describe` (its JSON) says `stems` takes `words[]`: `interfaces.serveOps.stems.batch` is
 * `"results"` (PanGloss #1122). Anything else, a missing key included, is no.
 */
export function describeHasStemsBatch(describe: unknown): boolean {
  const interfaces = isObj(describe) ? describe.interfaces : undefined;
  const ops = isObj(interfaces) ? interfaces.serveOps : undefined;
  const stems = isObj(ops) ? ops.stems : undefined;
  return isObj(stems) && stems.batch === "results";
}

/**
 * The answer of the "Other..." preview (`stems {word, stem, class}`): the per-word shape alone. One choice is a
 * parse, none is a no; a stopped answer (`complete: false`) is an error, never a "no".
 */
export function mapStemPreview(reply: ServeResult): Result<StemPreview> {
  const word = mapWord(
    reply,
    typeof reply.word === "string" ? reply.word : undefined,
    reply.classInfo,
  );
  if (!word.ok) return word;
  if (!word.value.complete)
    return {
      ok: false,
      error: {
        code: "stopped",
        message: `stems preview stopped (${word.value.stopReason ?? "no reason"})`,
      },
    };
  const [one] = word.value.choices;
  if (one === undefined) return { ok: true, value: { parses: false } };
  return { ok: true, value: { parses: true, parse: one.parse } };
}
