import { mapClassInfo } from "./class-info.ts";
import { isObj } from "./internal/util.ts";
import { isClassSignature } from "./roots/document.ts";
import type { ClassSignature } from "./roots/types.ts";
import type { ServeResult } from "./serve-client.ts";
import type {
  ClassInfo,
  EngineError,
  MorphemeDisplayInfo,
  Result,
  StemCandidate,
  StemCandidateWord,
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

function setOwnEntry<T>(target: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  });
}

/**
 * Display metadata for a non-root morpheme as PanGloss v0.45.0 sends it (#1432): `{form, gloss?, kind?}`.
 * `form` must be a non-empty string; `gloss` and `kind` are optional strings (`null`/absent ignored).
 */
export function mapMorphemeInfo(raw: unknown): MorphemeDisplayInfo | undefined {
  if (!isObj(raw) || typeof raw.form !== "string" || raw.form === "") return undefined;
  if (raw.gloss !== undefined && raw.gloss !== null && typeof raw.gloss !== "string")
    return undefined;
  if (raw.kind !== undefined && raw.kind !== null && typeof raw.kind !== "string") return undefined;
  return {
    form: raw.form,
    ...(typeof raw.gloss === "string" ? { gloss: raw.gloss } : {}),
    ...(typeof raw.kind === "string" ? { kind: raw.kind } : {}),
  };
}

function parseMorphemeInfoMap(
  raw: unknown,
): Result<Readonly<Record<string, MorphemeDisplayInfo>> | undefined> {
  if (raw === undefined) return { ok: true, value: undefined };
  if (!isObj(raw)) return bad("morphemeInfo must be an object");
  const out: Record<string, MorphemeDisplayInfo> = {};
  for (const [key, val] of Object.entries(raw)) {
    const mapped = mapMorphemeInfo(val);
    if (!mapped) return bad(`morphemeInfo has no valid entry for morpheme ${JSON.stringify(key)}`);
    setOwnEntry(out, key, mapped);
  }
  return { ok: true, value: out };
}

/** Display form for a non-root morpheme key using `morphemeInfo`, falling back to the raw key when absent. */
export function displayMorpheme(
  key: string,
  morphemeInfo?: Readonly<Record<string, MorphemeDisplayInfo>>,
): string {
  return morphemeInfo !== undefined && Object.hasOwn(morphemeInfo, key)
    ? (morphemeInfo[key] as MorphemeDisplayInfo).form
    : key;
}

/**
 * A `StemParse` formatted as display forms, joining with `+` unless an adjacent form already carries `-`,
 * leaving the stem at `rootIndex` untouched.
 */
export function formatStemParse(
  parse: StemParse,
  morphemeInfo?: Readonly<Record<string, MorphemeDisplayInfo>>,
): string {
  const forms = parse.morphemes.map((m, i) =>
    i === parse.rootIndex ? m : displayMorpheme(m, morphemeInfo),
  );
  let out = "";
  for (const [i, cur] of forms.entries()) {
    if (i > 0) {
      const prev = forms[i - 1] as string;
      out += prev.endsWith("-") || cur.startsWith("-") ? "" : "+";
    }
    out += cur;
  }
  return out;
}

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

function mapWireClasses(
  rawClasses: unknown[],
  who: string,
  classInfo: unknown,
): Result<{ classes: ClassSignature[]; info: Record<string, ClassInfo>; properNoun: string[] }> {
  if (!isObj(classInfo)) return bad("classInfo must be an object");
  if (rawClasses.length === 0 || !rawClasses.every(isWireClass))
    return bad(`a choice for ${who} lacks a ranked list of class signatures`);
  // `properNoun` rides on each wire class (derived by PanGloss from the GOLD ProperNoun POS) but is not part of the
  // signature that is saved, so the ids it flags are lifted onto the choice.
  const classes: ClassSignature[] = [];
  const properNoun: string[] = [];
  const info: Record<string, ClassInfo> = {};
  for (const w of rawClasses as (ClassSignature & { properNoun?: boolean })[]) {
    const { properNoun: flag, ...signature } = w;
    if (classes.some((k) => k.id === signature.id))
      return bad(`a choice for ${who} lists class ${signature.id} twice`);
    classes.push(signature);
    const named = mapClassInfo(classInfo[signature.id]);
    if (!named) return bad(`a choice for ${who} has no valid classInfo for class ${signature.id}`);
    info[signature.id] = named;
    if (flag === true) properNoun.push(signature.id);
  }
  return { ok: true, value: { classes, info, properNoun } };
}

function mapChoices(
  raw: unknown[],
  who: string,
  classInfo: unknown,
  morphemeInfo: Readonly<Record<string, MorphemeDisplayInfo>> | undefined,
): Result<StemChoice[]> {
  if (!isObj(classInfo)) return bad("classInfo must be an object");
  const choices: StemChoice[] = [];
  for (const c of raw) {
    const parse = isObj(c) ? mapParse(c.parse) : undefined;
    if (
      !isObj(c) ||
      typeof c.stem !== "string" ||
      c.stem === "" ||
      !Array.isArray(c.classes) ||
      !parse
    )
      return bad(`a choice for ${who} lacks a stem, a ranked list of class signatures or a parse`);
    const mappedClasses = mapWireClasses(c.classes, who, classInfo);
    if (!mappedClasses.ok) return mappedClasses;
    let choiceMorphemes: Record<string, MorphemeDisplayInfo> | undefined;
    if (morphemeInfo !== undefined) {
      choiceMorphemes = {};
      for (const [i, key] of parse.morphemes.entries()) {
        if (i === parse.rootIndex) continue;
        if (!Object.hasOwn(morphemeInfo, key))
          return bad(`a choice for ${who} has no morphemeInfo for morpheme ${JSON.stringify(key)}`);
        setOwnEntry(choiceMorphemes, key, morphemeInfo[key] as MorphemeDisplayInfo);
      }
    }
    choices.push({
      stem: c.stem,
      classes: mappedClasses.value.classes,
      info: mappedClasses.value.info,
      parse,
      ...(mappedClasses.value.properNoun.length > 0
        ? { properNoun: mappedClasses.value.properNoun }
        : {}),
      ...(choiceMorphemes !== undefined ? { morphemeInfo: choiceMorphemes } : {}),
    });
  }
  return { ok: true, value: choices };
}

function mapCandidates(raw: unknown, classInfo: unknown): Result<StemCandidate[] | undefined> {
  if (raw === undefined || raw === null) return { ok: true, value: undefined };
  if (!Array.isArray(raw)) return bad("candidates must be a list");
  const out: StemCandidate[] = [];
  for (const entry of raw) {
    if (
      !isObj(entry) ||
      typeof entry.stem !== "string" ||
      entry.stem === "" ||
      typeof entry.wordCount !== "number" ||
      !Number.isInteger(entry.wordCount) ||
      entry.wordCount < 0 ||
      typeof entry.tokens !== "number" ||
      !Number.isInteger(entry.tokens) ||
      entry.tokens < 0 ||
      !Array.isArray(entry.classes) ||
      !Array.isArray(entry.words)
    )
      return bad("a candidate entry is malformed");
    const who = JSON.stringify(entry.stem);
    const mappedClasses = mapWireClasses(entry.classes, who, classInfo);
    if (!mappedClasses.ok) return mappedClasses;
    const words: StemCandidateWord[] = [];
    for (const w of entry.words) {
      const parse = isObj(w) ? mapParse(w.parse) : undefined;
      if (
        !isObj(w) ||
        typeof w.word !== "string" ||
        w.word === "" ||
        typeof w.count !== "number" ||
        !Number.isInteger(w.count) ||
        w.count < 0 ||
        !parse
      )
        return bad(`a word entry for candidate ${who} is malformed`);
      const morphemes = parseMorphemeInfoMap(w.morphemeInfo);
      if (!morphemes.ok) return morphemes;
      words.push({
        word: w.word,
        count: w.count,
        parse,
        ...(morphemes.value !== undefined ? { morphemeInfo: morphemes.value } : {}),
      });
    }
    out.push({
      stem: entry.stem,
      wordCount: entry.wordCount,
      tokens: entry.tokens,
      classes: mappedClasses.value.classes,
      info: mappedClasses.value.info,
      ...(mappedClasses.value.properNoun.length > 0
        ? { properNoun: mappedClasses.value.properNoun }
        : {}),
      words,
    });
  }
  return { ok: true, value: out };
}

/** One per-word answer, as a batch result and as the preview both give it. */
function mapWord(
  raw: unknown,
  asked: string | undefined,
  classInfo: unknown,
  morphemeInfo: Readonly<Record<string, MorphemeDisplayInfo>> | undefined,
): Result<WordStems> {
  const who = JSON.stringify(asked);
  if (
    !isObj(raw) ||
    typeof raw.word !== "string" ||
    typeof asked !== "string" ||
    raw.word.normalize("NFC") !== asked.normalize("NFC") ||
    !Array.isArray(raw.choices) ||
    typeof raw.status !== "string" ||
    !STATUSES.includes(raw.status) ||
    typeof raw.complete !== "boolean"
  )
    return bad(`a result is not the answer for ${who}`);
  const choices = mapChoices(raw.choices, who, classInfo, morphemeInfo);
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
  const morphemes = parseMorphemeInfoMap(reply.morphemeInfo);
  if (!morphemes.ok) return morphemes;
  const out: WordStems[] = [];
  for (const [i, raw] of results.entries()) {
    const w = mapWord(raw, asked[i], reply.classInfo, morphemes.value);
    if (!w.ok) return w;
    out.push(w.value);
  }
  const candidates = mapCandidates(reply.candidates, reply.classInfo);
  if (!candidates.ok) return candidates;
  // A stop reason PanGloss adds later (v0.39.29 brings `max_choices` per result and `classes_capped`) is kept as the
  // string it is: nothing here switches on it, so an unknown one never fails the reply.
  return {
    ok: true,
    value: {
      results: out,
      complete,
      ...(typeof stopReason === "string" ? { stopReason } : {}),
      ...(candidates.value !== undefined ? { candidates: candidates.value } : {}),
    },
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
  const morphemes = parseMorphemeInfoMap(reply.morphemeInfo);
  if (!morphemes.ok) return morphemes;
  const word = mapWord(
    reply,
    typeof reply.word === "string" ? reply.word : undefined,
    reply.classInfo,
    morphemes.value,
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
  return {
    ok: true,
    value: {
      parses: true,
      parse: one.parse,
      ...(one.morphemeInfo !== undefined ? { morphemeInfo: one.morphemeInfo } : {}),
    },
  };
}
