// What the link picker and the interlinear picker change in the text, as pure functions of the document: no view, no
// host. Each returns plain changes, so the edit is the same canonical fwmd text a person would type, and the unit tests
// can parse and serialize the result (the round trip) without a browser.
import type { Text } from "@codemirror/state";
import {
  type GlossLine,
  glossWords,
  parseTierLine,
  tierWordSpans,
  writeTierLine,
} from "@vern/fwmd";

export interface TextChange {
  from: number;
  to: number;
  insert: string;
}

// ---- links ----

// `[text](url){attrs}`; the text may hold an escaped `\]`; a url may hold one level of parentheses (`/lexicon/palit(2)`); an image is not a link.
const LINK = /(!?)\[((?:\\.|[^\]\\\n])*)\]\(((?:[^()\n]|\([^()\n]*\))*)\)(\{[^}\n]*\})?/g;

/**
 * The inline link on the caret's line that holds `pos` (edges count), with its attribute block, its text as written
 * (without the `\]` escapes) and whether the writer marked the text as the target's own name (`.name`).
 */
export function linkAt(
  doc: Text,
  pos: number,
): { from: number; to: number; text: string; followsName: boolean } | undefined {
  const line = doc.lineAt(pos);
  for (const m of line.text.matchAll(LINK)) {
    if (m[1] === "!") continue;
    const from = line.from + (m.index ?? 0);
    const to = from + m[0].length;
    if (pos >= from && pos <= to)
      return {
        from,
        to,
        text: (m[2] ?? "").replace(/\\(.)/g, "$1"),
        followsName: /(?:^|[\s{])\.name(?=[\s}])/.test(m[4] ?? ""),
      };
  }
  return undefined;
}

/** Whether `pos` is on a fence line or between two (a gloss tier, a query, code): a fence's lines are not paragraph text. */
function inFence(doc: Text, pos: number): boolean {
  const at = doc.lineAt(pos);
  let inside = false;
  for (let n = at.number - 1; n >= 1; n--) if (FENCE.test(doc.line(n).text)) inside = !inside;
  return FENCE.test(at.text) || inside;
}

/** Why a link cannot be picked at `pos`, or undefined: a fence (a gloss tier, a query, code) takes no links. */
export function linkRefusal(doc: Text, pos: number): string | undefined {
  return inFence(doc, pos)
    ? "A link cannot go inside a gloss line or a code block: put the caret in a paragraph."
    : undefined;
}

/** Whether `pos` is on a line of the front matter (the `---` block that opens the document). */
function inFrontMatter(doc: Text, pos: number): boolean {
  if (doc.line(1).text.trimEnd() !== "---") return false;
  const at = doc.lineAt(pos).number;
  for (let n = 2; n <= doc.lines; n++) if (doc.line(n).text.trimEnd() === "---") return at <= n;
  return false;
}

/** Why a picture cannot be inserted at `pos`, or undefined: the front matter and a fence take no pictures. */
export function pictureRefusal(doc: Text, pos: number): string | undefined {
  if (inFrontMatter(doc, pos))
    return "A picture cannot go in the file properties at the top: put the caret in a paragraph.";
  return inFence(doc, pos)
    ? "A picture cannot go inside a gloss line or a code block: put the caret in a paragraph."
    : undefined;
}

/**
 * The words a selection hands to a link as its text (#373): the selected text without the spaces at its ends, and
 * where that is in the document. Undefined for no selection or only spaces; a selection over more than one line is
 * refused before the picker opens (`spansLines`).
 */
export function linkSelection(
  doc: Text,
  from: number,
  to: number,
): { from: number; to: number; text: string } | undefined {
  if (from === to || doc.lineAt(from).number !== doc.lineAt(to).number) return undefined;
  const raw = doc.sliceString(from, to);
  const lead = raw.length - raw.trimStart().length;
  const text = raw.trim();
  if (text === "") return undefined;
  return { from: from + lead, to: from + lead + text.length, text };
}

/**
 * The words a link keeps as its text when it is picked again (#385): the selected words if there are any, else the text
 * of the link the caret is in, unless that text is only the old target's name (`.name`), which belongs to the old
 * target. `was` is what the document holds over `from`..`to` now, to check it has not moved before the edit is made.
 * Undefined: the new link takes its target's name.
 */
export function linkWords(
  doc: Text,
  from: number,
  to: number,
): { from: number; to: number; text: string; was: string } | undefined {
  const sel = linkSelection(doc, from, to);
  if (sel) return { ...sel, was: sel.text };
  if (from !== to) return undefined;
  const link = linkAt(doc, from);
  if (!link || link.followsName || link.text.trim() === "") return undefined;
  return {
    from: link.from,
    to: link.to,
    text: link.text,
    was: doc.sliceString(link.from, link.to),
  };
}

/** True for a selection over more than one line: a link's text is one line, so there is nothing to link it with (#385). */
export const spansLines = (doc: Text, from: number, to: number): boolean =>
  from !== to && doc.lineAt(from).number !== doc.lineAt(to).number;

/** What is said for a selection over several lines. */
export const SPANS_LINES =
  "A link's words must be on one line. Select words on one line, or put the caret where the link goes.";

/**
 * The change that puts `markup` (a link the host's writer produced) where the person is: over the selection, else over
 * the link the caret is in (a changed link), else at the caret.
 */
export function linkChange(doc: Text, from: number, to: number, markup: string): TextChange {
  if (from !== to) return { from, to, insert: markup };
  const link = linkAt(doc, from);
  return link ? { ...link, insert: markup } : { from, to, insert: markup };
}

// ---- interlinear (gloss fences) ----

const PICKABLE = ["tx", "mb", "ge", "ps"] as const;
type Pickable = (typeof PICKABLE)[number];
const isPickable = (m: string): m is Pickable => (PICKABLE as readonly string[]).includes(m);

interface TierLine {
  marker: Pickable;
  /** Document offset of the line start and end. */
  from: number;
  to: number;
  /** Offset where the tier text starts (after the indent, `\mb-ta` and the pad). */
  textStart: number;
  text: string;
  parsed: GlossLine;
}

export interface GlossSite {
  /** The fence's indent (a gloss inside a list item). */
  indent: string;
  /** The word the caret is in, zero-based, and its text in the `\tx` tier. */
  k: number;
  word: string;
  txWords: string[];
  tx: TierLine;
  mb?: TierLine;
  ge?: TierLine;
  ps?: TierLine;
  /** A tag on an analysis-language tier (`\ft-en`), to reuse on lines the pick adds. */
  analysisTag?: string;
  /** The tier line the caret is in and how far into that word the caret is (UTF-16 units, clamped to the word). */
  caretMarker: Pickable;
  caretCol: number;
}

export type GlossFind = { site: GlossSite } | { problem: string };

const OPEN = /^(\s*)```\{\.gloss\b/;
const FENCE = /^\s*```/;

/** The gloss fence around `pos`, the tier line the caret is in and the word of it, or why there is none. */
export function glossSiteAt(doc: Text, pos: number): GlossFind {
  const at = doc.lineAt(pos);
  let open = -1;
  for (let n = at.number; n >= 1; n--) {
    const t = doc.line(n).text;
    if (OPEN.test(t)) {
      open = n;
      break;
    }
    if (FENCE.test(t)) break;
  }
  const none = {
    problem: "Put the caret on a \\tx, \\mb, \\ge or \\ps line of an interlinear gloss.",
  };
  if (open < 0 || open === at.number) return none;
  let close = -1;
  for (let n = open + 1; n <= doc.lines; n++)
    if (/^\s*```\s*$/.test(doc.line(n).text)) {
      close = n;
      break;
    }
  if (close < 0 || close < at.number) return none;
  const indent = OPEN.exec(doc.line(open).text)?.[1] ?? "";
  const tiers = new Map<Pickable, TierLine>();
  let analysisTag: string | undefined;
  for (let n = open + 1; n < close; n++) {
    const line = doc.line(n);
    const raw = line.text.startsWith(indent) ? line.text.slice(indent.length) : line.text;
    const parsed = parseTierLine(raw);
    if (parsed.marker === "ft" || parsed.marker === "lt" || parsed.marker === "nt")
      analysisTag ??= parsed.tag;
    if (!isPickable(parsed.marker) || tiers.has(parsed.marker)) continue;
    const head = `\\${parsed.marker}${parsed.tag !== undefined ? `-${parsed.tag}` : ""}`;
    const textStart =
      parsed.text === "" ? line.length : indent.length + head.length + (parsed.pad ?? " ").length;
    tiers.set(parsed.marker, {
      marker: parsed.marker,
      from: line.from,
      to: line.to,
      textStart,
      text: parsed.text,
      parsed,
    });
  }
  const here = [...tiers.values()].find((t) => t.from === at.from);
  if (!here) return none;
  const tx = tiers.get("tx");
  if (!tx) return { problem: "This gloss has no \\tx line to take the word from." };
  const spans = tierWordSpans(here.marker, here.text);
  const col = pos - here.from - here.textStart;
  let k = 0;
  spans.forEach((s, i) => {
    if (col >= s.start) k = i;
  });
  const caretSpan = spans[k];
  const caretCol = caretSpan
    ? Math.max(0, Math.min(col - caretSpan.start, caretSpan.end - caretSpan.start))
    : 0;
  const txWords = tierWordSpans("tx", tx.text).map((s) => tx.text.slice(s.start, s.end));
  const word = txWords[k];
  if (word === undefined) return { problem: "There is no word at the caret in the \\tx line." };
  const mb = tiers.get("mb");
  const ge = tiers.get("ge");
  const ps = tiers.get("ps");
  if (!mb !== !ge)
    return { problem: "This gloss has \\mb without \\ge, or the reverse. Fix that first." };
  if (ps && !mb) return { problem: "This gloss has \\ps without \\mb and \\ge. Fix that first." };
  for (const t of [mb, ge, ps]) {
    if (!t) continue;
    const n = glossWords(t.text).length;
    if (n !== txWords.length)
      return {
        problem: `\\${t.marker} has ${n} words and \\tx has ${txWords.length}. Align them first (the Problems panel names the line).`,
      };
  }
  return {
    site: {
      indent,
      k,
      word,
      txWords,
      tx,
      caretMarker: here.marker,
      caretCol,
      ...(mb ? { mb } : {}),
      ...(ge ? { ge } : {}),
      ...(ps ? { ps } : {}),
      ...(analysisTag !== undefined ? { analysisTag } : {}),
    },
  };
}

/** A tx word as a placeholder morpheme for a word nobody has picked yet: it must not split into more morphemes. */
const placeholder = (w: string) => w.replace(/[-=]+/g, ".");

/**
 * The changes that write the picked analysis into the word the caret is in: that word's span in `\mb`, `\ge` and (when
 * the fence has it) `\ps`, and when the fence has no `\mb` and `\ge` yet, those two lines after `\tx` with the other
 * words as placeholders (the word itself, and `?`), so the fence stays aligned. `tags` fill the tags of added lines.
 */
export function glossChanges(
  site: GlossSite,
  tiers: { mb: string; ge: string; ps: string },
  tags: { vernacular: string; analysis: string },
): TextChange[] {
  const out: TextChange[] = [];
  const word = (t: TierLine, text: string) => {
    const s = tierWordSpans(t.marker, t.text)[site.k];
    if (s)
      out.push({
        from: t.from + t.textStart + s.start,
        to: t.from + t.textStart + s.end,
        insert: text,
      });
  };
  if (site.mb && site.ge) {
    word(site.mb, tiers.mb);
    word(site.ge, tiers.ge);
    if (site.ps) word(site.ps, tiers.ps);
    return out;
  }
  const vtag = site.tx.parsed.tag ?? tags.vernacular;
  const atag = site.analysisTag ?? tags.analysis;
  const mb = site.txWords.map((w, j) => (j === site.k ? tiers.mb : placeholder(w)));
  const ge = site.txWords.map((_, j) => (j === site.k ? tiers.ge : "?"));
  const line = (marker: string, tag: string, words: string[]) =>
    `${site.indent}${writeTierLine({ marker, tag, text: words.join(" ") })}`;
  out.push({
    from: site.tx.to,
    to: site.tx.to,
    insert: `\n${line("mb", vtag, mb)}\n${line("ge", atag, ge)}`,
  });
  return out;
}

// ---- one morpheme's gloss (#372) ----

/** A tier word split at its `-` and `=` joiners: the morphemes (an empty piece is a joiner at an edge) and the joiners. */
const pieces = (word: string) => word.split(/([\s\-=]+)/);

export interface MorphemeSite {
  /** Zero-based morpheme of the word under the caret (the caret on a joiner belongs to the morpheme before it). */
  j: number;
  /** Its form in `\mb`, joiners at the edges removed. */
  form: string;
  /** Its gloss now in `\ge`. */
  gloss: string;
  /** The word's `\ge` span in the document. */
  geFrom: number;
  geTo: number;
}

export type MorphemeFind = { morpheme: MorphemeSite } | { problem: string };

/** The morphemes of a word that carry text, with their index in `pieces`. */
function morphemeIndexes(word: string): number[] {
  const out: number[] = [];
  pieces(word).forEach((p, i) => {
    if (i % 2 === 0 && p !== "") out.push(i);
  });
  return out;
}

/** The morpheme under the caret in a gloss's `\mb` or `\ge` word, with the gloss it has now. */
export function morphemeAt(site: GlossSite): MorphemeFind {
  const { mb, ge } = site;
  if (!mb || !ge)
    return {
      problem: "This gloss has no \\mb and \\ge line yet: pick the word's morphemes first.",
    };
  if (site.caretMarker !== "mb" && site.caretMarker !== "ge")
    return { problem: "Put the caret on a morpheme in the \\mb or \\ge line." };
  const mbSpan = tierWordSpans("mb", mb.text)[site.k];
  const geSpan = tierWordSpans("ge", ge.text)[site.k];
  if (!mbSpan || !geSpan) return { problem: "There is no word at the caret in \\mb and \\ge." };
  const mbWord = mb.text.slice(mbSpan.start, mbSpan.end);
  const geWord = ge.text.slice(geSpan.start, geSpan.end);
  const mbMorphs = morphemeIndexes(mbWord);
  const geMorphs = morphemeIndexes(geWord);
  if (mbMorphs.length !== geMorphs.length)
    return {
      problem: `The word has ${mbMorphs.length} morphemes in \\mb and ${geMorphs.length} in \\ge. Align them first.`,
    };
  // The caret's column is in the word it is on; the other tier's word has its own offsets, so go by the morpheme number.
  const caretWord = site.caretMarker === "mb" ? mbWord : geWord;
  const caretMorphs = site.caretMarker === "mb" ? mbMorphs : geMorphs;
  const parts = pieces(caretWord);
  let at = 0;
  let j = 0;
  parts.forEach((p, i) => {
    const start = at;
    at += p.length;
    if (!caretMorphs.includes(i)) return;
    const idx = caretMorphs.indexOf(i);
    if (site.caretCol >= start) j = idx;
  });
  const mbIndex = mbMorphs[j] as number;
  const geIndex = geMorphs[j] as number;
  return {
    morpheme: {
      j,
      form: pieces(mbWord)[mbIndex] as string,
      gloss: pieces(geWord)[geIndex] as string,
      geFrom: ge.from + ge.textStart + geSpan.start,
      geTo: ge.from + ge.textStart + geSpan.end,
    },
  };
}

/** The change that replaces the gloss of morpheme `j` in a `\ge` word, leaving its joiners and the other morphemes alone. */
export function morphemeGlossChange(doc: Text, m: MorphemeSite, gloss: string): TextChange {
  const parts = pieces(doc.sliceString(m.geFrom, m.geTo));
  const at = morphemeIndexes(doc.sliceString(m.geFrom, m.geTo))[m.j];
  if (at === undefined) throw new Error("the morpheme is gone");
  parts[at] = gloss;
  return { from: m.geFrom, to: m.geTo, insert: parts.join("") };
}

/**
 * A line saying what the pickers do where the caret is, for the toolbar (#374): empty when nothing applies. `keys` are the
 * names of the three picker keys on this platform (VS Code keybindings; see `pickerKeys`).
 */
export interface PickerKeys {
  link: string;
  morphemes: string;
  gloss: string;
  picture: string;
}
export function pickerHint(doc: Text, from: number, to: number, keys: PickerKeys): string {
  const at = doc.lineAt(from);
  if (/^\s*\\/.test(at.text)) {
    const found = glossSiteAt(doc, from);
    if (!("site" in found)) return "";
    const s = found.site;
    if (!s.mb || !s.ge)
      return `Press ${keys.morphemes} to pick the morphemes of ${s.word}; \\mb and \\ge are added for you.`;
    if (s.caretMarker === "mb" || s.caretMarker === "ge")
      return `${keys.gloss} picks another gloss for this morpheme; ${keys.morphemes} picks all of ${s.word}.`;
    return `Press ${keys.morphemes} to pick the morphemes of ${s.word}.`;
  }
  if (linkRefusal(doc, from)) return "";
  // A selection over several lines is refused in the note when a picker key is pressed, once: the hint says nothing.
  if (spansLines(doc, from, to)) return "";
  return linkSelection(doc, from, to)
    ? `Press ${keys.link} to link the selected words to a Guide section, text or entry.`
    : "";
}

/**
 * The picker keys: chords of VS Code keybindings (`package.json`), not Ctrl+Alt letters, because Ctrl+Alt is AltGr on
 * Windows and types letters on Tamil, Arabic and many European layouts. The page binds none of them, so VS Code gets them.
 */
export function pickerKeys(mac: boolean): PickerKeys {
  const m = mac ? "Cmd" : "Ctrl";
  const chord = (k: string) => `${m}+K ${m}+Shift+${k}`;
  return { link: chord("H"), morphemes: chord("M"), gloss: chord("E"), picture: chord("P") };
}

/** The key as `aria-keyshortcuts` names it (the chord's two strokes, written with a space between). */
export function ariaKeys(mac: boolean, letter: string): string {
  const m = mac ? "Meta" : "Control";
  return `${m}+K ${m}+Shift+${letter}`;
}
