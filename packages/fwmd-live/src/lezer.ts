// The fwmd constructs a plain CommonMark parser lacks, as a @lezer/markdown extension (spike #237):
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

export const fwmdExtension: MarkdownConfig = {
  defineNodes: [
    { name: "FrontMatter", block: true },
    "FrontMatterMark",
    { name: "DivFence", block: true },
    "DivMark",
    "DivAttributes",
    "BracketedSpan",
    "SpanMark",
    "Attributes",
  ],
  parseBlock: [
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
        if (brace >= 0)
          children.push(
            cx.elt(
              "DivAttributes",
              cx.lineStart + brace,
              cx.lineStart + line.text.trimEnd().length,
            ),
          );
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
            cx.elt("Attributes", abs(close + 1), abs(block.end)),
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
        return cx.addElement(cx.elt("Attributes", pos, cx.offset + block.end));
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
