import { Language, Parser, Query, type Node as SyntaxNode } from "web-tree-sitter";
import { type CommentFamily, commentGroups } from "./code-comments.ts";
import { looksLikeProse } from "./code-prose.ts";
import { type StringKind, type StringNode, stringUnits } from "./code-strings.ts";
import { spanFromUnits, type Unit } from "./offset-map.ts";
import type { Extractor, Span } from "./types.ts";

/**
 * Code strings and comments through web-tree-sitter (WASM grammars, no native build). Queries only
 * locate comment and string nodes, the way harper-comments (Automattic Harper, Apache-2.0) locates
 * comments with tree-sitter per language; decoding is ours, so offsets are exact UTF-16 positions
 * in the original file. Comment markers, quotes, prefixes and escapes are markup that still count.
 */
export type CodeLanguage = "typescript" | "javascript" | "python" | "csharp" | "rust";
export const CODE_LANGUAGES: readonly CodeLanguage[] = [
  "typescript",
  "javascript",
  "python",
  "csharp",
  "rust",
];

/** Reads a grammar or runtime file as bytes: `web-tree-sitter` or `tree-sitter-<name>` (see {@link grammarFile}). */
export type WasmLoader = (file: string) => Promise<Uint8Array>;

/** `.wasm` file name (without extension) holding the grammar for a language. */
export function grammarFile(lang: CodeLanguage): string {
  return lang === "csharp" ? "tree-sitter-c-sharp" : `tree-sitter-${lang}`;
}
export const RUNTIME_FILE = "web-tree-sitter";

interface Syntax {
  comments: string;
  strings: string;
  /** Node types whose range is substituted code inside a string. */
  interpolations: string[];
  /** Python docstrings: first statement of a module or block. */
  docstrings?: string;
  family: CommentFamily;
  kind: StringKind;
  xmlDoc: boolean;
  fileKinds: string[];
}

const SYNTAX: Record<CodeLanguage, Syntax> = {
  typescript: {
    comments: "(comment) @c",
    strings: "[(string) (template_string)] @s",
    interpolations: ["template_substitution"],
    family: "c",
    kind: "js",
    xmlDoc: false,
    fileKinds: ["typescript"],
  },
  javascript: {
    comments: "(comment) @c",
    strings: "[(string) (template_string)] @s",
    interpolations: ["template_substitution"],
    family: "c",
    kind: "js",
    xmlDoc: false,
    fileKinds: ["javascript"],
  },
  python: {
    comments: "(comment) @c",
    strings: "(string) @s",
    interpolations: ["interpolation"],
    docstrings:
      "[(module . (expression_statement (string) @d)) (block . (expression_statement (string) @d))]",
    family: "hash",
    kind: "py",
    xmlDoc: false,
    fileKinds: ["python"],
  },
  csharp: {
    comments: "(comment) @c",
    strings:
      "[(string_literal) (verbatim_string_literal) (raw_string_literal) (interpolated_string_expression)] @s",
    interpolations: ["interpolation"],
    family: "c",
    kind: "cs",
    xmlDoc: true,
    fileKinds: ["csharp"],
  },
  rust: {
    comments: "[(line_comment) (block_comment)] @c",
    strings: "[(string_literal) (raw_string_literal)] @s",
    interpolations: [],
    family: "c",
    kind: "rust",
    xmlDoc: false,
    fileKinds: ["rust"],
  },
};

let runtimeReady: Promise<void> | undefined;

function ensureRuntime(load: WasmLoader): Promise<void> {
  runtimeReady ??= load(RUNTIME_FILE).then((wasmBinary) => Parser.init({ wasmBinary }));
  return runtimeReady;
}

function createOne(lang: CodeLanguage, language: Language): Extractor {
  const syn = SYNTAX[lang];
  const parser = new Parser();
  parser.setLanguage(language);
  const commentQuery = new Query(language, syn.comments);
  const stringQuery = new Query(language, syn.strings);
  const docQuery = syn.docstrings ? new Query(language, syn.docstrings) : undefined;

  return {
    id: `code-${lang}`,
    kinds: syn.fileKinds,
    extract(raw: string): Span[] {
      const tree = parser.parse(raw);
      if (!tree) return [];
      try {
        const root = tree.rootNode;
        const spans: Span[] = [];
        const add = (units: Unit[]) => {
          if (units.length > 0) spans.push(spanFromUnits(units));
        };

        const docs = new Set<number>();
        const docNodes: SyntaxNode[] = [];
        for (const c of docQuery?.captures(root) ?? []) {
          if (!docs.has(c.node.startIndex)) {
            docs.add(c.node.startIndex);
            docNodes.push(c.node);
          }
        }

        const comments = commentQuery
          .captures(root)
          .map((c) => ({ start: c.node.startIndex, end: c.node.endIndex }))
          .sort((a, b) => a.start - b.start);
        for (const g of commentGroups(raw, comments, syn.family, syn.xmlDoc)) add(g);

        // Strings: outermost nodes only (an f-string's nested strings are inside an interpolation).
        const nodes = [...stringQuery.captures(root).map((c) => c.node), ...docNodes]
          .filter((n, i, all) => all.findIndex((m) => m.startIndex === n.startIndex) === i)
          .sort((a, b) => a.startIndex - b.startIndex);
        let covered = 0;
        for (const n of nodes) {
          if (n.startIndex < covered) continue;
          covered = n.endIndex;
          const sn: StringNode = {
            start: n.startIndex,
            end: n.endIndex,
            skips: outermost(n.descendantsOfType(syn.interpolations)),
            docstring: docs.has(n.startIndex),
          };
          const units = stringUnits(raw, sn, syn.kind);
          if (!units) continue;
          const text = units.map((u) => u.text).join("");
          if (sn.docstring ? /\p{L}/u.test(text) : looksLikeProse(text)) add(units);
        }
        return spans.sort((a, b) => a.raw[0] - b.raw[0]);
      } finally {
        tree.delete();
      }
    },
  };
}

function outermost(nodes: SyntaxNode[]): [number, number][] {
  const out: [number, number][] = [];
  for (const n of [...nodes].sort((a, b) => a.startIndex - b.startIndex)) {
    const last = out[out.length - 1];
    if (!last || n.startIndex >= last[1]) out.push([n.startIndex, n.endIndex]);
  }
  return out;
}

/** Loads the runtime and grammars through `load` and returns one extractor per language. */
export async function createCodeExtractors(
  load: WasmLoader,
  languages: readonly CodeLanguage[] = CODE_LANGUAGES,
): Promise<Record<string, Extractor>> {
  await ensureRuntime(load);
  const out: Record<string, Extractor> = {};
  for (const lang of languages) {
    const language = await Language.load(await load(grammarFile(lang)));
    out[lang] = createOne(lang, language);
  }
  return out;
}
