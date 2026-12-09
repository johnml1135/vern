import { isObj } from "./internal/util.ts";
import { isClassSignature } from "./roots/document.ts";
import type { ClassSignature } from "./roots/types.ts";
import type { ServeResult } from "./serve-client.ts";
import type {
  EngineError,
  Result,
  StemChoice,
  StemMorph,
  StemParse,
  StemPreview,
  StemsOutcome,
  WordStems,
} from "./types.ts";

// Maps a serve `stems` reply (PanGloss#1084): {results:[{word, choices:[{stem, class, parse}]}], complete, stopReason?}.
// STUB NOTE: the shape is from the issue text; the `parse` object is not pinned there, so it is read leniently
// and re-checked against the real op when it lands.

const bad = (message: string): { ok: false; error: EngineError } => ({
  ok: false,
  error: { code: "bad_reply", message: `stems: ${message}` },
});

function mapParse(raw: unknown): StemParse {
  if (typeof raw === "string") return { surface: raw, morphs: [] };
  if (!isObj(raw)) return { morphs: [] };
  const morphs: StemMorph[] = [];
  if (Array.isArray(raw.morphs)) {
    for (const m of raw.morphs) {
      if (!isObj(m) || typeof m.form !== "string") continue;
      morphs.push({
        form: m.form,
        ...(typeof m.gloss === "string" && m.gloss !== "" ? { gloss: m.gloss } : {}),
        ...(typeof m.kind === "string" ? { kind: m.kind } : {}),
      });
    }
  }
  return { ...(typeof raw.surface === "string" ? { surface: raw.surface } : {}), morphs };
}

/**
 * The outcome of a `stems` reply for `asked` words. The results must be a prefix of the request in order; a
 * complete answer has one per word. A malformed choice fails the whole reply (never a half-read answer).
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
    if (!isObj(raw) || raw.word !== asked[i] || !Array.isArray(raw.choices))
      return bad(`result ${i} is not the answer for ${JSON.stringify(asked[i])}`);
    const choices: StemChoice[] = [];
    for (const c of raw.choices) {
      if (
        !isObj(c) ||
        typeof c.stem !== "string" ||
        c.stem === "" ||
        !isClassSignature(c.class) ||
        !/^sig_[0-9a-f]{64}$/.test(c.class.id)
      )
        return bad(`a choice for ${JSON.stringify(asked[i])} lacks a stem or a class signature`);
      // `properNoun` rides on the wire class (derived by PanGloss from the GOLD ProperNoun POS) but is not part of the
      // signature that is saved, so it is lifted onto the choice.
      const { properNoun: _flag, ...signature } = c.class as ClassSignature & {
        properNoun?: boolean;
      };
      choices.push({
        stem: c.stem,
        class: signature,
        parse: mapParse(c.parse),
        ...(_flag === true ? { properNoun: true as const } : {}),
      });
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

/** The answer of a preview request: `{parses, parse?}`. A stopped answer (`complete: false`) is an error, never a "no". */
export function mapStemPreview(reply: ServeResult): Result<StemPreview> {
  if (reply.complete === false)
    return {
      ok: false,
      error: {
        code: "stopped",
        message: `stems preview stopped (${typeof reply.stopReason === "string" ? reply.stopReason : "no reason"})`,
      },
    };
  if (typeof reply.parses !== "boolean") return bad("parses must be a boolean");
  return {
    ok: true,
    value: {
      parses: reply.parses,
      ...(reply.parses && reply.parse !== undefined ? { parse: mapParse(reply.parse) } : {}),
    },
  };
}
