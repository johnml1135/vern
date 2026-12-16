// The fwmd constructs a plain CommonMark parser lacks, as a @lezer/markdown extension:
// bracketed spans `[x]{.v}`, an attribute block after a link or image, fenced divs `::: {...}`, and front matter.

import {
  defineLanguageFacet,
  Language,
  LanguageSupport,
  languageDataProp,
} from "@codemirror/language";
import { Prec } from "@codemirror/state";
import { keymap } from "@codemirror/view";
import {
  type BlockContext,
  type Element,
  type Line,
  type MarkdownConfig,
  parser as markdownParser,
  Table,
} from "@lezer/markdown";
import { scanAttributes } from "@vern/fwmd";
import { continueList } from "./list-keymap.ts";

const OPEN_BRACKET = 91;
const OPEN_BRACE = 123;
const BACKSLASH = 92;

/** `::: {attrs}` opens a div, a bare `:::` closes one. Colons only: three or more. */
const DIV_FENCE = /^:{3,}[ \t]*(\{.*\})?[ \t]*$/;
/** A YAML key at the start of a line: what makes a `---` line the front matter and not a rule. */
const YAML_KEY = /^[A-Za-z_][\w-]*:/;

function parseFrontMatterBlock(cx: BlockContext, line: Line): boolean {
  if (!/^---[ \t]*$/.test(line.text)) return false;
  const next = cx.peekLine();
  // Every record of a whole-Guide export opens with `fwmd:`; a lone first line may be any YAML key.
  if (!(cx.lineStart === 0 ? YAML_KEY.test(next) : /^fwmd:/.test(next))) return false;
  const from = cx.lineStart;
  const mark = cx.elt("FrontMatterMark", from, from + 3);
  const children = [mark];
  let to = from + line.text.length;
  while (cx.nextLine()) {
    const end = cx.lineStart + line.text.length;
    to = end;
    if (/^(---|\.\.\.)[ \t]*$/.test(line.text)) {
      children.push(cx.elt("FrontMatterMark", cx.lineStart, end));
      cx.nextLine();
      break;
    }
  }
  cx.addElement(cx.elt("FrontMatter", from, to, children));
  return true;
}

type Elt = (name: string, from: number, to: number) => Element;

/**
 * The parts of an attribute block the editor reads, as nodes: `lang=` and `dir=` values (AttrLang, AttrDir), and the
 * `.v` and `.a` classes (VernacularClass, AnalysisClass) that stand for the Guide's vernacular and analysis languages.
 * `base` is the document offset of `attrs[0]`.
 */
function attrParts(elt: Elt, attrs: string, base: number): Element[] {
  const out: Element[] = [];
  for (const it of scanAttributes(attrs, 0, attrs.length).items) {
    if (it.kind === "class" && (it.name === "v" || it.name === "a")) {
      out.push(
        elt(it.name === "v" ? "VernacularClass" : "AnalysisClass", base + it.start, base + it.end),
      );
      continue;
    }
    if (it.kind !== "pair" || (it.name !== "lang" && it.name !== "dir")) continue;
    const raw = attrs.slice(it.start, it.end);
    const eq = raw.indexOf("=");
    const value = /^\s*(["']?)(.*?)\1\s*$/s.exec(raw.slice(eq + 1))?.[2] ?? "";
    if (value === "") continue;
    const from = base + it.start + raw.indexOf(value, eq + 1);
    out.push(elt(it.name === "lang" ? "AttrLang" : "AttrDir", from, from + value.length));
  }
  return out;
}

/** An opening fence of a gloss: ``` or ~~~ and an attribute block holding the `.gloss` class. */
const GLOSS_FENCE = /^(`{3,}|~{3,})[ \t]*(\{[^}]*\.gloss[\s}].*)$/;
/** A tier line: the marker `\tx`, an optional `-tag`, then the text. */
const TIER_LINE = /^(\\[A-Za-z]{2})(?:-(\S*))?([ \t]+)(.*)$/;

/**
 * A gloss fence (FWMD R-L2: `{.gloss}` in a code fence) with its tiers: each line `\tx-seh text` is a GlossTier of a
 * TierMarker, a TierTag (the language after the hyphen) and the TierText. Same fence rules as CommonMark's code fence.
 */
function parseGlossFence(cx: BlockContext, line: Line): boolean {
  const open = GLOSS_FENCE.exec(line.text.slice(line.pos));
  if (!open || line.indent - line.baseIndent >= 4) return false;
  const fence = open[1] ?? "```";
  const from = cx.lineStart + line.pos;
  const infoAt =
    cx.lineStart +
    line.pos +
    fence.length +
    (/^[ \t]*/.exec(line.text.slice(line.pos + fence.length))?.[0].length ?? 0);
  const info = open[2] ?? "";
  const children = [
    cx.elt("CodeMark", from, from + fence.length),
    cx.elt("CodeInfo", infoAt, infoAt + info.trimEnd().length),
  ];
  let to = cx.lineStart + line.text.length;
  while (cx.nextLine() && (line as Line & { depth: number }).depth >= cx.depth) {
    for (const m of line.markers) children.push(m);
    const rest = line.text.slice(line.pos);
    to = cx.lineStart + line.text.length;
    const close = new RegExp(`^${fence[0] === "`" ? "`" : "~"}{${fence.length},}[ \\t]*$`);
    if (close.test(rest) && line.indent - line.baseIndent < 4) {
      children.push(cx.elt("CodeMark", cx.lineStart + line.pos, to));
      cx.nextLine();
      break;
    }
    const t = TIER_LINE.exec(rest);
    if (!t) continue;
    const at = cx.lineStart + line.pos;
    const marker = t[1] ?? "";
    const parts = [cx.elt("TierMarker", at, at + marker.length)];
    if (t[2])
      parts.push(cx.elt("TierTag", at + marker.length + 1, at + marker.length + 1 + t[2].length));
    const textAt = at + marker.length + (t[2] ? t[2].length + 1 : 0) + (t[3] ?? "").length;
    if (textAt < at + rest.length) parts.push(cx.elt("TierText", textAt, at + rest.length));
    children.push(cx.elt("GlossTier", at, at + rest.length, parts));
  }
  cx.addElement(cx.elt("GlossFence", from, to, children));
  return true;
}

export const fwmdExtension: MarkdownConfig = {
  defineNodes: [
    { name: "FrontMatter", block: true },
    "FrontMatterMark",
    { name: "DivFence", block: true },
    "DivMark",
    "DivAttributes",
    "AttrLang",
    "AttrDir",
    "VernacularClass",
    "AnalysisClass",
    { name: "GlossFence", block: true },
    "GlossTier",
    "TierMarker",
    "TierTag",
    "TierText",
    "BracketedSpan",
    "SpanMark",
    "Attributes",
  ],
  parseBlock: [
    {
      name: "GlossFence",
      parse: parseGlossFence,
      before: "FencedCode",
    },
    {
      name: "FrontMatter",
      parse: parseFrontMatterBlock,
      before: "HorizontalRule",
    },
    {
      name: "DivFence",
      parse(cx, line) {
        const m = DIV_FENCE.exec(line.text);
        if (!m) return false;
        const from = cx.lineStart + line.pos;
        const marks = /^:+/.exec(line.text)?.[0].length ?? 3;
        const children = [cx.elt("DivMark", from, cx.lineStart + marks)];
        const brace = line.text.indexOf("{");
        if (brace >= 0) {
          const end = line.text.trimEnd().length;
          children.push(
            cx.elt(
              "DivAttributes",
              cx.lineStart + brace,
              cx.lineStart + end,
              attrParts(
                (n, f, t) => cx.elt(n, f, t),
                line.text.slice(brace, end),
                cx.lineStart + brace,
              ),
            ),
          );
        }
        cx.nextLine();
        cx.addElement(cx.elt("DivFence", from, cx.prevLineEnd(), children));
        return true;
      },
      // A closing `:::` ends the paragraph it follows without a blank line (labelled interlinear lines).
      endLeaf: (_cx, line) => DIV_FENCE.test(line.text),
    },
  ],
  parseInline: [
    {
      name: "BracketedSpan",
      before: "Link",
      parse(cx, next, pos) {
        if (next !== OPEN_BRACKET || cx.char(pos - 1) === 33) return -1;
        const text = cx.text;
        const at = pos - cx.offset;
        let depth = 0;
        let close = -1;
        for (let i = at; i < text.length; i++) {
          const c = text.charCodeAt(i);
          if (c === BACKSLASH) i++;
          else if (c === OPEN_BRACKET) depth++;
          else if (c === 93 && --depth === 0) {
            close = i;
            break;
          }
        }
        if (close < 0 || text.charCodeAt(close + 1) !== OPEN_BRACE) return -1;
        const block = scanAttributes(text, close + 1, text.length);
        if (!block.closed) return -1;
        const abs = (i: number) => cx.offset + i;
        return cx.addElement(
          cx.elt("BracketedSpan", abs(at), abs(block.end), [
            cx.elt("SpanMark", abs(at), abs(at + 1)),
            cx.elt("SpanMark", abs(close), abs(close + 1)),
            cx.elt(
              "Attributes",
              abs(close + 1),
              abs(block.end),
              attrParts(
                (n, f, t) => cx.elt(n, f, t),
                text.slice(close + 1, block.end),
                abs(close + 1),
              ),
            ),
          ]),
        );
      },
    },
    {
      name: "Attributes",
      after: "Link",
      parse(cx, next, pos) {
        // `{...}` right after a link, image or span; elsewhere braces are text.
        if (next !== OPEN_BRACE) return -1;
        const before = cx.char(pos - 1);
        if (before !== 41 && before !== 93) return -1;
        const text = cx.text;
        const at = pos - cx.offset;
        const block = scanAttributes(text, at, text.length);
        if (!block.closed) return -1;
        return cx.addElement(
          cx.elt(
            "Attributes",
            pos,
            cx.offset + block.end,
            attrParts((n, f, t) => cx.elt(n, f, t), text.slice(at, block.end), pos),
          ),
        );
      },
    },
  ],
};

const languageData = defineLanguageFacet({
  commentTokens: { block: { open: "<!--", close: "-->" } },
});

/**
 * The parser: CommonMark, pipe tables and the fwmd constructs. Built from @lezer/markdown directly, not through
 * @codemirror/lang-markdown, which would bundle the HTML, CSS and JavaScript grammars for fenced code (about 138 KB
 * of a Guide editor that shows a code fence as a card or as text).
 */
const parser = markdownParser.configure([
  Table,
  fwmdExtension,
  { props: [languageDataProp.add({ Document: languageData })] },
]);

const language = new Language(languageData, parser, [], "fwmd");

/** The CodeMirror language, with Enter continuing a list or quote. */
export const fwmdMarkdown = () =>
  new LanguageSupport(language, [Prec.high(keymap.of([{ key: "Enter", run: continueList }]))]);
