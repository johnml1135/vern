import { isObj } from "../internal/util.ts";
import type { ServeResult } from "../serve-client.ts";
import type { EngineError, InactiveStem, LexiconReport, Result } from "../types.ts";

const bad = (message: string): { ok: false; error: EngineError } => ({
  ok: false,
  error: { code: "bad_reply", message: `lexicon: ${message}` },
});

const isStrings = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((x) => typeof x === "string");

/**
 * The typed answer of serve op `lexicon` (PanGloss #1112). A reply missing a field, or with one of the wrong type,
 * fails whole: a half-read answer could hide an inactive stem.
 */
export function mapLexicon(reply: ServeResult): Result<LexiconReport> {
  const {
    revision,
    changed,
    exactMatch,
    compatibleMigration,
    inactiveEntries,
    supersededEntries,
    grammarFingerprint,
    entryCount,
    inactive,
    truncated,
    inputsStamp,
  } = reply;
  if (typeof revision !== "string") return bad("revision must be a string");
  if (typeof changed !== "boolean") return bad("changed must be a boolean");
  if (typeof exactMatch !== "boolean") return bad("exactMatch must be a boolean");
  if (typeof compatibleMigration !== "boolean") return bad("compatibleMigration must be a boolean");
  if (!isStrings(inactiveEntries)) return bad("inactiveEntries must be a list of ids");
  if (!isStrings(supersededEntries)) return bad("supersededEntries must be a list of ids");
  // Absent or empty: a PanGloss that does not send it. The report is still good; there is just nothing to record.
  if (grammarFingerprint !== undefined && typeof grammarFingerprint !== "string")
    return bad("grammarFingerprint must be a string");
  if (typeof entryCount !== "number") return bad("entryCount must be a number");
  if (!Array.isArray(inactive)) return bad("inactive must be a list");
  const listed: InactiveStem[] = [];
  for (const i of inactive) {
    if (
      !isObj(i) ||
      typeof i.id !== "string" ||
      typeof i.stem !== "string" ||
      !isStrings(i.diagnostics)
    )
      return bad("an inactive entry needs id, stem and diagnostics");
    listed.push({ id: i.id, stem: i.stem, diagnostics: i.diagnostics });
  }
  // `truncated` is absent unless the list was cut.
  if (truncated !== undefined && typeof truncated !== "boolean")
    return bad("truncated must be a boolean");
  return {
    ok: true,
    value: {
      revision,
      changed,
      exactMatch,
      compatibleMigration,
      inactiveEntries,
      supersededEntries,
      ...(grammarFingerprint ? { grammarFingerprint } : {}),
      ...(typeof inputsStamp === "string" ? { inputsStamp } : {}),
      entryCount,
      inactive: listed,
      truncated: truncated === true,
    },
  };
}

/** A diagnostic of an inactive entry, in words. An unknown one is shown as PanGloss sent it. */
function whyInactive(diagnostic: string): string {
  if (diagnostic === "invalidShape") return "the stem does not fit the class's shape";
  if (diagnostic.startsWith("missingSignature:")) return "the grammar no longer has this class";
  return diagnostic;
}

const whyAll = (diagnostics: readonly string[]) =>
  [...new Set(diagnostics.map(whyInactive))].join(", ");

/** Why PanGloss cannot use one entry of the lexicon it was sent, or undefined when it can. */
export function inactiveReason(report: LexiconReport, id: string): string | undefined {
  if (!report.inactiveEntries.includes(id)) return undefined;
  const found = report.inactive.find((i) => i.id === id);
  // The detailed list stops at 100 entries.
  return found ? whyAll(found.diagnostics) : "PanGloss gave no reason for this one";
}

/**
 * What to tell the person when PanGloss holds stems it cannot use: which, why, and what to do. Undefined when every
 * stem is usable. A superseded stem is now in the official lexicon, not a failure, and is not listed.
 */
export function inactiveNotice(report: LexiconReport): string | undefined {
  const total = report.inactiveEntries.length;
  if (total === 0) return undefined;
  const list = report.inactive.map((i) => `${i.stem} (${whyAll(i.diagnostics)})`);
  const more = total - report.inactive.length;
  if (more > 0) list.push(`and ${more} more`);
  return `PanGloss cannot use ${total} of your added stems: ${list.join(", ")}. They add no root until the grammar has the class or you fix or remove them (Edit added words).`;
}

const sentence = (m: string) => m.replace(/[.\s]+$/, "");

/** A refusal of the roots in words, with its `reason`. */
export function refusalNotice(error: EngineError): string {
  const why = error.reason ? ` (${error.reason})` : "";
  switch (error.code) {
    case "lexicon_invalid":
      return `PanGloss refused the roots file as not valid${why}: ${sentence(error.message)}. Open it with Edit added words and fix or remove the entry.`;
    case "lexicon_schema_unsupported":
      return `PanGloss reads roots files of schema version ${error.supported ?? 2} only: ${sentence(error.message)}. Recreate the roots file.`;
    case "lexicon_grammar_mismatch":
      return `The roots file is for another grammar${why}: ${sentence(error.message)}. Recreate it for this project.`;
    case "lexicon_unavailable":
      return `This grammar cannot hold added stems: ${sentence(error.message)}.`;
    default:
      return `PanGloss did not take the roots (${error.message}); they are saved in the roots file.`;
  }
}
