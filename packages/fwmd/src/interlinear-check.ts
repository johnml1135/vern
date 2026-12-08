// Read-only checks of a Guide's `{.interlinear}` examples against engine analyses and the lexicon.
// Codes and semantics are Motif's: ADR 0005 D10 (`guide.interlinear-misaligned`, `guide.interlinear-unknown-morpheme`)
// and GdrSyncCodes (`guide.example-not-parsing`, `guide.example-analysis-changed`). Every finding is advisory.
// This module knows nothing of the engine: the host injects `analyze`, so fwmd stays host-agnostic.
import { tokens } from "./interlinear.ts";
import type { Block, FenceBlock, FwmdDocument, InterlinearBlock, Run } from "./model.ts";

export const INTERLINEAR_CODES = {
  misaligned: "guide.interlinear-misaligned",
  unknownMorpheme: "guide.interlinear-unknown-morpheme",
  notParsing: "guide.example-not-parsing",
  analysisChanged: "guide.example-analysis-changed",
} as const;

/** The part of an engine `Morph` the comparison reads. */
export interface MorphLike {
  form: string;
  headword: string;
  gloss: string;
}

/** The part of an engine `WordAnalysis` the comparison reads; the engine type fits it structurally. */
export interface AnalysisLike {
  status: string;
  capped: boolean;
  analyses: { morphs: MorphLike[] }[];
}

export interface InterlinearDeps {
  /** Absent when no project is open: only the structural check then runs. */
  analyze?: (
    word: string,
  ) => Promise<{ ok: true; value: AnalysisLike } | { ok: false; error: { message: string } }>;
  /** Whether a morpheme (hyphens and case already removed) matches a form of any lexical entry. */
  knownForm?: (morpheme: string) => boolean;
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
  word: string;
  /** The example's morphemes and glosses for this word, split at `-`, `=` and `~`. */
  morphemes: string[];
  glosses: string[];
  status: ColumnStatus;
  /** Why a word is `unchecked`. */
  reason?: string;
  /** The engine's analyses of the word (at most `MAX_READINGS`), for the details panel. */
  engine: EngineReading[];
}

export interface CheckFinding {
  code: (typeof INTERLINEAR_CODES)[keyof typeof INTERLINEAR_CODES];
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
  /** `no-engine`: no project is open, so only the structural and lexicon-free checks ran. */
  state: "checked" | "no-engine";
  note?: string;
  interlinears: InterlinearCheck[];
  unsupported: UnsupportedBlock[];
}

export const MAX_READINGS = 5;
export const DEFAULT_MAX_WORDS = 200;

export const UNSUPPORTED_REASON: Record<UnsupportedBlock["fence"], string> = {
  "motif-query":
    "Its run line is a Motif command over the project corpus (forms, readings, groups). Vern runs only a morpheme search (entry or MSA ids) over a given word list, and a Guide block names no word list, so the block cannot be run here.",
  "motif-claim":
    "A claim tests a corpus-forms query against approved readings (Motif guide check --claims). Vern has no corpus query to run it on and keeps no approved readings.",
};

const plain = (runs: Run[]) => runs.map((r) => r.text).join("");
const norm = (s: string) => s.normalize("NFC").toLowerCase().replace(/[-=~]/g, "").trim();
const pieces = (s: string) => s.split(/[-=~]/).filter((p) => p.trim() !== "");

function lineText(b: InterlinearBlock, label: string): string {
  return plain(b.lines.find((l) => l.label === label)?.runs ?? []);
}

const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

function readingOf(m: MorphLike[]): EngineReading {
  return {
    morphemes: m.map((x) => x.form.replace(/^[-=~]+|[-=~]+$/g, "")),
    glosses: m.map((x) => x.gloss),
  };
}

function compare(col: ColumnCheck, got: AnalysisLike): void {
  col.engine = got.analyses.slice(0, MAX_READINGS).map((a) => readingOf(a.morphs));
  if (got.analyses.length === 0) {
    if (got.capped || !["no-parse", "invalid-shape", "ok"].includes(got.status)) {
      col.status = "unchecked";
      col.reason = `the parse did not finish (${got.status})`;
    } else col.status = "not-parsing";
    return;
  }
  const want = col.morphemes.map(norm);
  const matching = got.analyses.filter(
    (a) =>
      a.morphs.length === want.length &&
      a.morphs.every((m, i) => want[i] === norm(m.form) || want[i] === norm(m.headword)),
  );
  if (matching.length === 0) {
    col.status = "morphemes-differ";
    return;
  }
  // Glosses are compared only when they pair with the morphemes; the misaligned finding covers the rest.
  if (col.glosses.length !== col.morphemes.length) {
    col.status = "agrees";
    return;
  }
  const g = col.glosses.map(norm);
  const ok = matching.some((a) =>
    same(
      g,
      a.morphs.map((m) => norm(m.gloss)),
    ),
  );
  col.status = ok ? "agrees" : "glosses-differ";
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
  for (const [block, b] of doc.blocks.entries()) {
    if (b.kind !== "interlinear") continue;
    const words = tokens(lineText(b, "word"));
    const morphs = tokens(lineText(b, "morphemes"));
    const glosses = tokens(lineText(b, "gloss"));
    const findings: CheckFinding[] = [];
    if (!(words.length === morphs.length && morphs.length === glosses.length)) {
      findings.push({
        code: INTERLINEAR_CODES.misaligned,
        message: `The word line has ${words.length} token(s), the morphemes line ${morphs.length} and the gloss line ${glosses.length}; they pair up one to one.`,
      });
    }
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
      if (
        words.length === morphs.length &&
        morphs.length === glosses.length &&
        col.morphemes.length !== col.glosses.length
      ) {
        findings.push({
          code: INTERLINEAR_CODES.misaligned,
          column: i,
          message: `"${morphs[i]}" has ${col.morphemes.length} morpheme(s) but "${glosses[i]}" has ${col.glosses.length} gloss(es).`,
        });
      }
      if (deps.knownForm) {
        const unknown = col.morphemes.filter((m) => !deps.knownForm?.(norm(m)));
        if (unknown.length > 0) {
          findings.push({
            code: INTERLINEAR_CODES.unknownMorpheme,
            column: i,
            message: `No lexical entry has a form matching ${unknown.map((m) => `"${m}"`).join(", ")}.`,
          });
        }
      }
      if (!deps.analyze) {
        col.reason = "no project is open";
        continue;
      }
      if (col.word === "") {
        col.reason = "the word line has no word here";
        continue;
      }
      let got = analyzed.get(col.word);
      if (!got) {
        if (analyzed.size >= maxWords) {
          capped = true;
          col.reason = "over the limit of words checked in one Guide";
          continue;
        }
        got = await deps.analyze(col.word);
        analyzed.set(col.word, got);
      }
      if (!got.ok) {
        col.reason = got.error.message;
        continue;
      }
      compare(col, got.value);
      if (col.status === "unchecked") col.reason ??= "no verdict";
      if (col.status === "not-parsing") {
        findings.push({
          code: INTERLINEAR_CODES.notParsing,
          column: i,
          message: `"${col.word}" has no analysis in the grammar.`,
        });
      } else if (col.status === "morphemes-differ" || col.status === "glosses-differ") {
        findings.push({
          code: INTERLINEAR_CODES.analysisChanged,
          column: i,
          message:
            col.status === "morphemes-differ"
              ? `"${col.word}" parses, but no analysis uses the morphemes ${morphs[i]}.`
              : `"${col.word}" parses with the morphemes ${morphs[i]}, but no analysis has the glosses ${glosses[i]}.`,
        });
      }
    }
    interlinears.push({ block, findings, columns });
  }
  return {
    state: deps.analyze ? "checked" : "no-engine",
    ...(capped ? { note: `Only the first ${maxWords} distinct words were analyzed.` } : {}),
    interlinears,
    unsupported: unsupportedBlocks(doc),
  };
}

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
