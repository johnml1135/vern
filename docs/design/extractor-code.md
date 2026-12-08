# Code strings and comments extractor (#24)

`createCodeExtractors(loader)` in `packages/extract/src/code.ts` returns one `Extractor` per language: TypeScript, JavaScript, Python, C# and Rust. It uses web-tree-sitter (WASM grammars from `@vscode/tree-sitter-wasm`, MIT; no native build). Queries only locate comment and string nodes, the way harper-comments (Automattic Harper, Apache-2.0) locates comments per language; decoding is ours, so every offset is an exact UTF-16 position in the original file.

- Markup that counts in offsets: `//`, `///`, `//!`, `#`, `/* */`, the leading `*` of doc-block lines, indentation, quotes, string prefixes (`r`, `f`, `@`, `$`, `#"`), interpolations (`${}`, `{x}`), and escapes that decode to nothing (line continuations, `\N{..}`).
- Escapes that decode are checkpoints in the offset map (`\n`, `\u{1F600}`, `""` in C# verbatim, `{{` in f-strings).
- Adjacent standalone line comments of one marker kind are one span with "\n" between lines. C# `///` drops XML tags and decodes the five entities.
- Python docstrings (first statement of a module or block) are spans without the prose filter. Bytes strings and Rust `b""` are skipped.
- Directive comments are skipped only in their tool shape (`@ts-ignore`, `eslint-disable`, `/* global x */`, `noqa`, `type: ignore`, `#region`, `//# sourceMappingURL=`); "global state is shared" stays prose. Comments without a letter are skipped. Rust nested `/* */` markers are markup.
- Line breaks: CRLF decodes to "\n" in comments and strings alike.
- `extractWithDiagnostics` reports unterminated strings and comments, syntax-error regions and inputs over `MAX_CODE_LENGTH` (2,000,000 UTF-16 units, not parsed). `extract` returns only the spans until the `{spans, diagnostics}` contract (#53) lands.
- Strings must look like prose: see `code-prose.ts` (placeholders such as `{x}`, `%d`, `${x}` are markup; two letter words, or one word plus a placeholder or ellipsis, so "{} files" and "Loading..." pass; not a path or date pattern; at least 60% letters). Single-word labels are skipped on purpose; code-like strings with prose-shaped words (SQL, HTML, headers) are a known false positive.
- Not covered yet: JSX text, TSX (needs the tsx grammar), Markdown inside doc comments.

Loading: the `loader` returns bytes for `web-tree-sitter` and `tree-sitter-<lang>`. Tests read them from node_modules (`test/code-wasm.ts`). The extension build copies them to `dist/grammars` (`packages/vscode/build-grammars.mjs`, listed in `.vscodeignore`) and `loadCodeExtractors(extensionPath)` reads them there; `src/code-extractors.test.ts` bundles it with esbuild and runs the bundle against the copied files. The WASM adds 8.7 MB on disk and about 0.79 MB to the vsix.

Licences of the grammars and bundled libraries are in `THIRD-PARTY-NOTICES.md`, shipped as `dist/THIRD-PARTY-NOTICES.md`.
