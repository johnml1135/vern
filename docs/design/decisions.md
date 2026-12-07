# vern decisions, round 1 (2026-12-07)

Sources: docs/design research reports (analysis, spellcheck, search, guide, platform, motif-workflow). O = owner, L = lead.

## Owner decisions
- O1 Engine for v0 is the PanGloss CLI (`pangloss serve`, `screen`, `batch`). WASM comes later, behind the same engine interface.
- O2 vern only views FieldWorks data. Users draft Guide content in fwmd (`*.fw.md`) in the workspace, and none of it goes into FieldWorks.
- O3 Spell check: words the grammar can't parse are shown as **misspellings**. The checker is punctuation-aware and language-aware: other languages in the text are checked with Hunspell or similar, and it handles switching languages within a document. PanGloss use should feel multilingual.
- O4 "Add a word / add a root" is wanted as a separate scope. It adds an entry usable in several places, never changes the grammar or FieldWorks, and needs at least a class to group the entry.
- O5 Corpus from day one: both the project's FieldWorks Texts and wordforms (read-only) and workspace files (plain text, USFM, `.fw.md`).
- O6 Guide editor: a text editor plus live preview comes first; WYSIWYG comes later.
- O7 File the five PanGloss gaps upstream: a light analyses mode, the stdin-EOF bug, morph spans on serve parse, WS info, and a screen-queries schema.

## Lead decisions (taking the researchers' recommendation unless noted)
Analysis
- L1 Full detail (`traceDetails`) only for the cursor word, the selection (≤ 50 words) and hover. Whole documents get a plain parse until PanGloss upstream item 1 lands.
- L2 Entry cards read the `.fwdata` in TypeScript (a `ProjectIndex`, indexed by guid and invalidated on mtime). We do not wait for PanGloss.
- L3 Show every analysis as a tab. Guessed analyses are off by default, with a setting.
- L4 Fonts: use the project font from the LDML, fall back to a Noto/Charis stack, and bundle no fonts in v0. RTL comes from the LDML `characterOrder`.
- L5 When FieldWorks re-saves the project, show a "Reload" banner rather than restarting silently. Show the first analysis WS, with a dropdown for the rest. No Leipzig line: glosses go per morph.

Spell check (see also O3)
- L6 Resident `serve parse` is the source of truth. `screen` is used only for bulk passes (> 300 new types) and is disabled per grammar on refusal or > 90% undecided. Bulk sweeps share the batch parse index with search.
- L7 Force `--guess=false` and show a banner when the project guesses. Try the exact case, then lower case.
- L8 Ignore list lives in the workspace only. FieldWorks `SpellingStatus` is read-only input. No suggestions in v0; edit-distance suggestions verified by parse come later.
- L9 Tokenizer follows the LDML exemplar sets, with Motif's DefaultJoinsWords as the fallback.

Search
- L10 Full parse index (`batch --analyses --morph-spans`, disk cache per grammar hash), with the FST screen as an optional prefilter.
- L11 Vendor a subset of `motif.query.v2`, pinned to a Motif sha. The AST is evaluated in TS; `phon`/`env` nodes go to serve `match`. Text box with completion and presets; the builder comes later. Group by words, with a toggle to group by morpheme.

Guide
- L12 Read the Guide straight out of the `.fwdata`; Motif is not required. Own `fwmd-ts` parser on micromark, vendoring Motif's conformance fixtures at a pinned sha, with the Motif `fwmd` CLI as a test oracle.
- L13 Live blocks: render interlinear examples, and show query, claim and show blocks with their definition and saved table. Running queries comes later and reuses L11.
- L14 Drafts: per-part file layout compatible with Motif's export, a sidecar JSON for base hash and project, no vern-only syntax in the body. No footnotes.

Platform
- L15 Stack per platform.md: npm workspaces, Node 24, TS 7 (fall back to 6 if a tool breaks), Biome, esbuild, Vite, Vitest, @vscode/test-cli under xvfb, and Playwright on the browser harness. Screenshots are review artifacts, not a gate.
- L16 PanGloss is downloaded on first activation (releases are public), sha256-checked and cached in globalStorage, with a `vern.pangloss.path` override. vern's pin is ≥ Motif's pin and is bumped deliberately. Targets: Windows x64 and Linux x64; anything else shows "unsupported".
- L17 Copy the `.fwdata` (and its WritingSystemStore) to a cache on open, with a Refresh command, so vern never holds a file lock on the project.
- L18 Paratext 10 means reusable React components only, for now.
- L19 Motif's store is never read directly. Any Motif data goes through `motif ... --json`.

## Round 1b (after spellcheck-multilingual.md)
- L20 Spell checking is built on PanGloss `analyze-text` (LDML segmentation, per-language grammar packs plus Hunspell dictionary packs, spans, suggestions, language detection). It follows O3 ("PanGloss inherently multilingual"), so vern grows no second spell engine in TS. It is batch-only and experimental today: spike it first (speed, accuracy, schema version), then ask PanGloss for a serve op. nspell in TS is the fallback only if the spike fails.
- L21 Language per span comes only from declared sources: `ws=`/`.v`, FieldWorks run ws, then file level (front matter, per-file setting), then a folder map, then the project default. PanGloss detection may suggest a language but never decides.
- L22 Up to 2 resident `serve` processes, LRU, started lazily and stopped after 10 min idle (measured: swh 97 MB and 386 ms load; sme 369 MB and 3.96 s).
- L23 "Add a word/root" (O4) needs PanGloss serve to accept supplied entries (pg-lexicon is linked only into wasm and ffi today). Entries live in a workspace lexicon JSON and export later to Motif's HandAnalysisInput. Blocked on upstream; design only for now.
- L24 FieldWorks' `%APPDATA%\hunspell` files are user-added word lists, not dictionaries. Import them as ignore lists only. Hunspell dictionaries for national languages come from LibreOffice/wooorm packs, loaded through PanGloss.
- L20 (revised after the spike, research/analyze-text-spike.md): analyze-text is accurate (0 of 55 disagreements with serve) but too slow for live checking. With the en Hunspell pack it took 70 s for 2,005 tokens on a loaded host; it is file-only, whole-input, uncached, does no dedupe, and computes suggestions for every rejected word. v0 uses resident `serve parse` (retry lower-cased on SKIPPED) for vernacular words, plus nspell (MIT; wooorm dictionaries) for other languages, behind a `SpellEngine` interface. analyze-text stays as a conformance oracle and an on-demand "check whole file / detect language" command. The PanGloss ask is a serve `analyzeText` op with lazy suggestions, wordform dedupe and a case policy, so vern can switch back to PanGloss as the single multilingual engine (O3).
