# Third-party notices

The vern extension bundles or ships the components below. Each is MIT-licensed except saxes (ISC), entities (BSD-2-Clause) and the CLDR key layouts (Unicode licence, text at the end). The licence texts follow the list. The WASM grammars are shipped as files in `dist/grammars/`; the JavaScript libraries are bundled into `dist/extension.cjs` when the extension imports `@vern/extract`.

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
- markdown-it-fwmd 0.2.0 (the FWMD plugin that draws the Guide preview's text; MIT, from npm)
  Source: https://github.com/johnml1135/Fieldworks-Linguistic-Markdown (packages/markdown-it-fwmd)
  Copyright (c) 2026 John Lambert
- markdown-it 14.3.4, markdown-it-attrs 5.0.1, markdown-it-bracketed-spans 1.0.3, linkify-it 5.0.4, mdurl 2.1.0, uc.micro 2.1.0, punycode.js 2.3.1
  Source: https://github.com/markdown-it/markdown-it and the repositories under github.com/markdown-it, github.com/arve0/markdown-it-attrs, github.com/mb21/markdown-it-bracketed-spans, github.com/mathiasbynens/punycode.js
  Copyright (c) 2014 Vitaly Puzrin, Alex Kocharin (markdown-it, linkify-it, mdurl); Copyright (c) Arve Seljebu (markdown-it-attrs); Copyright (c) 2018 Mauro Bieg (markdown-it-bracketed-spans); Copyright Mathias Bynens (uc.micro, punycode.js)
- entities 4.5.0, the copy markdown-it bundles (BSD-2-Clause; text below)
  Source: https://github.com/fb55/entities
  Copyright (c) Felix Böhm
- jsonc-parser 3.3.1
  Source: https://github.com/microsoft/node-jsonc-parser
  Copyright (c) Microsoft
- mdast-util-from-markdown 2.1.0, mdast-util-gfm-table 2.0.1, micromark-extension-gfm-table 2.1.2, decode-named-character-reference 1.3.0
  Source: https://github.com/syntax-tree/mdast-util-from-markdown and the other repositories under github.com/syntax-tree, github.com/micromark and github.com/wooorm
  Copyright (c) Titus Wormer <tituswormer@gmail.com>
- USFM marker definitions: `markers-3.1.json` from paranext/usfm-tools, vendored in `packages/extract/vendor/usfm-tools/` (commit e33ce54d1d66564898369c0a250108894bcf060f); `usfm-markers.generated.ts` is generated from it
  Source: https://github.com/paranext/usfm-tools
  Copyright (c) 2025 SIL Global and United Bible Societies.
- @keymanapp/common-types 18.0.255 (reads a user's Keyman .kmx), with @keymanapp/keyman-version, @keymanapp/ldml-keyboard-constants and restructure 3.0.1
  Source: https://github.com/keymanapp/keyman (common/web/types), https://github.com/foliojs/restructure
  Copyright (c) SIL Global / Marc Durdin (Keyman); Copyright (c) Devon Govett (restructure)
- CodeMirror 6 (the live Guide editor's webview bundle): @codemirror/state 6.7.6, view 6.44.3, language 6.13.1, commands 6.11.2, search 6.7.3, lint 6.9.8 and collab 6.1.1, with the Lezer parser system (@lezer/common 1.5.7, markdown 1.8.3, highlight 1.2.5)
  Source: https://github.com/codemirror, https://github.com/lezer-parser
  Copyright (c) 2018-2021 Marijn Haverbeke and others
- yauzl 3.4.0 (reads a FieldWorks backup, a zip, entry by entry), with pend 1.2.0 and buffer-crc32 0.2.13
  Source: https://github.com/thejoshwolfe/yauzl, https://github.com/andrewrk/node-pend, https://github.com/brianloveswords/buffer-crc32
  Copyright (c) 2014 Josh Wolfe; Copyright (c) 2014 Andrew Kelley; Copyright (c) 2013 Brian J. Brennan
- saxes 6.0.0
  Source: https://github.com/lddubeau/saxes
  Copyright (c) Louis-Dominique Dubeau (ISC)

## PanGloss (the bundled binary)

Each platform's vsix carries one pinned PanGloss executable in `dist/bin/` (the tag and sha256 are in `pangloss.pin.json`). PanGloss (https://github.com/sillsdev/PanGloss, Copyright (c) 2026 John Lambert) is MIT-licensed. Its `LICENSE` and its own `THIRD_PARTY_NOTICES.md` at the pinned tag ship unmodified, sha256-checked, in `dist/pangloss-notices/`. That file lists every Rust crate built into the executable with its licence, and holds the complete text of the licences that require it.

Two points it records matter for redistribution:

- Spellbook 0.4.2 (https://github.com/helix-editor/spellbook) is MPL-2.0 and linked in unmodified. Its complete source is at https://github.com/helix-editor/spellbook and https://crates.io/crates/spellbook/0.4.2; the MPL-2.0 text is in `dist/pangloss-notices/THIRD_PARTY_NOTICES.md`. The MPL covers Spellbook only, not PanGloss or vern.
- SQLite (public domain) and the Zstandard library (BSD-3-Clause option) are built into the binary from source.

## MIT License

Applies to every component above except saxes, each with its own copyright line listed above.

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

## ISC License (saxes)

Permission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby granted, provided that the above copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.

## BSD-2-Clause License (entities)

Copyright (c) Felix Böhm
All rights reserved.

Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met:

Redistributions of source code must retain the above copyright notice, this list of conditions and the following disclaimer.

Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following disclaimer in the documentation and/or other materials provided with the distribution.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

## Unicode License (CLDR keyboard layouts)

The key layouts bundled for spell suggestions (`packages/engine/src/keyboard/data/layouts.generated.json`) are generated from the Unicode CLDR release-42 `keyboards/windows` and `keyboards/osx` data (https://github.com/unicode-org/cldr, tag release-42, commit f800890ea86482c2eb5f73224897f4a8bc0b653a), copyright (c) Unicode, Inc. The licence text shipped with that tag, which applies to those data files:

UNICODE, INC. LICENSE AGREEMENT - DATA FILES AND SOFTWARE

See Terms of Use for definitions of Unicode Inc.'s
Data Files and Software.

NOTICE TO USER: Carefully read the following legal agreement.
BY DOWNLOADING, INSTALLING, COPYING OR OTHERWISE USING UNICODE INC.'S
DATA FILES ("DATA FILES"), AND/OR SOFTWARE ("SOFTWARE"),
YOU UNEQUIVOCALLY ACCEPT, AND AGREE TO BE BOUND BY, ALL OF THE
TERMS AND CONDITIONS OF THIS AGREEMENT.
IF YOU DO NOT AGREE, DO NOT DOWNLOAD, INSTALL, COPY, DISTRIBUTE OR USE
THE DATA FILES OR SOFTWARE.

COPYRIGHT AND PERMISSION NOTICE

Copyright © 1991-2022 Unicode, Inc. All rights reserved.
Distributed under the Terms of Use in https://www.unicode.org/copyright.html.

Permission is hereby granted, free of charge, to any person obtaining
a copy of the Unicode data files and any associated documentation
(the "Data Files") or Unicode software and any associated documentation
(the "Software") to deal in the Data Files or Software
without restriction, including without limitation the rights to use,
copy, modify, merge, publish, distribute, and/or sell copies of
the Data Files or Software, and to permit persons to whom the Data Files
or Software are furnished to do so, provided that either
(a) this copyright and permission notice appear with all copies
of the Data Files or Software, or
(b) this copyright and permission notice appear in associated
Documentation.

THE DATA FILES AND SOFTWARE ARE PROVIDED "AS IS", WITHOUT WARRANTY OF
ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
NONINFRINGEMENT OF THIRD PARTY RIGHTS.
IN NO EVENT SHALL THE COPYRIGHT HOLDER OR HOLDERS INCLUDED IN THIS
NOTICE BE LIABLE FOR ANY CLAIM, OR ANY SPECIAL INDIRECT OR CONSEQUENTIAL
DAMAGES, OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE,
DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER
TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR
PERFORMANCE OF THE DATA FILES OR SOFTWARE.

Except as contained in this notice, the name of a copyright holder
shall not be used in advertising or otherwise to promote the sale,
use or other dealings in these Data Files or Software without prior
written authorization of the copyright holder.

## Spelling dictionaries (downloaded, not shipped)

The VSIX contains no Hunspell dictionary. "Vern: Download spelling dictionary..." fetches one from the pinned list in `packages/engine/src/spell/data/dictionaries.json` (wooorm/dictionaries releases on npm), shows its licence (GPL, LGPL, MPL, MIT or similar, per dictionary) and asks first, then verifies the pinned sha256 before keeping it in the extension's global storage.
