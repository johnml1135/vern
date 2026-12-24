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
  /** The morph is an Added stem, not an entry of the FieldWorks dictionary. */
  added?: boolean;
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

function addedTitle(m: Morph, headwords: Headwords): string {
  if (!m.entryId) return "Added stem";
  const overridden = headwords[m.entryId];
  return overridden
    ? `Added stem (replaces ${overridden})`
    : "Added stem (replaces a FieldWorks entry)";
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
  // A trace names no writing system for an Added stem's root: its form is the project's vernacular.
  const vern = (
    ws.find((w) => w.kind === "vern" && w.isDefault) ?? ws.find((w) => w.kind === "vern")
  )?.id;
  const morphs = a.morphs.map((m) =>
    m.suppliedEntry !== undefined && m.formWs === "" ? { ...m, formWs: vern ?? "" } : m,
  );
  const rows: InterlinearRow[] = [];
  const add = (key: RowKey, span: boolean, cells: InterlinearCell[]) =>
    rows.push({ key, label: LABELS[key], span, cells });

  const headWs = wordWs || (morphs[0]?.formWs ?? "");
  add("word", true, [{ text: word, ws: headWs, rtl: rtlOf(ws, headWs) }]);
  if (morphs.length > 0) {
    const hasEntries = morphs.some((m) => m.headword !== "");
    add(
      "morphemes",
      false,
      morphs.map((m) => {
        const isAdded = m.suppliedEntry !== undefined;
        const baseTitle = slotTitle(m);
        return {
          text: m.form === "" ? NULL_MARK : m.form,
          ws: m.formWs,
          rtl: rtlOf(ws, m.formWs),
          ...(m.form === "" ? { isNull: true } : {}),
          // Mark morphemes directly only when there is no Lex. Entries row to carry the mark.
          ...(isAdded && !hasEntries ? { added: true } : {}),
          title: isAdded
            ? hasEntries
              ? `${baseTitle} (added stem)`
              : `${baseTitle}; ${addedTitle(m, headwords)}`
            : baseTitle,
        };
      }),
    );
    if (hasEntries)
      add(
        "entries",
        false,
        morphs.map((m) => ({
          // An Added stem that overrides an entry keeps its own headword: the entry's is not what was parsed.
          text: m.suppliedEntry === undefined ? (headwords[m.entryId] ?? m.headword) : m.headword,
          ws: m.formWs,
          rtl: rtlOf(ws, m.formWs),
          ...(m.suppliedEntry !== undefined
            ? { added: true, title: addedTitle(m, headwords) }
            : {}),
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

/** The three tier texts one analysis writes into a gloss fence for one word; every tier has `morphemes` morphemes. */
export interface GlossTiers {
  mb: string;
  ge: string;
  ps: string;
  morphemes: number;
}

const isJoin = (c: string | undefined) => c === "-" || c === "=";
/** A form, gloss or category as one gloss-tier morpheme: no space and no inner `-`/`=`, which would split it. */
export const plainMorph = (s: string) => s.trim().replace(/[\s\-=]+/g, ".");

/** Joins morphemes into one tier word; a joiner at an edge (`pa-`, `-a`) is the separator, else a `-` goes between. */
function joinMorphs(parts: readonly string[], bare: boolean): string {
  let out = "";
  for (const p of parts) {
    if (out === "") out = p;
    else if (isJoin(out.at(-1))) out += isJoin(p[0]) ? p.slice(1) : p;
    else out += isJoin(p[0]) && !bare ? p : `-${p}`;
  }
  return out;
}

/**
 * The `\mb`, `\ge` and `\ps` words that write this analysis into a gloss fence, read off the model's own rows:
 * the affix markers of the Lex. Entries row (`pa-`, `-a`) go on the Morphemes row's forms, so the fence keeps the
 * FLEx notation, and a missing gloss or category is `?`. `undefined` when the analysis has no morphemes.
 */
export function glossTiersOf(model: InterlinearModel): GlossTiers | undefined {
  const row = (key: RowKey) => model.rows.find((r) => r.key === key)?.cells;
  const forms = row("morphemes");
  if (!forms || forms.length === 0) return undefined;
  const entries = row("entries");
  const glosses = row("gloss");
  const grams = row("gram");
  const mb = forms.map((c, i) => {
    const head = entries?.[i]?.text ?? "";
    const lead = isJoin(head[0]) ? (head[0] as string) : "";
    const tail = head.length > 1 && isJoin(head.at(-1)) ? (head.at(-1) as string) : "";
    return `${lead}${plainMorph(c.text)}${tail}`;
  });
  const per = (cells: InterlinearCell[] | undefined) =>
    forms.map((_, i) => {
      const t = plainMorph(cells?.[i]?.text ?? "");
      return t === "" ? "?" : t;
    });
  return {
    mb: joinMorphs(mb, false),
    ge: joinMorphs(per(glosses), true),
    ps: joinMorphs(per(grams), true),
    morphemes: forms.length,
  };
}
