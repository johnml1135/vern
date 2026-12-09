# vern research: multilingual, punctuation-aware spell check (2026-12-07)

> **Status 2026-12-08.** Slice 1 of #8 checks vernacular spans only, through PanGloss `check`/`suggest` (see the status note in spellcheck.md). `LangChecker`, nspell/Hunspell for other languages, `languageMap` and the dictionary route are not built; the checker sends each span's project tag as `languages`.


Builds on spellcheck.md (read first; its F1-F7, D1-D5 stand unless said). Framing now fixed by the owner: a word the grammar cannot parse is shown as a **misspelling**; other languages go to Hunspell; documents switch languages. Scratch: /tmp/claude-1000/vern-spellcheck2/ (copies of swh/sme .fwdata from /home/johnm/work/_scratch780/g; nothing run in a FieldWorks folder). Labels: [obs] observed, [src] read in source, [inf] inference, [unv] unverified.

## Findings

### F1. PanGloss already has a multilingual spell engine: `pangloss analyze-text` (biggest finding)
- [obs] `pangloss analyze-text --help` (v0.39.17, "experimental"): `--profile <qaa.ldml|profile.json> --pack <lang>=<grammar> (repeatable) --dictionary <lang>=<prefix> (repeatable) [--max-suggestion-chars --work-cap --word-timeout-ms --max-checked-occurrences --max-alternatives --all-readings] <text-file>...`. It is NOT in the serve op list (`serve` help: parse, generate, inventory, match, effects, shadowedAllomorphs, health, shutdown).
- [src] docs/text-analysis-format.md, ADR 0012 (accepted), CONTEXT.md: it segments with a **Segmentation profile** (word-forming characters from the writing system's `.ldml`, hashed), then per Occurrence asks every loaded Language Pack (a grammar, never guessing roots) and every **Dictionary pack** (Hunspell `.aff/.dic` + `.pgdict.json` manifest with language, source, hash, version, licence; optional word list) via the pure-Rust `spellbook` crate (rust/Cargo.toml:107, pg-analyzer/src/dictionary.rs). Output per Occurrence: `wordform`, `span` in code points, utf8 AND utf16, `outcome` (`valid|misspelled|no_analysis|incomplete|unattempted`), `valid_languages`, `misspelled_languages`, `checks[]` (`language_pack_analysis | dictionary_acceptance | word_list_membership`), `suggestions[]` with `suggestion_methods` (`edit_distance | hunspell_rule | ngram_fallback`), `readings[]` (segmentation alternatives), plus `detection.proposals[]` (languages a text seems to contain, never a verdict).
- Semantics that match the owner's framing: valid in the vernacular pack OR any dictionary => `valid`; a timed-out/capped grammar is `incomplete`, never `misspelled`; a joined grammar miss stops another language's dictionary from flagging (Q6'). A dictionary-only run (no `--pack`) is allowed ("Dictionary-only analysis", format doc).
- Limits: batch only (each spawn loads the pack grammar; spawn cost on a real grammar below), [src] doc says schema `pangloss-text-analysis/v2` but `--help` says `pangloss.text-analysis v3` (doc lag, ask PanGloss), thresholds in `detection` are "untuned" (doc). Not run by me (brief did not ask); behaviour above is from docs and help text [unv as to speed and accuracy].
- Consequence: spellcheck.md's TS tokenizer and "language per span" logic should mirror PanGloss's profile, and the non-vernacular path can be PanGloss-owned later instead of a second Hunspell stack in TS.

### F2. How a language is known per span (evidence from files)
| source | signal | evidence |
|---|---|---|
| `.fw.md` Guide | span `[..]{.v}` = vernacular, `[..]{ws=<id>}` explicit, unmarked = analysis language; front matter `vernacular:` and `writingSystems.<id>.lang` give tags | spellcheck.md D3 (fieldworks-markdown.md:60-62, 75-88, 341-342) |
| FieldWorks Text | each `<Run ws="id">` inside `StTxtPara/Contents/Str` carries the ws, so code-switching is explicit. [obs] Motif-J5-Indonesian: 2,219 StTxtPara; runs are `en` 2,435 and `id` 172, because StTxtPara is also used for notes/comments (paragraph at fwdata:1317-1322 is an `en` analysis note). Only paragraphs reachable from a `Text` (Contents -> StText) are corpus; filter by owner, not by class. ws ids are BCP-47 incl. private use (`seh-fonipa-x-etic`) | `grep -o 'Run ws="..."'` on the .fwdata; CurVernWss `<Uni>id</Uni>` |
| USFM | `\id` gives only the book code; `\ide` the encoding; **no language marker in the file** [inf from USFM spec, unv]. Paratext keeps the language in the project's `Settings.xml` beside the books (`LanguageIsoCode`, `Name`) [unv: none on disk here] | no USFM fixtures read |
| Plain text | nothing in the file. Script detection separates scripts only: swh/id/en are all Latin, so it cannot pick the language; PanGloss `detection` needs >=5 explained Occurrences and is untuned (F1) | text-analysis-format.md "Language detection" |
Verdict: language comes from **declared** sources in this order: explicit span (`ws=`, `.v`, FW run ws) > file-level (front matter, Paratext Settings.xml, per-file setting) > folder/glob setting > project default (first CurVernWss). Character evidence is only a **check**: a word containing a character outside every active language's exemplar set is "unknown-language" (skipped, not flagged). PanGloss `detection` is shown as a prompt ("this file looks like it contains English: enable?"), never applied silently.

### F3. FieldWorks' own spelling data
- [obs] FieldWorks does not use the parser for spelling: it uses Enchant + Hunspell. Installed `C:\Program Files\SIL\FieldWorks 9\` has `Enchant.Net.dll`, `WeCantSpell.Hunspell.dll`, `aspell-15.dll`; Build/PackageRestore.targets:218-222 pins `Enchant.Net 1.4.3-beta0010`. The dictionary lookup code is in liblcm (`SpellingHelper`, `SIL.LCModel.Core.SpellChecking`), which is not in the FieldWorks checkout [unv: its source not read].
- [obs] Where the files are: **`%APPDATA%\hunspell\`** = `/mnt/c/Users/johnm/AppData/Roaming/hunspell/`, 24 files: `<SpellCheckingId>.aff/.dic` (+ `.exc`): `ngq`, `seh`, `fil_Latn_PH`, `am`, `fr`, `x_kal`, `mas_x_practica`, plus test debris (`foo`, `blah`). Nothing under ProgramData\SIL or the project folder (find for `*.dic/*.aff/*hunspell*` there: none). The files are user-made: `ngq.aff` = `SET UTF-8` + `KEEPCASE C`; `ngq.dic` = count line + `XXPatternWordDoNotDeleteXX/C` + the words the user clicked "Add to dictionary" for (`chenchihi`, `embunduki`); `seh.dic` holds only the placeholder. So FieldWorks' vernacular dictionaries are **added-word lists**, not real dictionaries. `.exc` holds exception words [inf]. National-language dictionaries (en, es, fr) are not shipped as files here: `en_US` is absent from both locations [obs]; where Enchant finds them [unv].
- [src] The dictionary id is the WS's `SpellCheckingId`; when empty, MorphologyListener.cs:295-296 sets it to the WS id with `-` -> `_`; the setup dialog lists `SpellingHelper.GetDictionaryIds()` (FwWritingSystemSetupModel.cs:1280-1290). [obs] The `.ldml` files in WritingSystemStore do not mention spell checking, so the id is not in the LDML here (unv: whether it is stored elsewhere, e.g. the repository store).
- SpellingStatus: [obs] every WfiWordform in the sample carries `<SpellingStatus val="0">` (70 of 70). FieldWorks "Add to dictionary" writes the wordform status AND the `.dic` (SpellCheckHelper.cs:629-648). Value 1/2 mapping unverified (spellcheck.md F4). Usefulness: low as a signal (all 0 in the sample), but cheap to read; an entry with status `correct` should count as `ignored`; `incorrect` as `rejected` regardless of parse [inf].

### F4. Hunspell in a VS Code extension (npm options)
| option | what it is | accuracy | speed / size | license | notes |
|---|---|---|---|---|---|
| [nspell](https://www.npmjs.com/package/nspell) 2.1.5 | pure JS, Hunspell-like (wooorm) | good for suffix/prefix languages; partial for compounding/complex affix languages (README says "Hunspell-like"; compounds incomplete [unv]) | fully in-process; dictionary load is seconds for big `.dic` files [unv, not measured]; no tokenizer | MIT | last publish ~5 years ago (npm); works in the extension host and a web worker; has `add()`/personal words; the one that also runs in a browser later |
| [hunspell-asm](https://www.npmjs.com/package/hunspell-asm) 4.0.2 | real Hunspell built to WASM (kwonoj) | reference-grade (same C++ as LibreOffice/Enchant) | WASM speed; dictionaries mounted into an emscripten FS | wrapper MIT, Hunspell tri-license (MPL/LGPL/GPL) | last publish ~7 years ago (npm); Node/ESM compatibility with current VS Code Node [unv] |
| [nodehun](https://www.npmjs.com/package/nodehun) 3.0.2 | native N-API binding to Hunspell | reference-grade | fastest | MIT wrapper, Hunspell tri-license | last publish ~6 years ago; native prebuilds per platform and Electron ABI => bad for a VSIX; **reject** |
| PanGloss Spellbook (F1) | pure-Rust Hunspell reimplementation, already inside PanGloss | Hunspell-compatible within spellbook's coverage [unv]; same engine that gives suggestions with methods | native; ADR 0012 sizes: 49,568 stems => 0.13 MB n-gram profile | spellbook MIT [src: rust/tools/third-party-notices.ps1 lists crate licences] | one stack for CLI, serve, WASM; Paratext/web later get it for free |
Recommendation: put `interface LangChecker` in front (types below). v0: nspell in the extension host for non-vernacular languages (no native code, MIT, instant per-word, personal-word `add`), because analyze-text is batch and each spawn re-reads dictionaries. Target: PanGloss serve gains a `dictionary` check (Spellbook), then vern drops nspell and gets vernacular + other languages from one verdict with the same attribution (ADR 0012). Hunspell-asm is the fallback if nspell's gaps show on a wanted language.
Dictionary sources: [wooorm/dictionaries](https://github.com/wooorm/dictionaries) (npm `dictionary-<tag>`, ready for nspell) and LibreOffice dictionaries; each dictionary has its own license (MIT, LGPL, GPL, MPL mix) [unv per language]. Do not bundle in the VSIX: download on demand into `context.globalStorageUri/dicts/<tag>/` with the license text and show it (PanGloss `.pgdict.json` already requires language, source, hash, version, licence). FieldWorks `%APPDATA%\hunspell\<id>.dic` for vernacular WSs is read **read-only** as an "accepted words" seed (F3), parsed with the same engine; real-dictionary lookups for national languages first look there (FieldWorks users who configured them), else the downloaded set.

### F5. Punctuation: what the data says
- [obs] LDML exemplars: id `main [a-z]`, auxiliary accents, `punctuation [!-#&-*,-/:;?@[]§‐‑–—‘’“”†‡…′″]`, `numbers`; mgz main includes U+02BC and U+A789; swh main includes `'`, `-`, ZWJ, ZWNJ (swh.ldml:9); one WS has `punctuation []` (empty). So the LDML punctuation set lists characters that are NOT letters; a character is word-forming only when it is in main/auxiliary (spellcheck.md F4) or a FieldWorks word-forming override.
- [src] PanGloss `SegmentationProfile { version, source_id, source_sha256, word_forming: Vec<char> }` (pg-analyzer/src/lib.rs:29-34); a char forms words if it is in `word_forming` or Unicode `word_category` (lib.rs:118). The fixed **dual-role set** is `' ‘ ’ - U+2010 U+2011`: when one of them is inside an Occurrence AND the profile makes it word-forming, the Occurrence carries `readings[]`: primary (joined) then alternatives split there, keeping the char left (`l'`+`homme`) or dropping it as punctuation (`l`+`homme`). Chars the profile does not make word-forming never join runs.
- [obs] spellcheck.md F2: parse is case- and character-exact: `Kapai` and `ka'pai` are `no shape.invalid` when the char table lacks them. So the client must try the right apostrophe variant: U+0027, U+2019 and U+02BC are different characters to the engine.
- Motif ADR 0026 (editor): apostrophe/ZWJ between word-forming chars joins by default, hyphen ends a word. PanGloss differs (hyphen only if the profile lists it, then dual role). Pick PanGloss's rule as the single truth and keep fixtures against `analyze-text` spans.

### F6. Several projects at once: memory and start cost (measured, WSL, `systemd-run --scope -p MemoryMax=4G`, `nice 10`, v0.39.17, `serve --guess=false`, one parse request)
| project | fwdata | serve `loadMs` | peak RSS |
|---|---|---|---|
| swh (copy of /home/johnm/work/_scratch780/g/swh.fwdata) | 11.9 MB | 386 ms | **97 MB** (97,256 kB) |
| sme | 25.6 MB | 3,964 ms | **369 MB** (368,708 kB) |
| tam | copy missed (cp raced), not measured | | |
Idle serve keeps the compiled grammar resident, so a quiet process costs roughly its peak. Two projects on the same machine are 0.1-0.4 GB each; cf. docs/cli.md:77-82 (mimalloc: per-thread heaps, Tamil 38-63 MiB, sme 304 MiB). Also from spellcheck.md F3: the `ready` line is ~16 KB; stdin must stay open.

### F7. What PanGloss offers for "add a word / add a root"
- [src] pg-wasm (rust/crates/pg-wasm/src/lib.rs:388-488): `classCatalog()`, `addSuppliedEntry`, `getSuppliedEntry`, `listSuppliedEntries`, `searchSuppliedEntries`, `updateSuppliedEntry`, `removeSuppliedEntry`, `clearSuppliedEntries`, `setGlossLanguage`, `setEntryAuthority`, `exportSuppliedLexicon`, `importSuppliedLexicon`, `classificationMatrix`. Engine is `pg-lexicon` (store.rs, signature.rs, classification.rs, runtime.rs).
- [obs/src] **The native CLI and serve have none of it**: pg-cli's Cargo.toml does not depend on pg-lexicon (only pg-wasm and pg-ffi do: grep of crates/*/Cargo.toml); serve ops list has no lexicon op; `analyze-text --help` has no lexicon flag. INTERFACES.md:143-146 says pg-wasm is "analysis-only, on an XML grammar; callers: none confirmed", so supplied entries are a library feature today.
- Types [src store.rs]: `AddRequest {stem, gloss, signatures: [SignatureId], expectedRevision?}` -> `SuppliedEntry {id, stem, gloss, signatures, dateCreated, dateModified, authority: supplied | suppliedOverride{officialEntryId,note}, state: active | inactive{diagnostics} | superseded{officialEntryId}}`; `SearchRequest {query, signature?, state?, pos?}`; `MutationResult {value, revision, changed}`; persistence document `LexiconDocument {schemaVersion:1, grammarName, sourceGrammarFingerprint, glossLanguage?, signatures[], entries[]}` with a `ReconciliationReport` (inactive/superseded when the grammar changes later, e.g. when the word later becomes a real FieldWorks entry: "superseded").
- "Class": a **ClassSignature** `{id, pos?: {id,label}, features[], mpr[], canonicalEncoding, entryCount}` from `classCatalog` (signature.rs:75-83) = POS + inflection features + MPR (morphosyntactic properties, which carry inflection-class membership), derived from the grammar's existing entries; `entryCount` ranks classes by popularity. `classificationMatrix` ranks which signature fits a stem given known facts (classification.rs:28-100). So "needs at least a class" = at least one `signatures[]` id [src: AddRequest requires `signatures`, validation of empty not checked].
- Motif fit [src, partial]: HandAnalysisInput (src/SIL.Motif.Contract/HandAnalyses/HandAnalysisInput.cs) has `Creations` incl. `HandAnalysisEntryCreation(Key, FormKey, SenseKey, MsaKey, Forms{ws:text}, MorphTypeId, Glosses{ws:text}, Msa: HandAnalysisMsaSpec(Kind, CategoryId))` and `LexiconPolicy = "AnalysisOnly"`. A supplied entry maps to it field by field: stem -> Forms[vernWs], gloss -> Glosses[glossWs], signature.pos -> CategoryId (resolved by label to a GUID), MorphTypeId = root. Gap: `HandAnalysisMsaSpec` carries only a category, not inflection class/features, so a signature's feature/MPR part has no slot [unv: other MSA types such as `HandAnalysisMsaChoice` not read]. I found no type named "Proposal" in Contract/HandAnalyses; Proposal comparison lives in the paused App (ProposalCompareViewModel.cs), so the hand-off should target HandAnalysisInput, not a Proposal [inf].

### F8. Suggestions for a rejected vernacular word
analyze-text already gives suggestions for any Dictionary pack by Levenshtein bound (`max_edit_distance` default 2; `--max-suggestion-chars` 64) [src]. A **wordform pack** built from the project (analyzed WfiWordforms, lexeme and allomorph forms, minus status incorrect) is a word list a Dictionary pack can hold ("word-list data", CONTEXT.md). That gives edit-distance candidates for free; vern then checks each through resident `parse` and keeps those with a non-guessed analysis (spellcheck.md F6). Not tested.

## Proposed design

### D1. Types (extends spellcheck.md D1; names reuse PanGloss/Motif where they exist)
```ts
type LangTag = string;                       // BCP-47, e.g. 'swh', 'en', 'fil-Latn-PH', 'seh-fonipa-x-etic'
type LangSource = 'span' | 'file' | 'folder' | 'project' | 'detected-prompt';
interface LangSpan { start: number; end: number;             // UTF-16 offsets in the document
  lang: LangTag | 'unknown'; source: LangSource; }
interface SegProfile { lang: LangTag; sourceId: string; sha256: string;   // = PanGloss SegmentationProfile
  wordForming: Set<string>; dual: Set<string> /* ' ‘ ’ - U+2010 U+2011 that are word-forming */ }
interface Occurrence { start: number; end: number; text: string; lang: LangSpan['lang'];
  readings?: { parts: { start: number; end: number; text: string }[] }[] }   // joined first, splits after

type Route =
  | { kind: 'vernacular'; project: ProjectKey; ws: string }   // -> PanGloss serve parse
  | { kind: 'dictionary'; lang: LangTag; dict: DictId }       // -> LangChecker
  | { kind: 'skip'; reason: 'unknown-language' | 'ipa' | 'number' | 'markup' | 'disabled' };

interface LangChecker {                                         // v0 = nspell, later PanGloss
  readonly lang: LangTag; readonly source: { id: string; version: string; licence: string };
  check(word: string): Promise<'ok' | 'wrong'>;
  suggest(word: string, max?: number): Promise<string[]>;
  addWord(word: string): void;                                  // personal list only
}
interface MultiSpell {
  route(o: Occurrence, ctx: DocContext): Route;
  verdict(o: Occurrence): Promise<WordVerdict>;
}
// outcome mirrors PanGloss: valid in any active language wins; a capped/timed-out vernacular parse is 'undecided', never 'misspelled'
interface WordVerdict { occ: Occurrence; outcome: 'valid' | 'misspelled' | 'undecided' | 'skipped';
  validIn: LangTag[]; misspelledIn: LangTag[]; suggestions: { text: string; lang: LangTag; method: string }[];
  vern?: SpellVerdict }                                        // spellcheck.md D1
interface ProjectKey { fwdata: string }                         // normalised absolute path
interface ProjectEngine { key: ProjectKey; vernWss: string[]; state: 'cold' | 'starting' | 'ready' | 'stopping';
  lastUsed: number; rssMB?: number; engine: SpellEngine }
```

### D2. Language per span (resolver, in order)
1. Source adapters emit `LangSpan[]` with `source`:
   - `.fw.md`: `.v` -> front-matter `vernacular` (a file's unmarked text is the analysis language, so the file-level source is front-matter `analysis`, never `vernacular`); `{ws=id}` -> id; analysis text -> `skip` unless the span has `ws=` mapping to an active language; fenced `motif-*` and code -> `skip`.
   - FW Text: walk `Text -> StText -> StTxtPara -> Contents -> Str/Run`, one span per `Run ws`; paragraphs not owned by a Text are not read.
   - USFM: `\id` book (for display only); WS from `Settings.xml` next to the book if present (LanguageIsoCode), else `vern.spell.languageMap`; skip markers, `\v` numbers, `\f..\f*` notes (opt-in `\f`/`\x` use a `noteLang` setting, default project analysis language); `\w x|lemma\w*` check `x`.
   - plain text: `languageMap` folder prefix (globs later) -> tag, kept in `pangloss.config` as `languageMap` (decisions.md L21a); Markdown front matter `languages:` (ordered) or `lang:` sets a file's languages, no `language:` key; no map => project vernacular (flag shown once in the status bar: "assuming <ws>").
2. Intra-line switching in plain text and USFM uses an opt-in inline tag, in this order of preference: (a) Markdown-style `[text]{ws=en}` accepted in plain text, (b) a magic comment line `vern-lang: en` (block until next one), else the file language. No guessing.
3. Route: `lang` in the project's `vernWss` -> vernacular (project chosen by file/folder setting, else the only open project that lists the ws; if several, quick pick once, remembered per folder); `lang` with a dictionary -> dictionary; `fonipa`/`-x-etic` variants -> skip; no dictionary and not vernacular -> skip, counted in the status bar ("n words in languages without a dictionary").
4. Tag fallback chain for dictionaries: `fil-Latn-PH` -> `fil-PH` -> `fil`; FW `SpellCheckingId` form `fil_Latn_PH` normalised with `_`->`-`.

### D3. Tokenizer (replaces spellcheck.md D2; PanGloss is the reference)
- Build `SegProfile` from the WS `.ldml`: `wordForming` = main + auxiliary exemplar characters plus FW word-forming overrides plus Unicode letters/marks/modifiers (ADR 0026 defaults); `dual` = `{' ‘ ’ - ‐ ‑}` intersect `wordForming`. Cache by `sha256`; if the PanGloss binary exposes a profile as JSON (`--profile profile.json` exists), prefer its own derivation and never recompute in TS.
- Token = maximal run of word-forming code points (iterate by code point, report UTF-16 offsets). Digits-only is skipped. Do not lower-case.
- Dual-role chars inside a token produce `readings`: joined first, then splits (keep char left; drop char). Verdict `valid` if the joined reading is accepted, else any split whose parts are all accepted by some language (so `l'homme` passes with en or fr parts). Edge cases: a leading/trailing dual char is outside the token unless the profile lists it as a letter and (glottal stop case) the joined form is accepted; quote pairing: `‘`...`’` that pair within one paragraph are quotes, an unpaired `’` after a letter is tried as apostrophe then as closing quote.
- Apostrophe variants (glottal stop): when parse gives `no shape.invalid`, retry once with the WS's declared apostrophe (`'`, `’`, `ʼ`) substituted, and offer a code action "Normalise apostrophe to ʼ" instead of a spelling error if that makes it parse.
- Conformance: golden test comparing TS tokens with `pangloss analyze-text` `span.utf16` on fixtures (mgz, swh, id; l'homme; hyphen compound) to prevent drift.

### D4. Engines and lifecycle (many projects, many languages)
- `ProjectRegistry`: key = fwdata path; `ensure(key)` lazy-starts `pangloss serve --project <fwdata> --guess=false` on first vernacular word; `lastUsed` bumps on each parse; idle sweep every 60 s stops (`shutdown` op) after 10 min idle (setting `vern.engine.idleMinutes`); at most 2 resident (`vern.engine.maxResident`), LRU eviction (cost on reload: swh 0.4 s, sme 4 s, F6); restart on fwdata mtime change; cap memory with an RSS watch (`rssMB` via `process` stats) and refuse a 3rd until one stops. Spawn with stdin kept open (spellcheck.md F1). The verdict cache is per fingerprint and survives engine stops.
- `DictionaryRegistry`: per `LangTag`; load on first use, drop after 30 min idle; downloads on demand; personal words in `<workspace>/.vern/dict/<lang>.txt` (plain list, one word per line).
- Multiple documents in different languages share engines; verdict cache key `(engine id, fingerprint|dictVersion, lang, nfd(word))`.

### D5. "Add a word / add a root" (design only, separate scope)
- Scope switch in the action: "Add to dictionary for <lang>" (non-vernacular: personal list file) vs "Add root to <project>" (vernacular).
- Add root dialog (webview): stem (prefilled, editable), gloss (analysis ws), **class** chosen from `classCatalog` (grouped by POS, with `entryCount`, and a ranked suggestion from `classificationMatrix` given the word's rejected-parse facts); optional "uninflected" signature. Required: exactly one signature id; stem validated by `validate_shape` (store's `StemValidator`).
- Storage: workspace file `.vern/lexicon/<projectGuidOrName>.lexicon.json` in PanGloss's `LexiconDocument` shape (so the engine can import it unchanged); never the fwdata or FieldWorks; one entry can feed several places: spell check (accept), analysis view hover (show gloss/class, badge "supplied"), morpheme search, and an exporter to HandAnalysisInput `Creations` for a later Motif hand-off. `sourceGrammarFingerprint` reconciliation marks entries `inactive`/`superseded` when the grammar changes or the word becomes a real entry; vern lists these in a "Supplied words" view.
- Engine need: `serve` accepts `--lexicon <file>` (load `LexiconDocument` at start) and ops `lexicon.add|update|remove|list|search`, `classCatalog`, `classify`, with `expectedRevision` conflict handling; parse results mark `supplied_root` (pg-parse::SuppliedRoot) so a verdict can say "known by supplied entry". Until then: v0 restart `serve --lexicon <file>` on each add (swh 0.4 s, sme 4 s).

### D6. UX deltas to spellcheck.md D4
- Diagnostic source `vern`; severity `Warning` for `misspelled` of any language; message names the language(s) checked ("Not in swh grammar or en dictionary"); `undecided` off by default. Status bar: `vern: swh+en | 14 misspelled | 3 skipped (lang?)`.
- Code actions: Replace with suggestion (vernacular suggestions from the wordform pack + parse check, dictionary suggestions labelled with language), Add to dictionary/root (D5), Ignore in this file, Switch language of this span (inserts `{ws=}`), Show analysis, Why not?.

## Open questions for the owner (ranked)
1. Non-vernacular engine: A (nspell in TS for v0, switch to PanGloss `analyze-text`/serve dictionary later) or B (PanGloss `analyze-text` batch from day one, no TS Hunspell), I'd choose A because analyze-text is batch-only and experimental (reloads dictionaries per spawn), while nspell is MIT, native-free and instant per word; but if the owner wants one engine only, B and file a PanGloss serve op first.
2. Language of unmarked text: A (declared only: per-file/folder map, default = project vernacular, detection only as a prompt) or B (auto-detect and apply), I'd choose A because Latin-script languages (swh/en/id) cannot be told apart by characters and PanGloss's `detection` needs >=5 Occurrences with untuned thresholds.
3. Word valid in another active language: A (valid anywhere = not flagged, like PanGloss `outcome`) or B (flag a vernacular-span word that only English accepts), I'd choose A because ADR 0012 says a contact-language hit never removes a vernacular occurrence from parsing or coverage evidence; show the language in hover instead.
4. Resident policy: A (lazy start, 10 min idle stop, max 2 projects, LRU) or B (keep every opened project alive), I'd choose A because sme costs 369 MB and 4 s to load, swh 97 MB.
5. Add-root storage and hand-off: A (workspace `LexiconDocument` JSON, exporter to HandAnalysisInput later) or B (store Motif-shaped files), I'd choose A because the engine can import it as is and Motif's contract has no inflection-class slot yet.
6. Serve supplied entries: A (new `--lexicon` flag and `lexicon.*` ops on serve) or B (restart per add), I'd choose A for the end state and B for the first demo, because pg-lexicon exists but pg-cli does not link it.
7. FieldWorks `%APPDATA%\hunspell` and `SpellingStatus`: A (read-only seed: accepted words count as ignored) or B (ignore FieldWorks spelling data), I'd choose A because it respects what the user already accepted; it never writes.
8. Dictionaries: A (download on demand with licence shown) or B (bundle common ones), I'd choose A because licences vary per dictionary and VSIX size.
9. USFM language: A (read Paratext `Settings.xml` if present, else map) or B (require map), I'd choose A with a map fallback; unverified until a real Paratext project is inspected.
10. Hyphen/apostrophe rule: A (follow PanGloss dual-role alternatives) or B (Motif ADR 0026: apostrophe joins, hyphen splits), I'd choose A so vern and `analyze-text` agree.

## Proposed issues
- vern: `LangSpan` resolvers per source (`.fw.md`, FW run ws, plain-text map, USFM). Inline `{ws=}`/`vern-lang:` markers, fixtures for code-switching.
- vern: `@vern/words` tokenizer mirrors PanGloss `SegmentationProfile` (dual-role readings, apostrophe variants). Golden test against `analyze-text` utf16 spans.
- vern: `LangChecker` interface plus nspell backend and dictionary download manager (licence display, personal word files, FieldWorks `%APPDATA%\hunspell` read-only seed).
- vern: `ProjectRegistry` (lazy start, idle stop, max resident, restart on fwdata change). Measure RSS for tam/ceb/sme as well.
- vern: Multilingual diagnostics and code actions (Replace, Switch language, Add word, Ignore). Status bar counts of skipped languages.
- vern: Add-root webview (class picker from `classCatalog`, `classificationMatrix` ranking), `.vern/lexicon/*.json` store, Motif HandAnalysisInput exporter. Blocked on the PanGloss items below.
- PanGloss: serve op for dictionary acceptance and `analyze-text` per request (resident), so a host gets vernacular and other-language verdicts in one call. Include the schema version mismatch (docs v2, help v3).
- PanGloss: `serve --lexicon <file>` and `lexicon.*`/`classCatalog`/`classify` ops from pg-lexicon; surface `supplied_root` in parse results.
- PanGloss: expose the derived Segmentation profile as JSON (`pangloss profile <ldml>`), so hosts do not re-derive it.
- PanGloss/Motif: HandAnalysisMsaSpec has no inflection-class/features slot; confirm how a supplied entry's signature maps to an MSA before the hand-off exporter.
- vern spike: wordform-pack suggestions (project wordforms as a Dictionary pack, `analyze-text` edit-distance, parse-verified). Measure on swh.

## Language share rules (#20, packages/engine/src/language/share.ts)
The 90% rule comes from PanGloss #916; this doc and #916 are silent on the edges, so vern fixes them as the simplest rule:
- An accepted word is a word a grammar or dictionary of its labelled language accepts. Unparsed, incomplete and skipped words are not counted.
- A language is primary when its share of accepted words is at least the threshold (default 0.9): exactly 90% is primary, 89.9% is multilingual.
- Otherwise the document is multilingual with every language's percentage, largest first. Equal counts keep the order given (the ordered set). A 50/50 split is therefore multilingual; no tie can reach the threshold.
- No accepted word at all is multilingual with no shares (nothing to report, no primary invented).
- A sentence takes the language with most accepted words, ties by position in the ordered set. A sentence with no accepted word is reported "(assumed) <primary>" (O25, #916): the document primary language; when the document is multilingual (or has no accepted word), the first language of the ordered set, the simplest rule consistent with O25; with no primary and an empty ordered set there is no label.
- `percent` is `n*100/total`, unrounded; callers round where they display it.
