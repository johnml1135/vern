// FWMD L2: the gloss fence. Tier lines, alignment (R-L2-4), validity (R-L2-2, R-L2-5) and numbering (R-L2-7, R-L2-10).
// Ported from the rules of the FWMD spec and its markdown-it-fwmd checker; vern's model keeps each line as written.
import type { Block, FwmdDocument, GlossBlock, GlossLine } from "./model.ts";
import { isLangTag } from "./model.ts";

export const GLOSS_MARKERS = ["tx", "mb", "ge", "ps", "lt", "ft", "nt"] as const;
export type GlossMarker = (typeof GLOSS_MARKERS)[number];
const SINGLE = new Set(["tx", "mb", "ge", "ps"]);
const VERNACULAR = new Set(["tx", "mb"]);
const isSep = (c: string | undefined) => c === "-" || c === "=";

export const isGlossMarker = (m: string): m is GlossMarker =>
  (GLOSS_MARKERS as readonly string[]).includes(m);

/** Reads one non-blank line of a gloss fence. A line with no readable marker has marker "" and keeps its text whole. */
export function parseTierLine(raw: string): GlossLine {
  const m = /^\\([A-Za-z]{2})(.*)$/.exec(raw);
  if (!m) return { marker: "", text: raw };
  const rest = m[2] ?? "";
  const t = /^-(\S*)(\s+)(.*)$/.exec(rest);
  if (t)
    return { marker: m[1] ?? "", tag: t[1] ?? "", pad: t[2] ?? " ", text: (t[3] ?? "").trimEnd() };
  const b = /^(\s+)(.*)$/.exec(rest);
  if (b) return { marker: m[1] ?? "", pad: b[1] ?? " ", text: (b[2] ?? "").trimEnd() };
  if (rest === "") return { marker: m[1] ?? "", text: "" };
  if (/^-\S*$/.test(rest)) return { marker: m[1] ?? "", tag: rest.slice(1), text: "" };
  return { marker: "", text: raw };
}

/** The line as it is written; a line with no pad gets the tier column the examples use (text from column 9). */
export function writeTierLine(l: GlossLine): string {
  if (l.marker === "") return l.text;
  const head = `\\${l.marker}${l.tag !== undefined ? `-${l.tag}` : ""}`;
  if (l.text === "") return head;
  return `${head}${l.pad ?? " ".repeat(Math.max(2, 9 - head.length))}${l.text}`;
}

/** The ```` ```{.gloss #id} ```` opening line. */
export const glossOpen = (id: string | undefined): string => `\`\`\`{.gloss${id ? ` #${id}` : ""}}`;

/** The tag of a tier: its own, else the front matter's default for its type (R-L2-3). */
export function tierTag(
  l: GlossLine,
  defaults: { vernacular?: string; analysis?: string },
): string | undefined {
  if (l.tag !== undefined) return l.tag;
  return VERNACULAR.has(l.marker)
    ? defaults.vernacular || undefined
    : defaults.analysis || undefined;
}

function morphsOfToken(tok: string): string[] {
  const out: string[] = [];
  const n = tok.length;
  let i = 0;
  while (i < n) {
    while (i < n && isSep(tok[i])) i++;
    if (i >= n) break;
    const s = i;
    while (i < n && !isSep(tok[i])) i++;
    const e = i - 1;
    const from = s === 1 && isSep(tok[0]) ? 0 : s;
    const to = e < n - 1 && isSep(tok[e + 1]) ? e + 1 : e;
    out.push(tok.slice(from, to + 1));
  }
  return out;
}

/** R-L2-4: a line split into words, each a list of morphemes; `nda-pa-lit-a` and `nda- pa- lit -a` are one word of four. */
export function glossWords(text: string): string[][] {
  const words: string[][] = [];
  let cur: string[] | null = null;
  let prevJoin = false;
  for (const tok of text.split(/\s+/).filter(Boolean)) {
    const startsJoin = isSep(tok[0]);
    if (cur && !(prevJoin || startsJoin)) {
      words.push(cur);
      cur = null;
    }
    cur = cur ?? [];
    cur.push(...morphsOfToken(tok));
    prevJoin = isSep(tok[tok.length - 1]);
  }
  if (cur) words.push(cur);
  return words;
}

/**
 * Where each word of a tier line starts and ends (offsets into `text`), grouped as `glossWords` groups them: tokens
 * joined by a `-` or `=` at their edge are one word. `tx` and `ft` have no joining; see `tierWordSpans`.
 */
export function glossWordSpans(text: string): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = [];
  let cur: { start: number; end: number } | null = null;
  let prevJoin = false;
  for (const m of text.matchAll(/\S+/g)) {
    const tok = m[0];
    const start = m.index ?? 0;
    const startsJoin = isSep(tok[0]);
    if (cur && !(prevJoin || startsJoin)) {
      out.push(cur);
      cur = null;
    }
    cur = cur ? { start: cur.start, end: start + tok.length } : { start, end: start + tok.length };
    prevJoin = isSep(tok[tok.length - 1]);
  }
  if (cur) out.push(cur);
  return out;
}

/** The word spans of a tier line: `\tx` words are the whitespace-separated tokens, `\mb`, `\ge` and `\ps` use `glossWordSpans`. */
export function tierWordSpans(marker: string, text: string): { start: number; end: number }[] {
  if (marker === "tx")
    return [...text.matchAll(/\S+/g)].map((m) => ({
      start: m.index ?? 0,
      end: (m.index ?? 0) + m[0].length,
    }));
  return glossWordSpans(text);
}

export interface GlossMorph {
  mb: string;
  ge: string;
  ps?: string;
}
export interface GlossWord {
  text: string;
  morphs: GlossMorph[];
}
export interface GlossAlignment {
  words: GlossWord[];
}

/** Where in a line a problem is: the marker with its tag, the tag, the three characters of the marker, or the first token. */
export type GlossSpan = "marker" | "tag" | "mark" | "first" | "fence";
export interface GlossProblem {
  id: string;
  /** Index into `block.lines`; -1 for the fence's opening line. */
  line: number;
  span: GlossSpan;
  message: string;
  /** For `fwmd.ws.undeclared`: the host decides whether the tag is declared. */
  tag?: string;
}

/**
 * Reads a gloss block: its problems in the order FWMD reports them, and its alignment, which is null when the gloss
 * is structurally invalid (R-L2-5).
 */
export function analyseGloss(
  b: GlossBlock,
  defaults: { vernacular?: string; analysis?: string } = {},
): { problems: GlossProblem[]; alignment: GlossAlignment | null } {
  const problems: GlossProblem[] = [];
  const add = (id: string, line: number, span: GlossSpan, message: string, tag?: string) =>
    problems.push({ id, line, span, message, ...(tag !== undefined ? { tag } : {}) });
  const seen = new Set<string>();
  let ok = true;
  b.lines.forEach((l, i) => {
    if (l.marker === "") {
      add(
        "fwmd.gloss.bad-line",
        i,
        "first",
        "A gloss line starts with a tier marker such as \\tx-seh.",
      );
      ok = false;
      return;
    }
    if (!isGlossMarker(l.marker)) {
      add("fwmd.gloss.unknown-tier", i, "mark", `\\${l.marker} is not a tier marker.`);
      ok = false;
      return;
    }
    const kind = VERNACULAR.has(l.marker) ? "vernacular" : "analysis";
    if (l.tag !== undefined) {
      if (!isLangTag(l.tag))
        add("fwmd.lang.invalid-tag", i, "tag", `\`${l.tag}\` is not a BCP 47 language tag.`);
      else
        add(
          "fwmd.ws.undeclared",
          i,
          "tag",
          `\`${l.tag}\` is not declared under writing-systems.`,
          l.tag,
        );
    } else if (!defaults[kind]) {
      add(
        "fwmd.gloss.missing-lang",
        i,
        "mark",
        `\\${l.marker} has no language suffix and the front matter has no ${kind}.`,
      );
    }
    const key = SINGLE.has(l.marker)
      ? l.marker
      : `${l.marker}-${(l.tag ?? defaults[kind] ?? "").toLowerCase()}`;
    if (seen.has(key)) {
      add("fwmd.gloss.duplicate-tier", i, "marker", `\\${l.marker} appears twice.`);
      ok = false;
    }
    seen.add(key);
  });
  if (!ok) return { problems, alignment: null };
  const by = new Map<string, { l: GlossLine; i: number }>();
  b.lines.forEach((l, i) => {
    if (SINGLE.has(l.marker)) by.set(l.marker, { l, i });
  });
  const tx = by.get("tx");
  const mb = by.get("mb");
  const ge = by.get("ge");
  const ps = by.get("ps");
  if (!tx) {
    add("fwmd.gloss.missing-tx", -1, "fence", "A gloss needs a \\tx tier.");
    return { problems, alignment: null };
  }
  if (!mb !== !ge) {
    const o = (mb ?? ge) as { i: number };
    add("fwmd.gloss.missing-tier", o.i, "marker", "\\mb and \\ge go together.");
    return { problems, alignment: null };
  }
  const txwords = tx.l.text.split(/\s+/).filter(Boolean);
  if (ps && !mb) {
    add(
      "fwmd.gloss.missing-tier",
      ps.i,
      "marker",
      "\\ps needs \\mb and \\ge: it aligns to the morphemes.",
    );
    return { problems, alignment: null };
  }
  if (!mb || !ge)
    return { problems, alignment: { words: txwords.map((text) => ({ text, morphs: [] })) } };
  const mbw = glossWords(mb.l.text);
  const gew = glossWords(ge.l.text);
  const psw = ps ? glossWords(ps.l.text) : undefined;
  const mismatch = (tier: { i: number }, name: string, words: string[][]): boolean => {
    if (words.length !== mbw.length) {
      add(
        "fwmd.gloss.misaligned",
        tier.i,
        "marker",
        `${name} has ${words.length} words, \\mb has ${mbw.length}.`,
      );
      return true;
    }
    for (let k = 0; k < words.length; k++) {
      if ((words[k]?.length ?? 0) !== (mbw[k]?.length ?? 0)) {
        add(
          "fwmd.gloss.misaligned",
          tier.i,
          "marker",
          `Word ${k + 1}: ${name} has ${words[k]?.length ?? 0} morphemes, \\mb has ${mbw[k]?.length ?? 0}.`,
        );
        return true;
      }
    }
    return false;
  };
  if (mbw.length !== txwords.length) {
    add(
      "fwmd.gloss.misaligned",
      mb.i,
      "marker",
      `\\mb has ${mbw.length} words, \\tx has ${txwords.length}.`,
    );
    return { problems, alignment: null };
  }
  if (mismatch(ge, "\\ge", gew)) return { problems, alignment: null };
  if (psw && ps && mismatch(ps, "\\ps", psw)) return { problems, alignment: null };
  return {
    problems,
    alignment: {
      words: txwords.map((text, w) => ({
        text,
        morphs: (mbw[w] ?? []).map((m, k) => ({
          mb: m,
          ge: gew[w]?.[k] ?? "",
          ...(psw ? { ps: psw[w]?.[k] ?? "" } : {}),
        })),
      })),
    },
  };
}

/** The alignment of a gloss, or null when it is invalid. */
export const alignGloss = (b: GlossBlock): GlossAlignment | null => analyseGloss(b).alignment;

/** `a` to `z`, then `aa`, `ab` ... */
export function exampleLetter(k: number): string {
  let s = "";
  for (let n = k; n > 0; n = Math.floor((n - 1) / 26))
    s = String.fromCharCode(97 + ((n - 1) % 26)) + s;
  return s;
}

export interface ExampleNumbering {
  /** Id to label (`2`, `2b`) of every numbered gloss and group. */
  byId: Map<string, string>;
  /** The number of each top-level block (a gloss or an example); undefined for the rest and for an invalid one. */
  blocks: (string | undefined)[];
  /** For each top-level example, the letter of each child (undefined for a child with none). */
  members: (string | undefined)[][];
  /** The number of every gloss fence in a list item, by the block (undefined for an invalid one). */
  inItems: Map<GlossBlock, string | undefined>;
}

/** R-L2-7 and R-L2-10: numbers valid glosses outside a group from 1, groups too, and letters the valid members. */
export function numberExamples(doc: Pick<FwmdDocument, "blocks">): ExampleNumbering {
  const byId = new Map<string, string>();
  const blocks: (string | undefined)[] = [];
  const members: (string | undefined)[][] = [];
  const inItems = new Map<GlossBlock, string | undefined>();
  let n = 0;
  doc.blocks.forEach((b: Block, i) => {
    members[i] = [];
    if (b.kind === "list") {
      for (const it of b.items)
        for (const g of it.glosses ?? []) {
          const num = alignmentOrNull(g) ? String(++n) : undefined;
          inItems.set(g, num);
          if (num && g.id) byId.set(g.id, num);
        }
    } else if (b.kind === "gloss") {
      const num = alignmentOrNull(b) ? String(++n) : undefined;
      blocks[i] = num;
      if (num && b.id) byId.set(b.id, num);
    } else if (b.kind === "example") {
      const glosses = b.children.filter((c): c is GlossBlock => c.kind === "gloss");
      const valid = glosses.some((g) => alignmentOrNull(g));
      const num = valid ? String(++n) : undefined;
      blocks[i] = num;
      if (num && b.id) byId.set(b.id, num);
      let k = 0;
      members[i] = b.children.map((c) => {
        if (c.kind !== "gloss" || !alignmentOrNull(c)) return undefined;
        const letter = exampleLetter(++k);
        if (c.id && num) byId.set(c.id, `${num}${letter}`);
        return letter;
      });
    }
  });
  return { byId, blocks, members, inItems };
}

const alignmentOrNull = (b: GlossBlock) => analyseGloss(b).alignment;

/** The gloss blocks of a document in order, with where each is: top-level index and, in a group, the child's. */
export function glossBlocks(doc: Pick<FwmdDocument, "blocks">): {
  block: number;
  member?: number;
  /** For a gloss fence in a list item: the item's index and the fence's index in it. */
  item?: { item: number; gloss: number };
  gloss: GlossBlock;
}[] {
  const out: {
    block: number;
    member?: number;
    item?: { item: number; gloss: number };
    gloss: GlossBlock;
  }[] = [];
  doc.blocks.forEach((b, block) => {
    if (b.kind === "list")
      b.items.forEach((it, item) => {
        it.glosses?.forEach((gloss, g) => {
          out.push({ block, item: { item, gloss: g }, gloss });
        });
      });
    else if (b.kind === "gloss") out.push({ block, gloss: b });
    else if (b.kind === "example")
      b.children.forEach((c, member) => {
        if (c.kind === "gloss") out.push({ block, member, gloss: c });
      });
  });
  return out;
}
