# Third-party notices

The vern extension bundles or ships the components below. Each is MIT-licensed except saxes (ISC), yaml (ISC), entities (BSD-2-Clause), smol-toml (BSD-3-Clause) and Unicode CLDR (Unicode License v3). The licence texts follow the list. The WASM grammars are shipped as files in `dist/grammars/`; the JavaScript libraries are bundled into `dist/extension.cjs` when the extension imports `@vern/extract` and `@vern/engine`.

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
- markdown-it 14.3.4 (finds where Markdown blocks start, `packages/extract/src/blocks/`, and is what FieldWorks Markdown's parser reads with), with linkify-it 5.0.4, mdurl 2.1.0, uc.micro 2.1.0, punycode.js 2.3.1 and entities 4.5.0 (BSD-2-Clause, text below)
  Source: https://github.com/markdown-it/markdown-it and the other repositories under github.com/markdown-it, github.com/mathiasbynens/punycode.js, github.com/fb55/entities
  Copyright (c) 2014 Vitaly Puzrin, Alex Kocharin (markdown-it, mdurl); Copyright (c) 2015 Vitaly Puzrin (linkify-it); Copyright Mathias Bynens (uc.micro, punycode.js); Copyright (c) Felix Böhm (entities)
- markdown-it-fwmd (FieldWorks Markdown's parser, its `runs` export, vendored in `packages/extract/vendor/markdown-it-fwmd/` at the commit in `fwmd.pin.json`)
  Source: https://github.com/johnml1135/Fieldworks-Markdown
  Copyright (c) 2026 John Lambert
- markdown-it-bracketed-spans 1.0.3 (inside the file above)
  Source: https://github.com/mb21/markdown-it-bracketed-spans
  Copyright (c) 2018 Mauro Bieg
- SIL langtags release 26503.1554 (the language to script table inside the file above)
  Source: https://github.com/silnrsi/langtags
  Copyright (c) 2019-2025 SIL International
- Unicode CLDR 48.0 (the language-region entries of the same table; Unicode License v3, text below)
  Source: https://cldr.unicode.org
  Copyright © 1991-2026 Unicode, Inc.
- @sillsdev/machine 3.0.3 (USFM tokenizer and stylesheet `usfm.sty` / `usfm_sb.sty` for block cutting and extraction in `packages/extract/src/usfm.ts` and `packages/extract/src/usfm-markers.ts`), with @sillsdev/scripture 2.1.0, fast-xml-parser 4.5.7 and mnemonist 0.39.8
  Source: https://github.com/sillsdev/machine.js, https://github.com/sillsdev/scripture, https://github.com/NaturalIntelligence/fast-xml-parser, https://github.com/Yomguithereal/mnemonist
  Copyright (c) 2019 SIL International (@sillsdev/machine); Copyright (c) SIL International (@sillsdev/scripture); Copyright (c) 2017 Amit Kumar Gupta (fast-xml-parser); Copyright (c) 2016 Guillaume Plique (mnemonist)
- fflate 0.8.4 (streaming and in-memory DEFLATE decompression for ZIP archives in `packages/engine/src/zip.ts` and `packages/vscode/src/backup.ts`)
  Source: https://github.com/101arrowz/fflate
  Copyright (c) 2026 Arjun Barrett
- yaml 2.9.1 (YAML front-matter parsing in `packages/extract/src/fwmd-file.ts` and `packages/engine/src/language/file.ts`; ISC, text below)
  Source: https://github.com/eemeli/yaml
  Copyright Eemeli Aro <eemeli@gmail.com>
- saxes 6.0.0
  Source: https://github.com/lddubeau/saxes
  Copyright (c) Louis-Dominique Dubeau (ISC)
- smol-toml 1.9.1 (reads a `pangloss-word-lists/v2` TOML file, `packages/engine/src/spell/wordlists.ts`; BSD-3-Clause, text below)
  Source: https://github.com/squirrelchat/smol-toml
  Copyright (c) Squirrel Chat et al., All rights reserved.

## PanGloss (the bundled binary)

Each platform's vsix carries one pinned PanGloss executable in `dist/bin/` (the tag and sha256 are in `pangloss.pin.json`). PanGloss (https://github.com/sillsdev/PanGloss, Copyright (c) 2026 John Lambert) is MIT-licensed. Its `LICENSE` and its own `THIRD_PARTY_NOTICES.md` at the pinned tag ship unmodified, sha256-checked, in `dist/pangloss-notices/`. That file lists every Rust crate built into the executable with its licence, and holds the complete text of the licences that require it.

Two points it records matter for redistribution:

- Spellbook 0.4.2 (https://github.com/helix-editor/spellbook) is MPL-2.0 and linked in unmodified. Its complete source is at https://github.com/helix-editor/spellbook and https://crates.io/crates/spellbook/0.4.2; the MPL-2.0 text is in `dist/pangloss-notices/THIRD_PARTY_NOTICES.md`. The MPL covers Spellbook only, not PanGloss or vern.
- SQLite (public domain) and the Zstandard library (BSD-3-Clause option) are built into the binary from source.

## MIT License

Applies to every component above except saxes, yaml, entities, smol-toml and Unicode CLDR, each with its own copyright line listed above.

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

## ISC License (saxes, yaml)

Permission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby granted, provided that the above copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.

## BSD-2-Clause License (entities)

Copyright (c) Felix Böhm
All rights reserved.

Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met:

Redistributions of source code must retain the above copyright notice, this list of conditions and the following disclaimer.

Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following disclaimer in the documentation and/or other materials provided with the distribution.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

## BSD-3-Clause License (smol-toml)

Copyright (c) Squirrel Chat et al., All rights reserved.

Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this list of conditions and the following disclaimer.
2. Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following disclaimer in the documentation and/or other materials provided with the distribution.
3. Neither the name of the copyright holder nor the names of its contributors may be used to endorse or promote products derived from this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

## Unicode License v3 (Unicode CLDR)

```text
UNICODE LICENSE V3

COPYRIGHT AND PERMISSION NOTICE

Copyright © 1991-2026 Unicode, Inc.

NOTICE TO USER: Carefully read the following legal agreement. BY
DOWNLOADING, INSTALLING, COPYING OR OTHERWISE USING DATA FILES, AND/OR
SOFTWARE, YOU UNEQUIVOCALLY ACCEPT, AND AGREE TO BE BOUND BY, ALL OF THE
TERMS AND CONDITIONS OF THIS AGREEMENT. IF YOU DO NOT AGREE, DO NOT
DOWNLOAD, INSTALL, COPY, DISTRIBUTE OR USE THE DATA FILES OR SOFTWARE.

Permission is hereby granted, free of charge, to any person obtaining a
copy of data files and any associated documentation (the "Data Files") or
software and any associated documentation (the "Software") to deal in the
Data Files or Software without restriction, including without limitation
the rights to use, copy, modify, merge, publish, distribute, and/or sell
copies of the Data Files or Software, and to permit persons to whom the
Data Files or Software are furnished to do so, provided that either (a)
this copyright and permission notice appear with all copies of the Data
Files or Software, or (b) this copyright and permission notice appear in
associated Documentation.

THE DATA FILES AND SOFTWARE ARE PROVIDED "AS IS", WITHOUT WARRANTY OF ANY
KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT OF
THIRD PARTY RIGHTS.

IN NO EVENT SHALL THE COPYRIGHT HOLDER OR HOLDERS INCLUDED IN THIS NOTICE
BE LIABLE FOR ANY CLAIM, OR ANY SPECIAL INDIRECT OR CONSEQUENTIAL DAMAGES,
OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS,
WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION,
ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THE DATA
FILES OR SOFTWARE.

Except as contained in this notice, the name of a copyright holder shall
not be used in advertising or otherwise to promote the sale, use or other
dealings in these Data Files or Software without prior written
authorization of the copyright holder.
```

## Spelling dictionaries (downloaded, not shipped)

The VSIX contains no Hunspell dictionary. "Vern: Download spelling dictionary..." fetches one from the pinned list in `packages/engine/src/spell/data/dictionaries.json` (wooorm/dictionaries releases on npm), shows its licence (GPL, LGPL, MPL, MIT or similar, per dictionary) and asks first, then verifies the pinned sha256 before keeping it in the extension's global storage.
