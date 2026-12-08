# Code strings and comments extractor (#24)

`createCodeExtractors(loader)` in `packages/extract/src/code.ts` returns one `Extractor` per language: TypeScript, JavaScript, Python, C# and Rust. It uses web-tree-sitter (WASM grammars from `@vscode/tree-sitter-wasm`, MIT; no native build). Queries only locate comment and string nodes, the way harper-comments (Automattic Harper, Apache-2.0) locates comments per language; decoding is ours, so every offset is an exact UTF-16 position in the original file.

- Markup that counts in offsets: `//`, `///`, `//!`, `#`, `/* */`, the leading `*` of doc-block lines, indentation, quotes, string prefixes (`r`, `f`, `@`, `$`, `#"`), interpolations (`${}`, `{x}`), and escapes that decode to nothing (line continuations, `\N{..}`).
- Escapes that decode are checkpoints in the offset map (`\n`, `\u{1F600}`, `""` in C# verbatim, `{{` in f-strings).
- Adjacent standalone line comments of one marker kind are one span with "\n" between lines. C# `///` drops XML tags and decodes the five entities.
- Python docstrings (first statement of a module or block) are spans without the prose filter. Bytes strings and Rust `b""` are skipped.
- Directive comments (`@ts-*`, `eslint*`, `noqa`, `type:`, `#region`, ...) and comments without a letter are skipped.
- Strings must look like prose: see `code-prose.ts` (two or more letter words, internal whitespace, not a path or date pattern, at least 60% letters). Single-word labels are skipped on purpose; code-like strings with prose-shaped words are a known false positive.
- Not covered yet: JSX text, TSX (needs the tsx grammar), Markdown inside doc comments.

Loading: the `loader` returns bytes for `web-tree-sitter` and `tree-sitter-<lang>`. Tests read them from node_modules (`test/code-wasm.ts`). The extension build copies them to `dist/grammars` (`packages/vscode/build-grammars.mjs`, listed in `.vscodeignore`) and `loadCodeExtractors(extensionPath)` reads them there; `src/code-extractors.test.ts` bundles it with esbuild and runs the bundle against the copied files. The WASM adds 8.7 MB on disk and about 0.79 MB to the vsix.
