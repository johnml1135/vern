# vern decisions, rounds 1-3 and the PanGloss grilling (2026-12-07)

Sources: docs/design research reports (analysis, spellcheck, search, guide, platform, motif-workflow). O = owner, L = lead.

## Owner decisions
- O1 Engine for v0 is the PanGloss CLI (`pangloss serve`, `screen`, `batch`). WASM comes later, behind the same engine interface.
- O2 vern only views FieldWorks data. Users edit Guide working copies in fwmd (`*.fw.md`) in the workspace, and none of it goes into FieldWorks.
- O3 Spell check: words the grammar can't parse are shown as **misspellings**. The checker is punctuation-aware and language-aware: other languages in the text are checked with Hunspell or similar, and it handles switching languages within a document. PanGloss use should feel multilingual.
- O4 "Add a word / add a root" is wanted as a separate scope. It adds an entry usable in several places, never changes the grammar or FieldWorks, and needs at least a class to group the entry.
- O5 Corpus from day one: both the project's FieldWorks Texts and wordforms (read-only) and workspace files (plain text, USFM, `.fw.md`).
- O6 Guide editor: a text editor plus live preview comes first; WYSIWYG comes later. (amended by L25: the live editor is a CodeMirror 6 custom editor, opt-in first; the text editor stays the default)
- O7 File the five PanGloss gaps upstream: a light analyses mode, the stdin-EOF bug, morph spans on serve parse, WS info, and a screen-queries schema.

## Lead decisions (taking the researchers' recommendation unless noted)

**Superseded or amended.** The owner's O-decisions below win over these lead (L) lines. Superseded lines are kept for history and marked inline.
- L7 case policy: now an explicit `casePolicy` in the PanGloss contract that follows the span's language (O28, O9). The `--guess=false` part stands.
- L8 "no suggestions in v0": amended. Hunspell suggestions for national languages ship in the demo (O34); vernacular suggestions are bounded edit-distance-1 candidates verified by parse (O35). The workspace-only ignore list stands (O17).
- L9 tokenizer from LDML exemplars: superseded. PanGloss owns segmentation (O15); hosts supply decoded text spans.
- L16 download the pinned binary, Windows and Linux x64 only: amended. Valid for native desktop only; the web uses WASM packs (O22, O46, O52) and Paratext 10 uses `createProcess` (O23, O33).
- L18 Paratext = React components only: amended by O23 and O33 (native via `createProcess` first). (amended by O23, O33)
- L20 (first and revised entries): superseded by O8. Hunspell lives inside PanGloss through Spellbook packs, and there is no nspell anywhere.
- L21 single declared language per span: amended by O11 (a language set), O18 and O24-O25 (priority order, per-sentence detection among declared languages).
- L24 hunspell dictionaries and word lists: amended. National dictionaries load through PanGloss (O8), and imported word lists become accepted words in `.pangloss/word-lists.<lang>.toml` (O17, amended by PanGloss's `pangloss-word-lists/v2`, #448).

Analysis
- L1 Full detail (`traceDetails`) only for the cursor word, the selection (≤ 50 words) and hover. Whole documents get a plain parse until PanGloss upstream item 1 lands.
- L2 Entry cards read the `.fwdata` in TypeScript (a `ProjectIndex`, indexed by guid and invalidated on mtime). We do not wait for PanGloss.
- L3 Show every analysis as a tab. Guessed analyses are off by default, with a setting.
- L4 Fonts: use the project font from the LDML, fall back to a Noto/Charis stack, and bundle no fonts in v0. RTL comes from the LDML `characterOrder`.
- L5 When FieldWorks re-saves the project, show a "Reload" banner rather than restarting silently. Show the first analysis WS, with a dropdown for the rest. No Leipzig line: glosses go per morph.

Spell check (see also O3)
- L6 Resident `serve parse` is the source of truth. `screen` is used only for bulk passes (> 300 new types) and is disabled per grammar on refusal or > 90% undecided. Bulk sweeps share the batch parse index with search.
- L7 Force `--guess=false` and show a banner when the project guesses. Try the exact case, then lower case. (superseded in part by O28, O9)
- L8 Ignore list lives in the workspace only. FieldWorks `SpellingStatus` is read-only input. No suggestions in v0; edit-distance suggestions verified by parse come later. (amended by O34, O35)
- L9 Tokenizer follows the LDML exemplar sets, with Motif's DefaultJoinsWords as the fallback. (superseded by O15)

Search
- L10 Full parse index (`batch --analyses --morph-spans`, disk cache per grammar hash), with the FST screen as an optional prefilter.
- L11 Vendor a subset of `motif.query.v2`, pinned to a Motif sha. The AST is evaluated in TS; `phon`/`env` nodes go to serve `match`. Text box with completion and presets; the builder comes later. Group by words, with a toggle to group by morpheme.

Guide
- L12 Read the Guide straight out of the `.fwdata`; Motif is not required. Own `fwmd-ts` parser on micromark, vendoring Motif's conformance fixtures at a pinned sha, with the Motif `fwmd` CLI as a test oracle.
- L13 Live blocks: render interlinear examples, and show query, claim and show blocks with their definition and saved table. Running queries comes later and reuses L11.
- L14 Guide working copies: per-part file layout compatible with Motif's export, a sidecar JSON for base hash and project, no vern-only syntax in the body. No footnotes.

Platform
- L15 Stack per platform.md: npm workspaces, Node 24, TS 7 (fall back to 6 if a tool breaks), Biome, esbuild, Vite, Vitest, @vscode/test-cli under xvfb, and Playwright on the browser harness. Screenshots are review artifacts, not a gate.
- L16 PanGloss is downloaded on first activation (releases are public), sha256-checked and cached in globalStorage, with a `vern.pangloss.path` override. vern's pin is ≥ Motif's pin and is bumped deliberately. Targets: Windows x64 and Linux x64; anything else shows "unsupported". (amended by O22, O23, O52)
- L17 Copy the `.fwdata` (and its WritingSystemStore) to a cache on open, with a Refresh command, so vern never holds a file lock on the project.
- L18 Paratext 10 means reusable React components only, for now.
- L19 Motif's store is never read directly. Any Motif data goes through `motif ... --json`.

## Round 1b (after spellcheck-multilingual.md)
- L20 Spell checking is built on PanGloss `analyze-text` (LDML segmentation, per-language grammar packs plus Hunspell dictionary packs, spans, suggestions, language detection). It follows O3 ("PanGloss inherently multilingual"), so vern grows no second spell engine in TS. It is batch-only and experimental today: spike it first (speed, accuracy, schema version), then ask PanGloss for a serve op. nspell in TS is the fallback only if the spike fails. (superseded by O8)
- L21a (#20, PR #61) Declared-source names, recorded: the language map is `languageMap` in `pangloss.config` (workspace-relative folder prefix to an ordered language list; prefixes now, globs later; not the packs map of the architecture doc). Markdown front matter declares a file's languages with `languages:` (ordered, inline or block list) or `lang:`; there is no `language:` key. An fwmd file has no file-level language: its unmarked text is in no language (FWMD, #316) and falls to the folder map, config and project default; `lang=` spans and divs, `.v` (front matter `vernacular`) and `.a` (`analysis`) name a language. Config is resolved per owning workspace folder.
- L21 Language per span comes only from declared sources: `lang=`/`.v`/`.a`, FieldWorks run ws, then file level (front matter, per-file setting), then a folder map, then the project default. PanGloss detection may suggest a language but never decides. (amended by O11, O18, O24, O25)
- L22 Up to 2 resident `serve` processes, LRU, started lazily and stopped after 10 min idle (measured: swh 97 MB and 386 ms load; sme 369 MB and 3.96 s).
- L23 "Add a word/root" (O4) needs PanGloss serve to accept supplied entries (pg-lexicon is linked only into wasm and ffi today). Entries live in a workspace lexicon JSON and export later to Motif's HandAnalysisInput. Blocked on upstream; design only for now.
- L24 FieldWorks' `%APPDATA%\hunspell` files are user-added word lists, not dictionaries. Import them as ignore lists only. Hunspell dictionaries for national languages come from LibreOffice/wooorm packs, loaded through PanGloss. (amended by O8, O17)
- L20 (revised after the spike, research/analyze-text-spike.md): analyze-text is accurate (0 of 55 disagreements with serve) but too slow for live checking. With the en Hunspell pack it took 70 s for 2,005 tokens on a loaded host; it is file-only, whole-input, uncached, does no dedupe, and computes suggestions for every rejected word. v0 uses resident `serve parse` (retry lower-cased on SKIPPED) for vernacular words, plus nspell (MIT; wooorm dictionaries) for other languages, behind a `SpellEngine` interface. analyze-text stays as a conformance oracle and an on-demand "check whole file / detect language" command. The PanGloss ask is a serve `analyzeText` op with lazy suggestions, wordform dedupe and a case policy, so vern can switch back to PanGloss as the single multilingual engine (O3). (superseded by O8)

## Architecture grilling, round 1 (owner, 2026-12-07; see pangloss-service-architecture.md)
- O8 (Q2) Hunspell lives inside PanGloss through Spellbook dictionary packs. No nspell anywhere; the vern `spell` branch's nspell dependencies are dropped. Supersedes the revised L20.
- O9 (Q3) One Rust core with one request/response dispatcher. Operations are defined once (Rust structs, generated JSON Schema and TS types). Three thin transports: `serve` JSONL, WASM, `pg-ffi`. One transcript suite covers all of them. LSP is only a vern-side layer, never the contract.
- O10 (Q4) The cache key's grammar identity is a hash of the data PanGloss actually uses (the semantic grammar it compiles from, plus writing-system definitions and the engine build), reported by PanGloss as `grammarId`. Never a hash of the .fwdata bytes or its mtime.
- O11 (Q5) Languages are declared, never detected (detection may only suggest). A span declares a SET of languages (e.g. "fr, en, swh"). Each word is checked by the Hunspell packs of the declared national languages and by PanGloss for the vernacular. If any accepts, the word is fine. If none accepts, it is misspelled, and the suggestions from every declared language are shown grouped by language. PanGloss vernacular correction (the cascade + error model) is partially designed and comes from PanGloss; Hunspell provides it for the other languages. Amends L21 (single language → a language set).
- O12 (Q6) Native `serve` comes first. WASM is designed as an adapter of the same contract and will be upgraded to do everything native does (parity is the goal).
- O13 (Q7) Added roots use PanGloss's LexiconDocument (file name/location pending: `.vern/` vs `.pangloss/`).
- O14 (Q8) One resolved `pangloss.config` document is passed to the engine. Hosts discover and merge settings; the engine discovers nothing. Scopes: project (read-only), workspace, user, machine. The config hash is part of the cache key.
- Open from round 1: Q1, segmentation ownership. The owner widened it: hosts include Firefox and LibreOffice, and text comes from XML, JSON, Markdown and code strings with escapes. Does PanGloss own the whole stack, or rely on preprocessing?

## Architecture grilling, round 2 (owner, 2026-12-07)
- O15 (Q1) Three layers. (1) Extraction is a pluggable extractor library we own. (2) Segmentation and (3) checking/suggestions belong to PanGloss. The extractors emit decoded text spans with a language set and a piecewise-linear offset map: sorted [decodedIndex, rawOffset] checkpoints, only where escapes or skipped syntax occur. Positions are UTF-16 code units. (amended by O56)
  - plain text: identity.
  - Markdown/fwmd: unified/remark (mdast positions) plus fwmd plugins.
  - XML: saxes, with an `xml:lang` element stack and entity unescaping.
  - JSON: jsonc-parser or @humanwhocodes/momoa, string values only, `\uXXXX` mapped.
  - Code strings and comments: web-tree-sitter queries (ports to Rust later).
  - USFM: a custom lexer (skip markers, filter non-prose markers such as \id and \fig).
  - Hosts that hand over plain text with language runs (LibreOffice, Firefox fields) skip layer 1.
  - We own spelling on a page; other linters (e.g. XML) may coexist.
- O16 (Q2) Vern is the app and mascot, "powered by PanGloss". "FieldWorks data" and "FieldWorks grammar" are prominent. Motif appears only for the Markdown (fwmd) format and AI editing capabilities. Shared things (data files, config) are named PanGloss.
- O17 (Q3) Engine-owned user data lives in `.pangloss/`: roots.<lang>.json (LexiconDocument), word-lists.<lang>.toml (accepted and ignored words, `pangloss-word-lists/v2`; was words.<lang>.txt and ignore.<lang>.txt), pangloss.config.json. `.vern/` holds only vern UI state.
- O18 (Q4, reshapes O11) Languages:
  - Order matters (borrowed words), and languages can be declared globally in config.
  - Language may be detected per sentence, which revises "never detected".
  - Show a visual aid for which language each word or sentence is.
  - Support spell-checking translations in XML.
  - Writing-system overrides follow the detected language.
  - An on-demand Markdown word report, like a lines-of-code report: all words in a scope, a breakdown by language, all words containing a given morpheme.
  - Dynamic primary language per document; under 90% in one language → "multilingual".
  - Details in round 3.
- O19 (Q5) Yes to building the PanGloss service layer now, with vern waiting on it and no interim TS speller. The owner wants to be grilled on the PanGloss changes: what exists, what must be built, and whether it is state of the art.
- Q6-Q9 of round 2 were not answered yet; carried to round 3.

## Architecture grilling, round 2 leftovers (owner, 2026-12-07)
- O20 (Q6) Process model is folded into the PanGloss grilling (P-questions).
- O21 (Q7) Persistent verdict cache: yes, per (grammarId, lexiconHash) dir, byte cap, lists applied after lookup. It stores the SURFACE FORM verdict only (screen categorises quickly); breakdowns stay in the parse index (L10). Correction data (suggestions, common misspellings) is deferred to a design issue that also covers how they get back into FieldWorks.
- O22 (Q8) WASM parity: yes, AND the screen side of the compiler (or a subset) is wanted in WASM: the owner wants to ask in the browser "where does this morpheme occur in this text?". Cost to be measured (size in KB/MB). On the web the input is PanGloss packs, not .fwdata, so WASM does NOT need the .fwdata loader. Supersedes P10's recommendation.
- O23 (Q9) FieldWorks will use PanGloss through pg-ffi, but not now or in the near future. Paratext 10 via createProcess native first; Motif keeps its subprocess.

## Architecture grilling, round 3 (owner, 2026-12-07)
- O24 (Q1) Language order is priority: a word accepted by several languages counts as the first in the order. Order also sets the order of suggestion groups. Default: vernacular first, then national languages, declared globally in config.
- O25 (Q2) Sentence detection picks only among the declared languages (most accepted words wins, trigram breaks ties). The sentence's detected language OVERRIDES the project order for that sentence. Explicit markup beats detection. If nothing in a sentence parses, say so visibly, and mark the sentence as "(assumed) <primary language>".
- O26 (Q3) Visuals:
  - status bar: primary language or "multilingual", with a breakdown on click;
  - a language-lens toggle (dotted underline per language), off by default;
  - vernacular text (spans in the project's vernacular writing systems, not analysis) marked by independent flags, on by default as fern green and nothing else, drawn from the lens's spans, visible range only in a document over 200,000 characters (#235, #240, below);
  - hover shows language and source;
  - per-paragraph CodeLens available, off by default.
- O26a (#240, owner 2026-12-11) Vernacular marks, replacing the #235 `vern.vernacular.style` enum outright (no alias):
  - Colour is `vern.vernacular.color`: `fern` (default), `theme`, `none` or `#rrggbb`. Bold, italic, underline (`none`, `dotted`, `solid`; never wavy, which is the spell squiggle) and font are independent settings, so they combine freely. The default is the fern colour and nothing else.
  - Fern is the contributed colour `vern.vernacularForeground`, per theme kind: dark `#7FB36B`, light `#4F7942` (the classic fern), high contrast `#9CD08B`, high contrast light `#3F6B34`. Every default passes WCAG AA 4.5:1 on its kind's default editor backgrounds (ratios in the changelog; checked by a unit test that reads package.json).
  - Theme mode is the contributed colour `vern.vernacularThemeForeground`, whose default in every kind is the theme token `gitDecoration.addedResourceForeground`. Evaluated: `terminal.ansiGreen` (defined by 9 of 17 sampled themes (12 built-in, 5 popular marketplace), but its own defaults are `#00BC00` on white, 2.56:1, so unreadable where a theme leaves it out), `charts.green` (3 of 17; light default 4.33:1, under AA), `gitDecoration.addedResourceForeground` (3 of 17; its VS Code defaults are 7.27, 4.88, 14.11 and 9.31:1), `debugTokenExpression.string` (1 of 17, and orange, not green). The git token wins on legibility: a theme that omits it gets VS Code's own default, which is a green that passes AA, so the fallback needs no code. There is no API to ask whether a theme defines a token, so "fall back to fern" is that VS Code default, not fern itself; choose `fern` for the guaranteed colour.
  - Layers, highest first: the project file (`vernacular` in `.pangloss/pangloss.config.json`, shared with the team, merged across the machine, user and workspace-folder files like every other field), VS Code workspace settings, VS Code user settings, the default. Each field resolves on its own. Host-only: `vernacular` is never in the config payload sent to PanGloss.
  - Font: a decoration has no `fontFamily`, so the font goes in `textDecoration` after a semicolon (`none; font-family: 'Noto Sans Tamil'`). The family is the setting `vern.vernacular.font` when it names one; `off` (the default, review of #241: a font with other metrics may misplace the caret, selection and wrapping in a monospace editor, unchecked in a real window) disables it; empty takes the writing system's `font`, first from the file's front matter `writingSystems.<id>.font`, then from the project file's `writingSystems.<id>.font`, matched by language and script. A font name is limited to letters, digits, space and `._+()-` so it cannot carry CSS. A missing font falls back silently. Rendering is not checkable without a VS Code window (no xvfb here); the owner tries it from the Configure command, then the default may flip. Decoration types are cached per look (capped at 32, then all disposed and redrawn). PanGloss does not read `.pangloss/pangloss.config.json`: the pinned v0.39.31 binary has no reference to the file name, and `parse` and `serve` run with a `vernacular` key beside the grammar give `diagnostics: []`; `vernacular` also stays out of the config payload.
  - `Vern: Configure Vernacular Font` (`vern.vernacular.configure`) is a QuickPick flow: colour, bold and italic, underline, font, then project, workspace or user. Each highlight previews live over every layer; it saves all five fields and confirms in one line, naming any higher layer that still overrides.
- O27 (Q4) XML translations: honour `xml:lang`; built-in XLIFF/TMX/Android strings/.resx; config rules map element paths to languages.
- O28 (Q5) Writing-system overrides follow the span's language: segmentation, case policy and packs, plus font and direction in vern webviews (the editor font can't change per span).
- O29 (Q6) Word report: on-demand Markdown over a scope (selection, file, folder, workspace, project Texts). Contents:
  - per-language totals;
  - primary language or multilingual;
  - a per-file table;
  - misspelled and unknown words with locations;
  - top words;
  - an optional "words with morpheme X" section.
- O30 (Q7) Primary language: the share is computed over accepted words; ≥90% in one language → primary, otherwise multilingual with percentages; recomputed on edit, debounced.
- O31 (Q8) Processes: per-grammar `serve` now behind vern's router (≤2 loaded, LRU, 10 min idle). The multi-pack session comes later. The owner will answer the PanGloss P-questions later.
- O32 (Q9) Persistent cache: yes in principle. The owner notes "disk is easier to argue for than RAM". Open: the store (SQLite? what is fastest/SOTA?) and whether to preseed it (e.g. 1,000 words). Research in research/cache-store.md.
- O33 (Q10) FieldWorks via pg-ffi later; Paratext native via createProcess first; Motif keeps its subprocess; settle PanGloss ADR 0019 vs 0010/#208 in favour of FieldWorks using PanGloss.

## PanGloss grilling (owner, 2026-12-07; research/pangloss-gap-and-sota.md)
- O34 (P1) The demo ships with vernacular misspellings detected by parse and suggestions for national languages (Hunspell) only. Vernacular suggestions come later.
- O35 (P2) Meanwhile, vernacular suggestions are bounded edit-distance-1 candidates, each verified by a real parse (≤25 candidates and a time limit per word). They follow the cascade plan rev 12 error-model design as its first, simplest step and later serve as its test oracle. The full error model is a significant effort: "get something out there before we refine this".
- O36 (P3) Match Divvun's architecture, not its numbers. Publish a measured table for 2-3 grammars: check latency, vernacular detection precision, sentence language-ID accuracy on a labelled sample.
- O37 (P4) Work order:
  1. the dispatcher, grammarId, resident check, and the segmentation export (W1, W2, W3, W7);
  2. the multi-pack session and lexicon ops;
  3. sentence LID.
  WASM parity and vernacular suggestions run as long parallel tracks.
- O38 (P5) A clean, consolidated API is PARAMOUNT. NO SPRAWL. Build the shared dispatcher now and move serve onto it, time-boxed to the ops vern needs first. No ad-hoc ops bolted onto serve.
- O39 (P6) Context (real-word) errors are out of scope for the demo. The later direction is a POS-aware n-gram model.
- O40 (P7) Added roots: measure the per-call cost first, then wire lexicon.* into live checking. "We will get this to work. It may take time."
- O41 (P8) The PanGloss lead does the PanGloss work; vern writes the acceptance tests as transcripts.
- O42 (P9) Check the cascade speller track's real status, and re-run the plan's two-edit kill checks on swh and sme, before the README promises vernacular suggestions.
- O43 (P10) The owner answered A ("full parity"), but O22 says the web loads packs and needs no .fwdata loader. Asked to confirm which wins.
- O44 (P11) Process model: lead's call. Chosen: one `serve` per grammar now behind vern's router (≤2 loaded, LRU, 10 min idle); the multi-pack session (W5) after the dispatcher and `check` land, as a PanGloss issue.
- O45 (P12) A `pangloss pack` CLI command (#138) builds packs; vern desktop and Motif call it; the web demo ships a few sample packs and users drop in their own.
- O46 (P13) B: the screen runtime goes into WASM now (about +100 KB gzip), with the cascade layers serialised into packs (#664 becomes a prerequisite). Owner: screening is central to edit-distance spelling correction, not just morpheme search. The compiler stays out of WASM. Parse-and-filter remains the fallback for grammars the cascade refuses (ceb, GuessRoots).
- O47 (C1) PanGloss owns the verdict-cache store in Rust (one module behind the dispatcher); hosts supply a directory (web: a blob).
- O48 (C2) Format: an immutable FST map plus an append log, compacted by rename, after a one-day prototype (size, cold open, p99 on 1e5 entries). SQLite (rusqlite) is the fallback.
- O49 (C3) Ship a top-10k accepted-word list in the .pgpack as a read-only tier 0 (cascade plan D14).
- O50 (C4, corrected) B: precompute automatically in the background, for EVERY unique word in each open document not already cached or in the tier-0 list. No count limit: owner's point is that few such words remain once tier 0 and the cache are warm, so it is cheap. CPU-capped, pre-screened (screen `no` skips the parse), each word computed once (the cache grows; recomputed only when grammarId changes).
- O51 (C5) Cache accepted and rejected verdicts; never cache `undecided`.
- O52 (P10′) .fwdata stays OUT of WASM. WASM parity means everything else; the browser loads .pgpacks made by `pangloss pack`.
- O53 (P14, partial) Demo grammars are North Sámi and Swahili, built only from publicly licensed data (sample packs may ship). Sena, Amharic, Mbugwe and Aweti are the "load-bearing" stress grammars. The semantics of the kill checks are open (P14′), and so are the budget values (Q10).
- O54 (P14′) Kill checks: correctness (KC-S1, recall, precision) is a HARD STOP. Performance failures on load-bearing grammars mean optimise and remeasure. Floor: if the cascade still loses to plain parsing of the edit-1 ball, that grammar uses the screen-filtered edit-1 parse path (O35). The performance half is the lead's recommendation; the owner did not object.
- O55 (P15) Starting budgets (plan Q10), per misspelled word, one thread:
  - E=1: p50 ≤ 0.3 s, p99 ≤ 2 s;
  - E=2: p50 ≤ 1 s, p99 ≤ 5 s;
  - Incomplete ≤ 10% at E=1 and ≤ 25% at E=2.
  The first measurement may revise them. The owner expects screen pruning to bring the times down. Diacritics (mark units, re-casing) are a whole plan of their own: cascade plan S.2 and S.9.

- O56 (909 review) The PanGloss contract takes no offset map. PanGloss receives decoded text and returns decoded UTF-16 ranges; the extractor that built the map converts them back to raw positions (amends the round-2 Q1 wording; O15's extractor maps stand).
- O57 (#23 correction data, owner 2026-12-08) Q1: v1 is user scope only; workspace sharing later. Q2: compaction drops entries unaccepted for N=3 grammar generations. Q3: caps are 1 MiB per language, 4 MiB user total, 2 MiB workspace per language (estimates, to be measured). Q4: per-user weighting by default; only explicitly shared pairs are pooled. Q5: SpellingStatus=incorrect only as a later route through a Motif Draft and a person's Apply; v1 ships the TSV export. No implementation starts until PanGloss `check` and `suggest` exist.
- O58 (#29/#81, PanGloss lead 2026-12-08) vern is the only resolver of `pangloss.config`; serve takes no config document. PanGloss gets resolved values one way: `limits` as serve flags (workSteps -> `--work-cap`, timeMs -> `--word-timeout-ms`, memMib -> `--word-mem-cap-mib`; in vern now); `casePolicy` and ordered language sets as per-request `check` fields (PanGloss #911); `packs` through multi-pack sessions (PanGloss #914); segmentation stays the grammar's writing-system setting until #914's language-set entries. `configHash` covers session flags only. The check-result cache key is `(grammarId, configHash, casePolicy, language set)`.
- O59 (#13, owner 2026-12-09 Q1) #13 is closed: no inline font or input switching in the VS Code editor. The live Guide preview shows fonts, language and direction per writing system; per-span input waits for Paratext 10.
- O60 (owner 2026-12-09 Q2) A resolved span language with no grammar project uses its Hunspell dictionary automatically. The dictionary is downloaded on first need, after its licence is shown. There is no `vern.spell.languages` setting. Built in #129 (issue #110): the dictionary is offered once per language with its licence first, and stays dormant until PanGloss lists `serve --dictionary` (PanGloss #1070).
- O61 (owner 2026-12-09 Q3) v0.2.0 is cut by hand as a draft GitHub release. No Marketplace publish. (The Marketplace part is superseded by O65.)
- O62 (owner 2026-12-09 Q4) Breaking changes (renamed or removed settings and commands) are listed in each GitHub release's notes. There is no CHANGELOG file. (Superseded by O70: `packages/vscode/CHANGELOG.md` exists from 0.3.1.)
- O63 (owner 2026-12-09 Q5) The Windows install smoke test is a CI job on release tags and on manual dry runs (`workflow_dispatch`), which never create a release. Built in #127 (Windows install smoke job in `release.yml`, part of #17).
- O64 (#5, #15, owner 2026-12-09 Q6) The WASM backend stays parked until after Speller 1.0. The pack-building question is decided then.

## Marketplace publishing (owner, 2026-12-11)
- O65 Vern is published to the Visual Studio Marketplace, first as v0.3.1 (0.3.0 was never published). This supersedes the 2026-12-08 "no Marketplace" decision and the Marketplace part of O61.
- O66 The publisher is the personal publisher `johnml1135`, so the extension ID is `johnml1135.vern`. A Marketplace publisher ID can never be renamed. If SIL adopts vern, its staff are added to the publisher as owners; we move to a SIL publisher only if SIL insists. A move is a new extension ID: publish under the new publisher, mark `johnml1135.vern` deprecated in favour of it (VS Code then shows a Migrate button but never migrates installs by itself), and change Motif's `extensionDependencies` entry to the new ID.
- O67 Publishing is by trusted publishing (OIDC), with no token stored. The Marketplace and Open VSX policies name repository owner `johnml1135`, repository `vern` and workflow file `publish.yml`. `release.yml` still builds the per-platform vsix files into a draft GitHub release on a `v*` tag; a person publishes that draft, which triggers `.github/workflows/publish.yml`. It downloads the release's vsix files, checks that every platform in `pangloss.pin.json` is present at the tag's version (`scripts/check-release-vsix.mjs`), and runs `vsce publish --oidc --skip-duplicate --packagePath <file>` for the Marketplace and `ovsx publish --trusted-publishing --skip-duplicate --packagePath <file>` for Open VSX (both tools pinned), sequentially per platform. Both read each vsix's TargetPlatform, so no `--target` is given. `publish.yml` has three jobs sharing download and verify through `.github/actions/fetch-verify-vsix`: `verify` (the `workflow_dispatch` dry run, `contents: write` so it can read a draft release, no `id-token`, no publish call), `publish` (Marketplace, `contents: read`, `id-token: write`, concurrency group `publish`), and `open-vsx` (Open VSX, same permissions, concurrency group `publish-open-vsx`). Manual runs accept a `target` choice (`all`, `marketplace`, `open-vsx`), and publishing dispatches (`dry_run` off) run only from `main`. Releases skip `open-vsx` until repository variable `OPEN_VSX_REGISTERED` is `true` (after `johnml1135.fwmd` is on Open VSX, the first version is uploaded by hand, and the trusted publisher is registered). Each publishing job finishes by polling its registry via `scripts/check-marketplace.mjs` until every platform downloads (Open VSX checks per-platform metadata and the download URL).
- O68 Platforms are the asset keys of `pangloss.pin.json`: win32, linux and darwin, each x64 and arm64. linux-armhf, alpine-x64 and alpine-arm64 are not built (owner 2026-12-23): they cost build time in every PanGloss release (PanGloss#1623) and few people use them. The key is the vsce target. At run time `platformKey(process.platform, process.arch, libc)` has no key for 32-bit ARM, nor for musl Linux (`detectLibc`: the diagnostic report header has no `glibcVersionRuntime`, else `/etc/alpine-release`), so Vern says the platform is not supported instead of starting a glibc binary there; `vern.pangloss.path` still names a binary of the user's own. Adding a platform is a pin change and a `platformKey` change; `release.yml` and `publish.yml` read the list from the pin. No WASM build and no universal fallback package.
- O69 Versioning: a minor bump for every PanGloss pin change and for each batch of features; a patch for fixes. There is no Marketplace pre-release channel (every Marketplace version is a normal version); v0.3.1 is marked Preview (`"preview": true`), and Vern stays Preview until v1.0. The version comes from the tag (`v0.3.1` gives 0.3.1); `packages/vscode/package.json` keeps `0.0.0`.
- O70 The Marketplace page is `packages/vscode/README.md`; `packages/vscode/CHANGELOG.md` holds the per-version notes (breaking changes included, which also go in the GitHub release notes). Licences: Vern is MIT. The bundled PanGloss binary is MIT, and its own `LICENSE` and `THIRD_PARTY_NOTICES.md` at the pinned tag (Rust crates, the MPL-2.0 Spellbook source offer, SQLite, zstd) are fetched with the binary, sha256-checked against `pangloss.pin.json` and shipped in `dist/pangloss-notices/`; Vern's own `THIRD-PARTY-NOTICES.md` ships as `dist/THIRD-PARTY-NOTICES.md` and has a PanGloss section.
- O71 (#573, owner 2026-12-23) Installing vern installs FieldWorks Markdown: `"extensionPack": ["johnml1135.fwmd"]`, not `extensionDependencies`, so a person can remove it and vern still works. VS Code installs a pack member on a fresh install and on the first update to a version that names it, and leaves one already installed as it is; it does not bring back a removed one on later updates; uninstalling vern uninstalls it too. Tests are offline except one: the `startup` job installs the vsix with `--do-not-include-pack-dependencies`, the integration suite loads the extensions from folders, and the release's Windows install test fetches FieldWorks Markdown from the Marketplace, checks it arrived, removes it and runs vern without it.

## Live editor for `.fw.md` (lead, 2026-12-12; epic #237)
Sources: the two spike reports in vern-notes, `review-2026-12/fwmd-live/mechanism-a.md` (decorations in the text editor, PR #258, closed, branch `fwmd-proto-a` kept) and `review-2026-12/fwmd-live/mechanism-b.md` (CodeMirror 6 `CustomTextEditor`, PR #259, branch `fwmd-proto-b`); screenshots in `fwmd-live/a/` and `fwmd-live/b/`. Design note: [guide-live-editor.md](guide-live-editor.md).
- L25 Decorations in the text editor (A) or a CodeMirror 6 CustomTextEditor (B): I am choosing B, because only B can hide markup without leaving blank lines or reflowing on click, give each writing system its own font and direction, and render interlinear, query and table blocks with the same `GuideView` as the preview. A stays a spike: PR #258 is closed and its branch is kept. Measured on the 1,648-line tam Guide. A: about 2 ms per edit in the extension host (scan 1-2 ms, `setDecorations` 2-3 ms), but every hidden line stays a blank line, a click turns a line raw and moves the text under the mouse, word wrap uses the raw widths, find hits hidden text and a diff editor is decorated too. B: open about 93 ms (84-125), keystroke 6-10 ms (p95 about 12 ms), a full decoration build 3-4 ms, +660 KB of webview JavaScript (900 KB against 240 KB for the preview), and document sync converged in every randomised run (12 rounds of 30 steps, applyEdit latency 0, 3 and 6 ms, no resync) with one known race, an outside edit that moves the lines an in-flight edit was aimed at. B was only measured in headless Chromium; the extension-host half has not yet run in a real VS Code.
- L26 B ships opt-in first (custom editor priority `option`, "Reopen With", commands `vern.fwmd.openLive` and `vern.fwmd.openText`); it becomes the default for `.fw.md` only after the hardening children of #237 and a real-VS-Code soak by the owner. A stays a spike and is not built as a "tidy view" toggle.
- L27 The TextDocument stays the single source of truth. The webview edits a replica and every change reaches the document as a `WorkspaceEdit`; the text editor, undo, formatters, git and quick fixes change the document and the webview follows. Every Vern feature that keys off visible text editors (spell controller, language lens, Guide-check Problems, Problems click) must treat a document shown in the live editor as shown.
- L29 (#273, #268, #265) A Problems click reveals its line in the live editor: VS Code gives a custom editor no selection, so it opens a text editor for the click, and Vern closes that new text editor and sends its selection to the live page, only when the selection is exactly the range of one of the document's diagnostics, so text editors opened on purpose stay; with two live copies the reveal goes to the one last focused. Making the live editor the default for `.fw.md` (#265): A, keep it opt-in (priority `option`), or B, switch now. I am choosing A, because with priority `default` a click on a Problems row reuses the live tab and no text editor ever appears, so L29's reveal has nothing to read, and because #265's own gate asks for the owner's soak on Windows with Tamil and Arabic input. Next: an upstream VS Code request for a selection on custom editors, or the owner's soak, unblocks B.
- L28 `@vern/fwmd-live` is host-agnostic (no `vscode`, no `node:*`, one message protocol and a `DocumentPort`), so Paratext 10 and the web harness can host the same editor with their own provider. The checks (hover, diagnostics, quick fixes) stay request and response and host-owned.
