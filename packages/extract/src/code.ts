import { Language, Parser, Query, type Node as SyntaxNode } from "web-tree-sitter";
import { type CommentFamily, commentGroups } from "./code-comments.ts";
import { looksLikeProse } from "./code-prose.ts";
import { type StringKind, type StringNode, stringUnits } from "./code-strings.ts";
import { stripHtmlTags } from "./code-units.ts";
import { spanFromUnits, type Unit } from "./offset-map.ts";
import type { Diagnostic, Extraction, Extractor, Span } from "./types.ts";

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
  if (!runtimeReady) {
    const p = load(RUNTIME_FILE).then((wasmBinary) => Parser.init({ wasmBinary }));
    // A failed load must not poison later calls (a transient read error, a second loader).
    p.catch(() => {
      if (runtimeReady === p) runtimeReady = undefined;
    });
    runtimeReady = p;
  }
  return runtimeReady;
}

/** Inputs above this many UTF-16 units are not parsed (minified bundles, generated code). */
export const MAX_CODE_LENGTH = 2_000_000;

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
    extract(raw: string): Extraction {
      const diagnostics: Diagnostic[] = [];
      if (raw.length > MAX_CODE_LENGTH) {
        diagnostics.push({
          severity: "warning",
          code: "code.too-large",
          message: `Not parsed: ${raw.length} characters is over the ${MAX_CODE_LENGTH} limit.`,
          raw: [0, raw.length],
        });
        return { spans: [], diagnostics };
      }
      const tree = parser.parse(raw);
      // Backstop: tree-sitter returns null only on cancellation or a missing language, never on bad source,
      // so no real input reaches this; it exists so a null can never mean a clean-looking file.
      if (!tree) {
        diagnostics.push({
          severity: "warning",
          code: "code.parse-failed",
          message:
            "Not parsed: the syntax parser returned no tree, so no comments or strings were checked.",
          raw: [0, raw.length],
        });
        return { spans: [], diagnostics };
      }
      try {
        const root = tree.rootNode;
        diagnostics.push(...errorDiagnostics(raw, root));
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
        const copts = {
          family: syn.family,
          xmlDoc: syn.xmlDoc,
          nested: lang === "rust",
          onUnterminated: (c: { start: number; end: number }) =>
            diagnostics.push({
              severity: "warning" as const,
              code: "code.unterminated-comment" as const,
              message: "Block comment has no closing */.",
              raw: [c.start, c.end],
            }),
        };
        for (const g of commentGroups(raw, comments, copts)) add(g);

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
          const decoded = stringUnits(raw, sn, syn.kind);
          if (!decoded) continue;
          const units = sn.docstring ? decoded.units : stripHtmlTags(decoded.units);
          if (!decoded.terminated) {
            diagnostics.push({
              severity: "warning",
              code: "code.unterminated-string",
              message: "String literal has no closing quote.",
              raw: [sn.start, sn.end],
            });
          }
          const text = units.map((u) => u.text).join("");
          if (sn.docstring ? /\p{L}/u.test(text) : looksLikeProse(text, sn.skips.length))
            add(units);
        }
        return { spans: spans.sort((a, b) => a.raw[0] - b.raw[0]), diagnostics };
      } finally {
        tree.delete();
      }
    },
  };
}

/** True when a quote opened in `text` is still open at its end (escapes honoured). */
function endsInsideString(text: string): boolean {
  let open: string | undefined;
  for (let i = 0; i < text.length; i++) {
    const c = text[i] as string;
    if (open) {
      if (c === "\\") i++;
      else if (c === open) open = undefined;
    } else if (c === '"' || c === "'" || c === "`") open = c;
  }
  return open !== undefined;
}

/**
 * Grammars recover from an unterminated string or comment as an ERROR node with no string node, so
 * the unterminated cases are found by looking at the error region itself.
 */
function errorDiagnostics(raw: string, root: SyntaxNode): Diagnostic[] {
  const out: Diagnostic[] = [];
  for (const [a, b] of outermost(root.descendantsOfType("ERROR"))) {
    let eol = raw.indexOf("\n", b);
    if (eol < 0) eol = raw.length;
    const text = raw.slice(a, eol);
    const range: [number, number] = [a, eol];
    if (/\/\*(?![\s\S]*\*\/)/.test(text)) {
      out.push({
        severity: "warning",
        code: "code.unterminated-comment",
        message: "Block comment has no closing */.",
        raw: range,
      });
    } else if (endsInsideString(text)) {
      out.push({
        severity: "warning",
        code: "code.unterminated-string",
        message: "String literal has no closing quote.",
        raw: range,
      });
    } else {
      out.push({
        severity: "info",
        code: "code.syntax-error",
        message: "Could not parse this region; comments and strings inside it may be missed.",
        raw: range,
      });
    }
  }
  return out;
}

function outermost(nodes: SyntaxNode[]): [number, number][] {
  const out: [number, number][] = [];
  for (const n of [...nodes].sort((a, b) => a.startIndex - b.startIndex)) {
    const last = out[out.length - 1];
    if (!last || n.startIndex >= last[1]) out.push([n.startIndex, n.endIndex]);
  }
  return out;
}

/** Extractors per language; a grammar is read and compiled only when its language is first asked for. */
export interface CodeExtractors {
  get(lang: CodeLanguage): Promise<Extractor>;
}

/** Nothing is loaded until `get`; each language is loaded once, and a failed load is retried next time. */
export function createCodeExtractors(load: WasmLoader): CodeExtractors {
  const loaded = new Map<CodeLanguage, Promise<Extractor>>();
  return {
    get(lang) {
      let p = loaded.get(lang);
      if (!p) {
        p = ensureRuntime(load)
          .then(() => load(grammarFile(lang)))
          .then((bytes) => Language.load(bytes))
          .then((language) => createOne(lang, language));
        loaded.set(lang, p);
        p.catch(() => {
          if (loaded.get(lang) === p) loaded.delete(lang);
        });
      }
      return p;
    },
  };
}
