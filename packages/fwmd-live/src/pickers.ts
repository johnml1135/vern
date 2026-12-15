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

/** The inline link on the caret's line that holds `pos` (edges count), with its attribute block. */
export function linkAt(doc: Text, pos: number): { from: number; to: number } | undefined {
  const line = doc.lineAt(pos);
  for (const m of line.text.matchAll(LINK)) {
    if (m[1] === "!") continue;
    const from = line.from + (m.index ?? 0);
    const to = from + m[0].length;
    if (pos >= from && pos <= to) return { from, to };
  }
  return undefined;
}

/** Why a link cannot be picked at `pos`, or undefined: a fence (a gloss tier, a query, code) takes no links. */
export function linkRefusal(doc: Text, pos: number): string | undefined {
  const at = doc.lineAt(pos);
  let open = FENCE.test(at.text);
  let inside = false;
  for (let n = at.number - 1; n >= 1; n--) if (FENCE.test(doc.line(n).text)) inside = !inside;
  open = open || inside;
  return open
    ? "A link cannot go inside a gloss line or a code block: put the caret in a paragraph."
    : undefined;
}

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
