import type { Analysis, Morph, WordAnalysis } from "@vern/engine";
import type { Entry, WsInfo } from "@vern/fieldworks/types";
import { piecesOf } from "./multistr.ts";

/** The mark for an empty form (a null affix), as FieldWorks draws it. */
export const NULL_MARK = "∅";

/**
 * The FieldWorks interlinear rows PanGloss can fill, in FLEx's order. FLEx's "Word Gloss" and "Word
 * Cat." are the analyst's reading of the whole word; trace details carry no such field, so no row
 * exists for them and a row is never invented.
 */
export type RowKey = "word" | "morphemes" | "entries" | "gloss" | "gram";

const LABELS: Record<RowKey, string> = {
  word: "Word",
  morphemes: "Morphemes",
  entries: "Lex. Entries",
  gloss: "Lex. Gloss",
  gram: "Lex. Gram. Info.",
};

export interface InterlinearCell {
  text: string;
  /** Writing system of `text`; absent for a category abbreviation or an empty cell. */
  ws?: string;
  rtl: boolean;
  /** An empty form (null affix) shown as the null mark; other empty cells stay empty. */
  isNull?: boolean;
  /** Extra detail for a tooltip, for example the slot of a morph. */
  title?: string;
}

export interface InterlinearRow {
  key: RowKey;
  label: string;
  /** The word row spans every morpheme column; the others have one cell per column. */
  span: boolean;
  cells: InterlinearCell[];
}

/** One analysis as FLEx's interlinear view lays it out: rows of cells, one column per morpheme. */
export interface InterlinearModel {
  /** Tab and hover heading: `A1`, `A2`, ... */
  tab: string;
  /** Zero-based position in the word's analyses. */
  index: number;
  guessed: boolean;
  /** Per column: the morph is a guessed root. */
  guessedColumns: boolean[];
  columns: number;
  rows: InterlinearRow[];
}

/** Entry guid -> its FLEx headword (affix markers, homograph number), for the Lex. Entries row. */
export type Headwords = Readonly<Record<string, string>>;

/**
 * The project index's headword of each entry a morph names, in the default vernacular writing
 * system. PanGloss's own headword is the bare form (`meN`); the index adds `meN-` and `bank1`.
 */
export function headwordsOf(
  a: WordAnalysis,
  entry: (id: string) => Entry | undefined,
  ws: readonly WsInfo[],
): Headwords {
  const out: Record<string, string> = {};
  for (const x of a.analyses)
    for (const m of x.morphs) {
      if (!m.entryId || m.entryId in out) continue;
      const e = entry(m.entryId);
      const text = e ? piecesOf(e.headword, ws, "vern")[0]?.text : undefined;
      if (text) out[m.entryId] = text;
    }
  return out;
}

function slotTitle(m: Morph): string {
  if (!m.slot) return m.kind;
  return `${m.kind}, slot ${m.slot.name}${m.slot.optional ? " (optional)" : ""}`;
}

function rtlOf(ws: readonly WsInfo[], id: string): boolean {
  return ws.find((w) => w.id === id)?.rtl === true;
}

/** Builds the rows of one analysis; a row no morph has data for is left out. */
export function interlinearOf(
  word: string,
  wordWs: string,
  a: Analysis,
  ws: readonly WsInfo[],
  headwords: Headwords = {},
): InterlinearModel {
  const morphs = a.morphs;
  const rows: InterlinearRow[] = [];
  const add = (key: RowKey, span: boolean, cells: InterlinearCell[]) =>
    rows.push({ key, label: LABELS[key], span, cells });

  add("word", true, [{ text: word, ws: wordWs, rtl: rtlOf(ws, wordWs) }]);
  if (morphs.length > 0) {
    add(
      "morphemes",
      false,
      morphs.map((m) => ({
        text: m.form === "" ? NULL_MARK : m.form,
        ws: m.formWs,
        rtl: rtlOf(ws, m.formWs),
        ...(m.form === "" ? { isNull: true } : {}),
        title: slotTitle(m),
      })),
    );
    if (morphs.some((m) => m.headword !== ""))
      add(
        "entries",
        false,
        morphs.map((m) => ({
          text: headwords[m.entryId] ?? m.headword,
          ws: m.formWs,
          rtl: rtlOf(ws, m.formWs),
        })),
      );
    if (morphs.some((m) => m.gloss !== ""))
      add(
        "gloss",
        false,
        morphs.map((m) => ({ text: m.gloss, ws: m.glossWs, rtl: rtlOf(ws, m.glossWs) })),
      );
    if (morphs.some((m) => m.category))
      add(
        "gram",
        false,
        morphs.map((m) => ({
          text: m.category?.abbr ?? "",
          rtl: false,
          ...(m.category?.name ? { title: m.category.name } : {}),
        })),
      );
  }
  return {
    tab: `A${a.index + 1}`,
    index: a.index,
    guessed: a.guessed,
    guessedColumns: morphs.map((m) => m.guessed),
    columns: morphs.length,
    rows,
  };
}

/** The models of every analysis of a word, in the engine's order. */
export function interlinearModels(
  a: WordAnalysis,
  ws: readonly WsInfo[],
  headwords: Headwords = {},
): InterlinearModel[] {
  const first = a.analyses[0]?.morphs[0]?.formWs ?? "";
  return a.analyses.map((x) =>
    interlinearOf(a.word, x.morphs[0]?.formWs ?? first, x, ws, headwords),
  );
}
