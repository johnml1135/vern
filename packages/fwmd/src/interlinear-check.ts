// Read-only checks of a Guide's `{.interlinear}` examples against engine analyses and the lexicon.
//
// Two kinds of finding, kept apart by `source`:
// - `motif`: the codes whose triggers are Motif's (ADR 0005 D10): `guide.interlinear-misaligned` (token counts, a
//   morpheme/gloss count mismatch in a column, and a missing, duplicate or unknown label) and
//   `guide.interlinear-unknown-morpheme` (a cited morpheme matches no entry or allomorph form, compared without
//   `- = ~` and case).
// - `vern`: a live parse of the example's words. Motif has no such check: its `guide.example-not-parsing` and
//   `guide.example-analysis-changed` read the words under an Examples heading against stored Trial rows and match by
//   linked GUID, and nothing compares glosses. So these carry vern codes: `vern.guide.interlinear-not-parsing` (Motif
//   counterpart: example-not-parsing, which Motif applies only under Examples headings),
//   `vern.guide.interlinear-analysis-differs` (counterpart: example-analysis-changed) and
//   `vern.guide.gloss-differs` (no counterpart; low severity).
// Matching is by id: a cited form matches an analysis morph when that morph's entryId, formId or msaId is among the ids
// the form resolves to in the project (lexeme, citation, headword, allomorphs), so a cited allomorph of an entry
// matches the engine's underlying form. Containment, not an exact morph count. A cited morpheme that resolves to
// nothing is reported as unknown-morpheme only, never as analysis-differs.
//
// Only the fenced-div form is read; Motif's stored plain-paragraph form (ParseStored) is not, which #13's import of
// FieldWorks paragraphs will need.
// This module knows nothing of the engine: the host injects `analyze`, so fwmd stays host-agnostic.
import type { Block, FenceBlock, FwmdDocument, InterlinearBlock, Run } from "./model.ts";

export const INTERLINEAR_CODES = {
  misaligned: "guide.interlinear-misaligned",
  unknownMorpheme: "guide.interlinear-unknown-morpheme",
  notParsing: "vern.guide.interlinear-not-parsing",
  analysisDiffers: "vern.guide.interlinear-analysis-differs",
  glossDiffers: "vern.guide.gloss-differs",
} as const;

export type FindingCode = (typeof INTERLINEAR_CODES)[keyof typeof INTERLINEAR_CODES];

/** The part of an engine `Morph` the comparison reads. */
export interface MorphLike {
  form: string;
  headword: string;
  gloss: string;
  entryId?: string;
  formId?: string;
  msaId?: string;
}

/** The part of an engine `WordAnalysis` the comparison reads; the engine type fits it structurally. */
export interface AnalysisLike {
  status: string;
  capped: boolean;
  analyses: { morphs: MorphLike[] }[];
}

export interface InterlinearDeps {
  /** Absent when the engine cannot be used; `unavailable` then says why. */
  analyze?: (
    word: string,
  ) => Promise<{ ok: true; value: AnalysisLike } | { ok: false; error: { message: string } }>;
  unavailable?: "no-project" | "engine-not-loaded";
  /**
   * The ids (entry, form, MSA) a cited morpheme resolves to, matched without hyphens or case. An empty set means no
   * lexical form matches it. Without it morphemes are matched by text.
   */
  idsOf?: (morpheme: string) => ReadonlySet<string>;
  /** Asked before each analysis; false stops the run with state `cancelled`. */
  isCurrent?: () => boolean;
}

export type ColumnStatus =
  | "agrees"
  | "morphemes-differ"
  | "glosses-differ"
  | "not-parsing"
  | "unchecked";

export interface EngineReading {
  morphemes: string[];
  glosses: string[];
}

export interface ColumnCheck {
  index: number;
  /** The word as written, with its punctuation. */
  word: string;
  morphemes: string[];
  glosses: string[];
  status: ColumnStatus;
  /** Why a word is `unchecked`. */
  reason?: string;
  /** The engine's analyses of the word (at most `MAX_READINGS`), for the details panel. */
  engine: EngineReading[];
}

export interface CheckFinding {
  code: FindingCode;
  /** `vern` findings are vern's own live-parse checks, not Motif's. */
  source: "motif" | "vern";
  severity: "advisory" | "low";
  message: string;
  column?: number;
}

export interface InterlinearCheck {
  /** Index of the example among the document's top-level blocks. */
  block: number;
  findings: CheckFinding[];
  columns: ColumnCheck[];
}

export interface UnsupportedBlock {
  block: number;
  fence: "motif-query" | "motif-claim";
  reason: string;
}

export interface GuideChecks {
  /** `no-project` and `engine-not-loaded`: only the checks that need no parse ran. `cancelled`: a newer revision superseded this run. */
  state: "checked" | "no-project" | "engine-not-loaded" | "cancelled";
  note?: string;
  interlinears: InterlinearCheck[];
  unsupported: UnsupportedBlock[];
}

export const MAX_READINGS = 5;
export const DEFAULT_MAX_WORDS = 200;

export const UNSUPPORTED_REASON: Record<UnsupportedBlock["fence"], string> = {
  "motif-query":
    "Its run line is a Motif command over the project corpus (forms, readings, groups), kept as text. Vern has no corpus query to run it on.",
  "motif-claim":
    "A claim tests a corpus-forms query against approved readings (Motif guide check --claims). Vern has no corpus query to run it on and keeps no approved readings.",
};

const plain = (runs: Run[]) => runs.map((r) => r.text).join("");
const norm = (s: string) => s.normalize("NFC").toLowerCase().replace(/[-=~]/g, "").trim();
const normGloss = (s: string) => norm(s.replace(/\./g, ""));
const pieces = (s: string) => s.split(/[-=~]/).filter((p) => p.trim() !== "");
// Motif cuts tokens at white space and at U+200B.
const tok = (s: string) => s.split(/[\s\u200b]+/).filter(Boolean);
const trimPunct = (w: string) => w.replace(/^[\p{P}\p{S}]+|[\p{P}\p{S}]+$/gu, "");

const LABELS = ["word", "morphemes", "gloss", "translation"];

function lineText(b: InterlinearBlock, label: string): string | undefined {
  const l = b.lines.find((x) => x.label.toLowerCase() === label);
  return l ? plain(l.runs) : undefined;
}

function readingOf(m: MorphLike[]): EngineReading {
  return {
    morphemes: m.map((x) => x.form.replace(/^[-=~]+|[-=~]+$/g, "")),
    glosses: m.map((x) => x.gloss),
  };
}

function compare(col: ColumnCheck, got: AnalysisLike, idsOf: InterlinearDeps["idsOf"]): void {
  col.engine = got.analyses.slice(0, MAX_READINGS).map((a) => readingOf(a.morphs));
  const incomplete = got.capped || !["ok", "no-parse", "invalid-shape"].includes(got.status);
  if (got.analyses.length === 0) {
    if (incomplete) {
      col.status = "unchecked";
      col.reason = `the parse did not finish (${got.status})`;
    } else col.status = "not-parsing";
    return;
  }
  if (col.morphemes.length === 0) {
    col.reason = "the example cites no morphemes for this word";
    return;
  }
  const ids = idsOf ? col.morphemes.map((m) => idsOf(norm(m))) : undefined;
  if (ids?.some((s) => s.size === 0)) {
    col.reason = "a cited morpheme matches no lexical form (see the unknown-morpheme finding)";
    return;
  }
  const hits = (m: MorphLike, i: number) => {
    const want = col.morphemes[i] ?? "";
    if (ids) {
      const set = ids[i];
      return [m.entryId, m.formId, m.msaId].some((x) => x !== undefined && set?.has(x));
    }
    return norm(want) === norm(m.form) || norm(want) === norm(m.headword);
  };
  let withAll = false;
  let agrees = false;
  for (const a of got.analyses) {
    const matched = col.morphemes.map((_, i) => a.morphs.filter((m) => hits(m, i)));
    if (matched.some((x) => x.length === 0)) continue;
    withAll = true;
    const pairs = col.glosses.length === col.morphemes.length;
    // An engine morph with no gloss gives nothing to compare.
    if (
      !pairs ||
      matched.every((ms, i) =>
        ms.some((m) => m.gloss === "" || normGloss(m.gloss) === normGloss(col.glosses[i] ?? "")),
      )
    ) {
      agrees = true;
      break;
    }
  }
  if (agrees) col.status = "agrees";
  else if (withAll) col.status = "glosses-differ";
  else if (incomplete) {
    col.status = "unchecked";
    col.reason = `the parse did not finish (${got.status})`;
  } else col.status = "morphemes-differ";
}

/**
 * Checks every interlinear example of `doc`. Distinct words are analyzed once, up to `maxWords` in all; the
 * rest are `unchecked` and the result says so.
 */
export async function checkInterlinears(
  doc: FwmdDocument,
  deps: InterlinearDeps,
  opts: { maxWords?: number } = {},
): Promise<GuideChecks> {
  const maxWords = opts.maxWords ?? DEFAULT_MAX_WORDS;
  const analyzed = new Map<string, Awaited<ReturnType<NonNullable<InterlinearDeps["analyze"]>>>>();
  let capped = false;
  const interlinears: InterlinearCheck[] = [];
  const find = (f: Omit<CheckFinding, "source" | "severity">): CheckFinding => ({
    ...f,
    source: f.code.startsWith("vern.") ? "vern" : "motif",
    severity: f.code === INTERLINEAR_CODES.glossDiffers ? "low" : "advisory",
  });
  for (const [block, b] of doc.blocks.entries()) {
    if (b.kind !== "interlinear") continue;
    const wordLine = lineText(b, "word");
    const morphLine = lineText(b, "morphemes");
    const glossLine = lineText(b, "gloss");
    const words = tok(wordLine ?? "");
    const morphs = tok(morphLine ?? "");
    const glosses = tok(glossLine ?? "");
    const findings: CheckFinding[] = [];
    const seen = new Set<string>();
    for (const l of b.lines) {
      const label = l.label.toLowerCase();
      if (!LABELS.includes(label))
        findings.push(
          find({
            code: INTERLINEAR_CODES.misaligned,
            message: `The label "${l.label}" is not word, morphemes, gloss or translation.`,
          }),
        );
      else if (seen.has(label))
        findings.push(
          find({
            code: INTERLINEAR_CODES.misaligned,
            message: `The label "${label}" appears twice.`,
          }),
        );
      seen.add(label);
    }
    const missing = (["word", "morphemes", "gloss"] as const).filter(
      (l) => !b.lines.some((x) => x.label.toLowerCase() === l),
    );
    for (const l of missing)
      findings.push(
        find({ code: INTERLINEAR_CODES.misaligned, message: `An example needs a ${l} line.` }),
      );
    const paired = missing.length === 0;
    if (paired && !(words.length === morphs.length && morphs.length === glosses.length)) {
      findings.push(
        find({
          code: INTERLINEAR_CODES.misaligned,
          message: `The word line has ${words.length} token(s), the morphemes line ${morphs.length} and the gloss line ${glosses.length}; they pair up one to one.`,
        }),
      );
    }
    const aligned = paired && words.length === morphs.length && morphs.length === glosses.length;
    const columns: ColumnCheck[] = [];
    const n = Math.max(words.length, morphs.length, glosses.length);
    for (let i = 0; i < n; i++) {
      const col: ColumnCheck = {
        index: i,
        word: words[i] ?? "",
        morphemes: pieces(morphs[i] ?? ""),
        glosses: pieces(glosses[i] ?? ""),
        status: "unchecked",
        engine: [],
      };
      columns.push(col);
      if (aligned && col.morphemes.length !== col.glosses.length) {
        findings.push(
          find({
            code: INTERLINEAR_CODES.misaligned,
            column: i,
            message: `"${morphs[i]}" has ${col.morphemes.length} morpheme(s) but "${glosses[i]}" has ${col.glosses.length} gloss(es).`,
          }),
        );
      }
      if (deps.idsOf) {
        const unknown = col.morphemes.filter((m) => deps.idsOf?.(norm(m)).size === 0);
        if (unknown.length > 0) {
          findings.push(
            find({
              code: INTERLINEAR_CODES.unknownMorpheme,
              column: i,
              message: `No lexical entry has a form matching ${unknown.map((m) => `"${m}"`).join(", ")}.`,
            }),
          );
        }
      }
      if (!deps.analyze) {
        col.reason =
          deps.unavailable === "no-project" ? "no project is open" : "the engine is not loaded";
        continue;
      }
      const target = trimPunct(col.word);
      if (target === "") {
        col.reason = "the word line has no word here";
        continue;
      }
      let got = analyzed.get(target);
      if (!got) {
        if (analyzed.size >= maxWords) {
          capped = true;
          col.reason = "over the limit of words checked in one Guide";
          continue;
        }
        if (deps.isCurrent && !deps.isCurrent()) return cancelled();
        got = await deps.analyze(target);
        if (deps.isCurrent && !deps.isCurrent()) return cancelled();
        analyzed.set(target, got);
      }
      if (!got.ok) {
        col.reason = got.error.message;
        continue;
      }
      compare(col, got.value, deps.idsOf);
      if (col.status === "not-parsing") {
        findings.push(
          find({
            code: INTERLINEAR_CODES.notParsing,
            column: i,
            message: `"${col.word}" has no analysis in the grammar.`,
          }),
        );
      } else if (col.status === "morphemes-differ") {
        findings.push(
          find({
            code: INTERLINEAR_CODES.analysisDiffers,
            column: i,
            message: `"${col.word}" parses, but no analysis uses the cited morphemes ${morphs[i] ?? ""}.`,
          }),
        );
      } else if (col.status === "glosses-differ") {
        findings.push(
          find({
            code: INTERLINEAR_CODES.glossDiffers,
            column: i,
            message: `"${col.word}" parses with the cited morphemes, but the engine's glosses differ from ${glosses[i] ?? ""}.`,
          }),
        );
      }
    }
    interlinears.push({ block, findings, columns });
  }
  return {
    state: deps.analyze ? "checked" : (deps.unavailable ?? "engine-not-loaded"),
    ...(capped ? { note: `Only the first ${maxWords} distinct words were analyzed.` } : {}),
    interlinears,
    unsupported: unsupportedBlocks(doc),
  };
}

const cancelled = (): GuideChecks => ({ state: "cancelled", interlinears: [], unsupported: [] });

const isRunnable = (b: Block): b is FenceBlock =>
  b.kind === "fence" && (b.fence === "motif-query" || b.fence === "motif-claim");

/** The query and claim blocks vern shows but cannot run (`motif-show` only displays a query's result). */
export function unsupportedBlocks(doc: FwmdDocument): UnsupportedBlock[] {
  const out: UnsupportedBlock[] = [];
  for (const [block, b] of doc.blocks.entries()) {
    if (!isRunnable(b)) continue;
    const fence = b.fence as UnsupportedBlock["fence"];
    out.push({ block, fence, reason: UNSUPPORTED_REASON[fence] });
  }
  return out;
}
