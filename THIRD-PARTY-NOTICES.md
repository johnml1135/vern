# Third-party notices

The vern extension bundles or ships the components below. Each is MIT-licensed except saxes (ISC). The licence texts follow the list. The WASM grammars are shipped as files in `dist/grammars/`; the JavaScript libraries are bundled into `dist/extension.cjs` when the extension imports `@vern/extract`.

- web-tree-sitter 0.27.2 (the tree-sitter runtime, web-tree-sitter.wasm)
  Source: https://github.com/tree-sitter/tree-sitter
  Copyright (c) 2018 Max Brunsfeld
- tree-sitter-typescript and tree-sitter-javascript grammars (as built in @vscode/tree-sitter-wasm 0.3.1)
  Source: https://github.com/tree-sitter/tree-sitter-typescript, https://github.com/tree-sitter/tree-sitter-javascript
  Copyright (c) 2017 Max Brunsfeld (typescript); Copyright (c) 2014 Max Brunsfeld (javascript)
- tree-sitter-python grammar (as built in @vscode/tree-sitter-wasm 0.3.1)
  Source: https://github.com/tree-sitter/tree-sitter-python
  Copyright (c) 2016 Max Brunsfeld
- tree-sitter-c-sharp grammar (as built in @vscode/tree-sitter-wasm 0.3.1)
  Source: https://github.com/tree-sitter/tree-sitter-c-sharp
  Copyright (c) 2014-2023 Max Brunsfeld, Damien Guard, Amaan Qureshi, and contributors.
- tree-sitter-rust grammar (as built in @vscode/tree-sitter-wasm 0.3.1)
  Source: https://github.com/tree-sitter/tree-sitter-rust
  Copyright (c) 2017 Maxim Sokolov
- @vscode/tree-sitter-wasm 0.3.1 (the build of the grammars above)
  Source: https://github.com/microsoft/vscode-tree-sitter-wasm
  Copyright (c) Microsoft Corporation.
- jsonc-parser 3.3.1
  Source: https://github.com/microsoft/node-jsonc-parser
  Copyright (c) Microsoft
- mdast-util-from-markdown 2.1.0, mdast-util-gfm-table 2.0.1, micromark-extension-gfm-table 2.1.2, decode-named-character-reference 1.3.0
  Source: https://github.com/syntax-tree/mdast-util-from-markdown and the other repositories under github.com/syntax-tree, github.com/micromark and github.com/wooorm
  Copyright (c) Titus Wormer <tituswormer@gmail.com>
- USFM marker definitions: `markers-3.1.json` from paranext/usfm-tools, vendored in `packages/extract/vendor/usfm-tools/` (commit e33ce54d1d66564898369c0a250108894bcf060f); `usfm-markers.generated.ts` is generated from it
  Source: https://github.com/paranext/usfm-tools
  Copyright (c) 2025 SIL Global and United Bible Societies.
- saxes 6.0.0
  Source: https://github.com/lddubeau/saxes
  Copyright (c) Louis-Dominique Dubeau (ISC)

## MIT License

Applies to every component above except saxes, each with its own copyright line listed above.

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

## ISC License (saxes)

Permission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby granted, provided that the above copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
