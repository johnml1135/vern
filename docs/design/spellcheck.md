# vern research: the spell checker (2026-12-07)

> **Status 2026-12-14 (Writer wording, #279, #228).** The menu names below are the design names. The menu now says, in this order: Change to (5), Add "x" as a new word (3), Ignore "x", Add "x" to the word list, then the linguist entries Add "x" with details (for linguists), Edit the words added to the grammar (for linguists), Show the grammar's reading of "x" (for linguists). The titles are in `packages/vscode/src/spell-wording.ts`; the status chips say "not recognized" and so on, with the technical status in the tooltip.
>
> **Status 2026-12-16 (PanGloss v0.43.2, #448).** Vern keeps no verdict or correction cache and makes no preparing/slow decision of its own: PanGloss answers a repeat, stages a slow search (`ready.suggestStaging`) and says in each `suggest` reply why its screen was or was not used. Vern sends `segment` with `hyphens: "join"` and keeps no join of its own (it equals Vern's old join on every case tried, offsets included, and also joins U+2010 and U+2011). The cache sections below are the old design.
>
> **Status 2026-12-09 (Added stems, design; vern #133, PanGloss #1080, Motif #1472).** Owner rounds 3 and R4. Every unknown word in a grammar language gets "Add stem..." beside "Fix to...". A name is not special: it is an Added stem in a proper-noun class, or, when the grammar has none, in one of its noun classes. Menu order on a code action or hover for an unknown word: Fix to... (up to 5), Add stem... (up to 3, ranked), Other..., Ignore word, Edit added words... (1) Add stem choices: PanGloss proposes up to 3 stem and word-class pairs, ranked by which make the word parse (it strips inflection and guesses roots); vern asks when the menu opens, together with `suggest`, under the same deadline, and caches nothing that was stopped. Where PanGloss puts the function is its lead's call; with no such function the menu shows no Add stem entries. (2) Other...: a form with stem, word class, optional gloss and a live parse preview; it refuses to save unless the original word parses with that stem. (3) Gloss is blank unless typed; a name's gloss is the name. (4) Storage: one file per grammar, the roots file (PanGloss `LexiconDocument`, schema 2, vern #119), holding Added stems only. Edit added words... opens it. It is the file handed to Motif, which imports it as proposed lexicon entries. (5) Fix to... changes the text and Ignore word stays per document; neither touches the roots file. (6) A dictionary language keeps a plain word-list add. **Built (#133), against a stubbed PanGloss** (the `stems` shapes wait on PanGloss#1080/#1084): `SpellController.fixesFor` asks `suggest` and `SpellEngine.stemChoices` (`stems {words:[word], limit:3}`, same `timeoutMs` deadline, nothing cached) together; the menu is Fix to... (5), Add stem... (3), Other..., Ignore word, Edit added words..., and the last three entries and the Add stem ones appear only for a `notRecognized` word (a dictionary's "misspelled", a wrong-script or an incomplete word gets the old menu). Without the `stems` op there are no Add stem entries and no log line; Other... stays. Other... is prompts: class (the project's parts of speech, "not yet checked against the grammar"), the stem with a live preview (`PanGlossEngine.stemPreview`, `stems {word, stem, class}` -> `{parses, parse?}`; a "no" blocks the save, and the controller re-asks before writing), then the gloss; where `stems` is absent the preview says unchecked and the save is allowed. A proper-noun class is recognized by its part of speech's label or id (`isProperNounClass`: "proper", "name", "pn"); its gloss defaults to the name. Saving is `acceptRoots` plus `lexicon` (without it the roots are only saved), shared with the Root finder (`added-stems.ts`), then caches are cleared and the documents rechecked. Edit added words... opens `.pangloss/roots.<lang>.json`, or says none exists yet.
>
> **Status 2026-12-09 (dictionary routing, #110; owner decision 2026-12-09 Q4, decisions-1.0.md, recorded as a vern O-decision).** Routing is automatic: a span whose language vern resolves (markup, file, folder or config) and that no grammar project covers is checked with that language's Hunspell dictionary; there is no `vern.spell.languages` setting. `routedWordsOfText` takes `dictionaries: { tagOf }` (only the spell checker's quiet word reading passes it; hover, the panel and the Guide still drop such spans) and returns those words with `dictionary: true`, `lang` = the dictionary's tag and `project` = the default (else first catalog) project, whose segmenter finds the words and whose serve carries the `check`. One source per language still holds: a project language never goes to a dictionary unless `vern.spell.sources` says so. First need (the first check of such a span) offers the pinned dictionary once per language per session, licence first (`SpellDictionaries.offer`); a "Don't download" is remembered in global state and is re-offered only through "Download spelling dictionary...", a dismissed prompt is not repeated this session. A language with no pinned dictionary and no user pack is not routed: unchecked and quiet. Every installed pack not sent elsewhere by `vern.spell.sources` is passed to serve as `--dictionary`; an install clears the caches and restarts serves. Dormant until the binary takes dictionaries (`--describe` lists `serve --dictionary`, or `ready` lists `dictionaries`, #914): spans still resolve to their dictionary tag (`RoutedRead.dictionaryTags`) but are not segmented, so no engine starts for words that cannot be checked; nothing is checked, nothing is offered, and one output line per language says so.
>
> **Status 2026-12-09 (Speller 1.0 UX, #109).** Built on slice 1 below. (1) Wording by source: a grammar rejection is "not recognized by the grammar" (category `notRecognized`; suggests, never accuses), a verdict whose `source` is `dictionary` is "misspelled", `wrong-script` reads "Cyrillic а in a Latin word", `incomplete` is unchanged. A verdict with no `source` is the grammar's. (2) `vern.spell.severity.<category>` (`error|warning|information|hint|off`) replaces `vern.spell.incomplete` outright; defaults Information, Information, Information, off. Everything stays in the Problems panel, no custom decorations. (3) "Ignore word": one `pangloss-word-lists/v2` TOML file per language at `<workspace folder>/.pangloss/word-lists.<language>.toml` (accepted and ignored words, and FieldWorks' imported added words; a span with no declared language is in the project's default vernacular language; the old `.vern/spell/` and the `.pangloss/{ignore,words}.<language>.txt` lists are not read, copy their words by hand). From PanGloss v0.45.0 (#448) the lists are PanGloss's to apply: Vern sends the file with `wordLists` and reloads it when the file changes (file watcher), and the new `inputsStamp` makes the open documents check again (ADR 0005 §3). (4) `vern.spell.suggest.maxSuggestions` (10) is sent on `suggest` (the timeout setting and the cache key are gone, 2026-12-16). (5) Slow mode: when the loaded PanGloss lacks the `screen` capability, or a `suggest` reply says `screen` is not `used` or `maxEditsApplied` is 1 (absent fields on an older PanGloss: silent), `suggest` is sent with `maxEdits: 1` and each quick fix says "(slow mode: edit-1 only)". (6) Wrong-script: `check` status `wrong-script` with `fix {word, changes[{at, from, to}]}` (PanGloss #1051) gets its own category, a per-word quick fix that replaces the word with `fix.word` (no `suggest` call), and a `source.fixAll` action "Fix all wrong-script letters"; it is inert until PanGloss returns that status. `suggest` kind `script` is accepted. The older status note follows.
>
> **Status 2026-12-08 (slice 1 of #8).** The built checker does not follow the parse-and-screen design below. It uses PanGloss's service ops over the resident `serve`: words from `segment` (mode `words`, routed by span language), verdicts from `check` (batched, deduplicated, cancellable), suggestions from `suggest` (asked only when a quick fix is requested). There is no `parse` fallback and no `screen` use: a PanGloss without `check` leaves spell checking off with one output-channel line. `incomplete` words are off by default (see the 2026-12-09 note for the severity setting); a missing `suggest` or an empty answer gives no lightbulb entry (D4 stands). Case is PanGloss's `casePolicy` (`written-then-lower`), not a client retry. Cache key: grammarId, configHash, casePolicy, language set, word; only `accepted`, `misspelled` and `wrong-script` are kept. Every open document is checked in full whatever its size (2026-12-11, owner; the `vern.spell.maxWords` cap of #214 is removed): edited and visible lines first, then the rest in background batches, resuming after an edit; the status item shows progress (#225). Deferred, unchanged: tokenizer package, Why-not, persisted cache, USFM, per-file language prompts. The F-findings and D1-D5 below stay as research record. See AGENTS.md (spell layout).


Scratch and raw outputs: /tmp/claude-1000/vern-spellcheck/ (binary v0.39.17 in bin/, copy of Motif-J5-Indonesian in work/). Nothing was run in the FieldWorks project folder; the .fwdata and WritingSystemStore were copied first. Runs used `systemd-run --user --scope -p MemoryMax=4G nice -n 10`.

## Findings

### F1. `pangloss screen` is batch-only; `serve` has no screen op (superseded: v0.39.24 serve has `screen` and `check`; vern uses them and no CLI)
(Dated notes below measure the v0.39.17 CLI and its missing serve op; the status above is current.)
- Command: `pangloss screen <grammar> <wordforms.tsv> --summary-out <path> [--out <path>] [--morphemes none] [--query q.json]` (docs/formats/screen.md:5-9; flags parsed in pg-cli/src/screen_cmd.rs:569-627). Observed on v0.39.17: `--guess=false` was accepted; PanGloss #1146 removed the flag (a parse error now).
- `<grammar>` is anything `batch` reads, so the `.fwdata` directly. No separate FST compile or cache step: the cascade is built inside the run (summary `buildSeconds`). "Without --query it reports no morpheme sets and keeps no cache" (screen.md:9). The WritingSystemStore/*.ldml next to the fwdata is read by the importer (see orientation note).
- Input: UTF-8, one `wordform<TAB>count` per line (count optional), NFD-normalised by PanGloss, one writing system per run (screen.md:13-19). Output: JSONL `pangloss.screen-row` v1 `{type, index, wordform, outcome, reason?}` to `--out` or stdout, plus a required summary JSON (`counts`, `undecidedByReason`, `noByReason`, `loadSeconds`, `buildSeconds`, `runSeconds`, `build.status`, `grammar.fingerprint`, `guessRoots`).
- Resident mode: NOT available. Observed: `{"id":"1","op":"screen","word":"x"}` to `pangloss serve` returns `{"code":"unknown_op","message":"unknown op: screen"}`. serve ops are parse, generate, inventory, match, effects, shutdown (serve-protocol.md:59-100). Screen DFA tables are memoised only for the life of one run ("cost per wordform falls as the list grows", screen.md:81-82), so a resident screen would be a new PanGloss feature.
- serve gotcha (observed): if stdin is closed right after the requests (`cat req | pangloss serve`), serve prints `ready` and exits 0 with NO responses. Requests fed after a delay, with stdin kept open, are answered (the doc says EOF "exits 0 at once", serve-protocol.md:244). The TS client must keep stdin open and wait for each response. Tested with a `(sleep 0.5; cat reqs; sleep 30)` feeder.

### F2. Meaning of yes / no / undecided (and what it does NOT mean)
- `no`: the cascade (FST, edit distance 0) rejects; "a `no` is never a wordform HermitCrab parses" (screen.md:6, ADR 0017). Sound: observed 1393 of 1393 `no` words had no HC parse (serve parse, same grammar).
- `yes`: "FST accepts", an over-approximation. Observed on my 2,000 words: 607 `yes`, of which only 140 had an HC parse and 467 did not. So `yes` means "may parse", not "is a word". Motif says the same: "the grammar may parse the word; a parser can still find it has no reading" (ScreenRow.cs:6-7). Caveat: this grammar is a 76-entry toy project; the yes-to-parse ratio on a real grammar is unmeasured.
- `undecided` + `reason`: the FST cannot prove either way. Codes `construct.<name>` (e.g. `construct.phonology-rules`, `construct.unknown-character`), `budget.<name>` (e.g. `budget.construction`, `budget.screen-states`), `construct.guess-roots` (screen.md:30-32). Reasons only grow, so the client must treat unknown codes as opaque.
- `no` with `reason: "shape.invalid"`: a character the grammar's character table cannot segment. A plain `no` has no reason.
- Big trap (observed on v0.39.17; gone with PanGloss #1146, screen answers as guess-on and the summary has no `guessRoots`; a grammar with a lexical-pattern root is refused by the cascade build, so its words are `undecided` with a `construct.*` reason rather than answered either way): this project has GuessRoots on, so without `--guess=false` every row is `undecided construct.guess-roots` (2,000 of 2,000; summary `build.status: refused`). A spell checker needs `--guess=false` for any such grammar (most FieldWorks projects guess by default per serve-protocol.md:11), and then `no` is relative to guessing off (`guessRoots.effective=false` in the summary).
- Case and punctuation (observed, `--guess=false`): `kapai` yes; `Kapai`, `KAPAI`, `Langitnya` all `no shape.invalid` (character table has no capitals); `kapai.` plain `no`; `ka-pai` plain `no`; `ka'pai` `no shape.invalid`; NFD-decomposed accented letters not in the table are `shape.invalid`. The engine does no case folding, and the client must not send punctuation.

### F3. Cost (measured, toy grammar, WSL, nice 10)
| run | wall | notes |
|---|---|---|
| `screen` 2,000 words, `--guess=false` | 0.49 s (RSS 46 MB) | loadSeconds 0.095, buildSeconds 0.067, runSeconds 0.143; yes 607, no 1393 (3 shape.invalid), undecided 0 |
| `screen` 20,000 distinct words | 0.64 s (RSS 49 MB) | runSeconds 0.41, so about 0.02 ms/word marginal; startup about 0.17 s |
| `screen` 2,000 words, default guess | 0.13 s | all undecided, nothing built |
| `serve` start (ready line) | 62-108 ms (`loadMs`) | the ready line is about 16 KB of diagnostics |
| `serve parse` x 2,000 words | 128 ms total, 0.064 ms/word mean (`--timing parseMs`), max 6 ms | statuses ok; a word with `!` gets `SKIPPED` (invalid shape) |
- For real projects: serve-protocol.md:3 says 7-9 s load+compile for a 22,237-entry project; screen's cascade build time on a large grammar is UNMEASURED here (the only local fwdata with a parseable grammar is this 76-entry one; the other projects are .fwbackup).
- Conclusion: a spawn-per-request screen costs a full project load each time, so it only suits whole-document or whole-folder passes, not typing. For per-word and incremental use, resident `serve parse` is the right v0 engine: parse is exact (it gives the real answer, including `guessed`) and fast. Screen's advantage is only bulk speed (about 3x faster per word than parse here and no parse cap issues), which does not matter for a document of a few thousand tokens.

### F4. Word-forming characters and what FieldWorks / Motif decided
- FieldWorks spell menu: a word is a run of characters for which the writing system says `IsWordForming`, plus numerics and U+FFFC (Src/Common/RootSite/SpellCheckHelper.cs:301). `FwCharacterCategorizer.IsWordFormingCharacter` asks `ValidCharacters.IsWordForming`, else the ICU default (Src/FwCoreDlgs/FwCharacterCategorizer.cs). `ValidCharactersDlg` has a word-forming override list (ValidCharactersDlg.cs:486, `IsWordFormingOverride`). FieldWorks spell-checks with Hunspell dictionaries, not the parser, and "Add to dictionary" writes the project: it creates the WfiWordform and sets `SpellingStatus = correct` (SpellCheckHelper.cs:629-648). fwdata already carries `<SpellingStatus val="0|1|2">` on each WfiWordform (seen in the copy; the enum is `SpellingStatusStates` undecided/correct/incorrect, used in BrowseViewer.cs:2840 and WordBreakGuesser.cs:71). The values 1 and 2 are read here from code use; their numeric mapping is unverified.
- LDML (WritingSystemStore/<ws>.ldml): `<exemplarCharacters>` main set is the alphabet. Observed: mgz includes U+02BC (modifier apostrophe) and U+A789, swh's set is `'`, `-`, ZWJ, ZWNJ and superscript digits (`swh.ldml:9`), id is `[a-z]` with accents in `type="auxiliary"` and punctuation in `type="punctuation"` (id.ldml:1400-1403). So apostrophes and hyphens are only word-forming when the WS lists them in the main set. Inference: FieldWorks stores those non-letter entries as the word-forming overrides; verify in liblcm `ValidCharacters` (not in this checkout).
- Motif textediting ADR 0026 (the rule the editor uses): word = maximal run of word-forming characters, host-asked per writing system (default: letters, combining marks, modifier symbols; digits always); a number-only word is not asked; an apostrophe (U+0027, U+2019) or ZWJ/ZWNJ between two word-forming chars stays in the word (a default, switchable via `JoinsWords`, deliberately unlike FieldWorks); hyphens end a word; all-caps are asked like any word; supplementary-plane letters are word-forming; results key by NFC. ADR 0020 (host spell checker): host supplies one checker per writing system. `ISpellChecker` has Check, Suggest, Add, with optional Ignore; the menu shows 7 inline suggestions. A word mixing writing systems is "Mixed" (blue), never asked.
- Motif has no Hunspell for the vernacular here: the vern checker would be the first "grammar as spell checker", so ADR 0026's "ask the host" fits as one `ISpellChecker` implementation.

### F5. Motif's screen vocabulary (for matching names)
- `ScreenOutcomes` yes / no / undecided; `ScreenRow(Index, Word, Outcome, Reason)` (src/SIL.Motif.Commands/Screen/ScreenRow.cs). The interim backend maps a parse to a row and uses reasons `capped`, `timed-out`, `unsegmentable`, `failed` (ScreenInterimReasons, ScreenRow.cs:17-30), plus `no-row` when the screen wrote no row for a word (PanGlossScreenRows.cs:22). PanGloss's real codes are the dotted ones above, with `shape.invalid` as a `no`. Motif's `unsegmentable` is an undecided where PanGloss says `no shape.invalid` (a mismatch to resolve, not my area). Motif's PanGlossScreenRows requires a reason for every undecided row and reads rows "in any order" by `index`, and the `wordform` must echo the sent word exactly.
- vern should reuse these names and add its own client-side states only as a separate layer (see types).

### F6. Suggestions: honest answer
- PanGloss has no nearest-wordform or edit-distance feature. `generate` needs a root and a list of morphemes by GUID (serve-protocol.md:111) and enumerates surfaces of that morpheme sequence; it cannot answer "what is close to this word". `match` is a pattern search over a given word list.
- A possible v1 (design, not tested): candidate words from (a) the project's WfiWordform forms excluding SpellingStatus=incorrect, lexeme and allomorph forms (the same sources FieldWorks' WordBreakGuesser.cs:55-90 uses), and (b) 1-edit variants over the WS alphabet from the LDML; filter every candidate through resident `parse` and keep those with a non-guessed analysis. Cost estimate (inference from 0.064 ms/word): 1-edit of an 8-letter word with a 30-letter alphabet is about 500 candidates, about 30 ms; 2-edit is about 100k, about 6 s, so 2-edit only over the inventory, not generated strings. Rank by edit distance then by wordform frequency from the project's texts. This is the only suggestion source that is grammar-aware, and it is a TS-side feature, not a PanGloss one.
- A "why not?" action uses `pangloss why-not <grammar> <word> --expect <morphs> --json` (docs/formats/why-not.md:21-40): it needs the morph sequence the user expected, so it cannot run on a bare red word. It is a cold command (loads the grammar), no serve op. Offer it only after the user picks a candidate parse or types the expected morphs.


### F7. Screen can refuse a whole grammar (facts from the search researcher, reconciled; not measured by me)
- search.md reports: ceb copy (24k entries) is refused with `construct.overlapping-simultaneous-multi-token-focus`, so 41,748 of 41,748 types are `undecided`. sme: 2,209 types in 17 s (load 3 s, build 2 s, run 13 s), about 6 ms/type, far slower than my toy (0.02 ms/type marginal), so the toy numbers in F3 do not carry to real grammars. `batch --analyses --morph-spans` is about 5 ms/type, the same order as sme screen. My own refusal case was `construct.guess-roots` (summary `build.status: refused`), same shape: one undecided row per word, never `no`.
- Consequence: screen is an optimisation that may silently give nothing. The design must never depend on it. Rule: screen is never required; parse (serve) is the source of truth.

### Fallback decision (replaces the screen-first branch in D5)
1. Primary, always: resident `serve parse` per distinct wordform (cache by fingerprint). Interactive path (typing, open file under about 300 new types): parse only. On sme-like costs (about 5 ms/type) 300 types is 1.5 s in the background, 25 per tick.
2. Bulk (more than 300 uncached types, e.g. first open of a long file or a folder sweep): run ONE screen; read `summary.build.status`. If `built`, take its `no` rows as final (sound) and parse only `yes`/`undecided` rows. If `refused`, or `counts.undecided / total > 0.9`, mark `screenUseless` for this fingerprint in the cache (so it is not retried until the grammar or PanGloss version changes) and parse everything.
3. Shared index: for a folder or project-wide pass, one `batch --analyses --morph-spans` run per (fingerprint, corpus word list) writes a word index that morpheme search also reads; the spell checker takes `analysed` / `guessed` from it and the verdict cache is seeded from it. Use it when the search feature already built one for the same fingerprint (cache hit costs nothing), or for sweeps over about 2,000 types; do not run it for single-file typing, where serve parse is cheaper and fresher. This is the Motif interim design too (FullParseScreenSource, one `pangloss batch` over the corpus, cached by grammar, corpus and parser build: ScreenSource.cs).
4. Parse limits: a CAP, TIMEOUT or MEMCAP word is `undecided` with the status as reason, not `rejected` (matches Motif's `capped`/`timed-out`).
Engine interface addition: `caps.screenWorks: 'unknown' | 'yes' | 'refused'` set from the first screen summary, and `index(words): Promise<Map<string, ParseVerdict>>` for the shared batch index. Status bar shows "screen not used (reason), using parse" so the user knows why a sweep is slower. Open question 1 stands, with the answer sharpened: A (parse is primary, screen optional) is now required, not just preferred.

## Proposed design

### D1. Engine interface (TS)
```ts
type ScreenOutcome = 'yes' | 'no' | 'undecided';
// PanGloss reason codes are open-ended strings: 'shape.invalid', 'construct.*', 'budget.*'.
interface ScreenRow { index: number; wordform: string; outcome: ScreenOutcome; reason?: string }
interface ScreenSummary { pangloss: string; grammarFingerprint: string;
  build: { status: 'built' | 'refused'; reason?: string };
  counts: Record<ScreenOutcome | 'total', number>; loadSeconds: number; buildSeconds: number; runSeconds: number }

type ParseStatus = 'ok' | 'CAP' | 'MEMCAP' | 'TIMEOUT' | 'SKIPPED';
interface ParseVerdict { word: string; status: ParseStatus; analysed: boolean; guessed: boolean; workSteps: number }

// What the extension needs from the engine. v0 = CLI; later WASM, same interface.
interface SpellEngine {
  readonly caps: { residentScreen: boolean; residentParse: boolean };
  open(project: { fwdata: string; vernWs: string }): Promise<{ fingerprint: string; loadMs: number }>;
  screen(words: string[], signal?: AbortSignal): Promise<{ rows: ScreenRow[]; summary: ScreenSummary }>; // spawn per call in v0
  parse(word: string, signal?: AbortSignal): Promise<ParseVerdict>;                                      // resident (serve)
  close(): Promise<void>;
}

// vern's own verdict, one per distinct wordform, what the cache stores
type SpellState = 'ignored' | 'unknown-char' | 'rejected' | 'known' | 'guessed' | 'plausible' | 'undecided' | 'pending';
interface SpellVerdict { state: SpellState; reason?: string; screen?: ScreenOutcome; parse?: ParseVerdict; via: 'ignore' | 'screen' | 'parse' | 'case-fold' }
```
Mapping (resident parse as primary, screen as bulk prefilter):
- not word-forming / number only: no token. Contains a char outside the grammar table (`no shape.invalid` or parse `SKIPPED`): `unknown-char`. Other `no`: `rejected`.
- parse analysed and not guessed: `known`. Parse analysed and `guessed`: `guessed`. Screen `yes`, no parse yet or parse found nothing: `plausible`. `undecided` or parse CAP/TIMEOUT/MEMCAP: `undecided` (keep the reason).
- Case: PanGloss is case-sensitive (F2). If the exact form is `rejected`, retry `lowercase(word)` (and the WS-specific `toLocaleLowerCase(lang)`), then report `known` with `via: 'case-fold'`. Never lower-case first: a grammar may have capitals.

### D2. Tokenizer (TS), proposed
Inputs per writing system, from `<ws>.ldml` (main + auxiliary exemplar sets) and the fwdata: `extraWordForming: Set<string>` (non-letter code points in the main exemplar set: apostrophe, U+02BC, hyphen, ZWJ/ZWNJ, superscript digits), `joiners` default `'`, U+2019, U+02BC, ZWJ, ZWNJ.
```ts
const letter = /[\p{L}\p{M}\p{Lm}\p{Sk}]/u;           // ADR 0026 default: letters, marks, modifier symbols
function* tokens(text: string, ws: WsRules): Generator<{ start: number; end: number; text: string }> {
  // walk code points (not UTF-16 units: supplementary-plane scripts)
  // form(cp) = letter.test(cp) || /\p{N}/u.test(cp) || ws.extra.has(cp)
  // join(cp) = ws.joiners.has(cp) && form(prev) && form(next)   // "don't" / "ng'ombe" one word
  // a token = maximal run of form() or join(); hyphen ends a word unless ws.extra has it
  // drop tokens with no \p{L} (numbers); strip nothing else; NFC for display, NFD is PanGloss's job
  // offsets are UTF-16 (VS Code Range) while iterating by code point
}
```
Rules: an edge apostrophe is punctuation (a quote) unless the WS lists it as a letter: strip a leading or trailing joiner unless the exemplar set has it as a word-edge letter (glottal stop `'` is common in Bantu and Austronesian orthographies, so this must be a per-WS toggle, default on only for letters listed in the LDML main set). Do not split by whitespace first; do not lower-case in the tokenizer. The same function must serve the Guide (`.v` spans) and USFM.
Verification on real data: the tokenizer should be tested against the LDML sets for mgz, swh and id in the sample project (done above only by inspection).

### D3. Which documents, which language
| source | checked text | language/WS |
|---|---|---|
| plain text (`.txt`) | all of it | `vern.spell.writingSystem` per workspace, or per-glob map; default: the first CurVernWss in the linked fwdata (seen: `<CurVernWss><Uni>id</Uni>`) |
| Markdown (`.md`) | none by default (it is mostly analysis language); opt-in per folder | same map |
| `*.fw.md` Guide (`fwmd: 1`) | spans `[...]{lang=<tag>}`, `{.v}` / `{.a}` (the front matter's `vernacular:` / `analysis:` tag) and `::: {lang=..}` divs; unmarked text is in no language and falls to the folder, config and default sources (FWMD, #316); skip code and `motif-*` fenced blocks | from front matter |
| USFM (`.sfm/.usfm/.usx`) | verse and paragraph text; skip `\id \h \toc \mt` headings by default (opt-in), `\f..\f*`/`\x..\x*` notes (opt-in), markers, `\v` numbers, `\w word|lemma\w*` check the word only | NOT in the file; Paratext's Settings.xml sits beside the book files and names the language (`LanguageIsoCode`), unverified here; fall back to the map |
Settings proposal: `vern.project` (path to a .fwdata, else a quick pick of `ProgramData/.../Projects`), `vern.spell.enabled`, `vern.spell.languageMap` (glob to WS id), `vern.spell.severity` `{rejected, unknownChar, guessed, undecided}`, `vern.spell.includeUndecided` (false), `vern.spell.foldCase` (true), `.pangloss/word-lists.<language>.toml` in the workspace (never in the FieldWorks folder), `vern.spell.importFieldWorksStatus` (read-only seed from `SpellingStatus`).

### D4. VS Code UX
- Diagnostics (source `vern`; the code is the reason): `rejected`: Warning (default; the grammar being incomplete is the usual cause, so not Error), message "Not parsed by the grammar" with the reason; `unknown-char`: Warning, "Character X is not in the grammar's alphabet", range on that character; `guessed`: Information, "Root not in the lexicon (guessed)"; `undecided`: off by default (Hint when on), message "Grammar cannot decide (<reason>)"; `plausible`/`known`/`ignored`: none. Add tag `unnecessary`: no. Source it as "vern spell" so it does not mix with Hunspell checkers.
- Code actions on a diagnostic: Show analysis (opens the analysis view for the word, hands off to that feature), Why not? (asks for the expected morphs via a quick pick, then runs `why-not --json` and shows the first failing constraint), Add to ignore list (workspace file; with an option "Also write to FieldWorks later" left out: the demo never writes the project), Add all words of this session, Replace with <suggestion> (only if F6's v1 exists; otherwise absent, and the action menu says nothing rather than "No suggestions").
- Status bar: `vern: <project> | N rejected | U undecided` with a spinner when pending; click opens a quick pick: project, language, severity, restart engine.
- Avoid re-screening: cache key `(grammarFingerprint, engineVersion, ws, guess=false, nfd(word))` to `SpellVerdict` in an in-memory `Map` plus `globalStorageUri` JSON (LRU capped, e.g. 200k entries). `grammarFingerprint` is the summary's `sha256` of the fwdata bytes (screen) or a hash of fwdata `mtime+size` (serve has none; hashing a large fwdata on every change is expensive, so use mtime+size to key and hash lazily). Ignore-list changes affect only the `ignored` state, not the cache. Tokenise only changed lines (VS Code gives the change ranges), dedupe distinct wordforms, send at most 25 per tick, debounce 300 ms after typing, cancel on further edits. A fwdata change (FieldWorks saved) restarts serve and clears the cache for that fingerprint.

### D5. Sequence (document open to diagnostics)
```
onDidOpenTextDocument(doc)
  -> if !enabled(doc) return
  -> ws = resolveWs(doc)  [settings map | fw.md front matter | project default]
  -> spans = extractSpans(doc)            // plain: whole text; fw.md: .v spans; usfm: verse text
  -> toks = spans.flatMap(s => tokens(s, wsRules(ws)))     // D2; keeps (start,end) in doc offsets
  -> distinct = unique(toks.map(t => nfc(t.text)))
  -> hit = distinct.map(cache.get)        // keyed by fingerprint + ws + word
  -> engine.ready? no: status bar "loading grammar", await engine.open(project)   // serve; 0.1 s toy, 7-9 s large
  -> misses = distinct.filter(!cache.has && !ignored)
  -> if misses.length > 300 (whole file first open): rows = engine.screen(misses)   // one spawn, 'no' rows final
        for 'yes'/'undecided' rows and every word the cursor sees first: engine.parse(w)    // resident
     else: for w of misses: engine.parse(w)                                   // 0.064 ms toy
  -> for a 'rejected' word with a capital: retry lower-case (D1)
  -> cache.set(...)
  -> diagnostics.set(doc.uri, toks.map(toDiagnostic))     // D4 table
onDidChangeTextDocument -> re-tokenise changed line ranges only; diff against cache; cancel in-flight; same pipeline
onDidChangeConfiguration / ignore file change / fwdata change -> invalidate affected verdicts, re-run visible docs
onDidCloseTextDocument -> diagnostics.delete; keep cache
```

## Open questions for the owner (ranked)
1. Resident engine: A (v0 spell check on resident `serve parse`; screen only for whole-corpus passes) or B (wait for a PanGloss resident `screen` op), I'd choose A because serve parse is exact, 0.064 ms/word and already resident; screen has no resident mode and a `yes` is only "maybe" (467 of 607 yes had no parse).
2. Meaning of a red word: A (it is "not parsed by the grammar", Warning, not "misspelled") or B (call it a misspelling), I'd choose A because a grammar under construction (the demo's audience) will reject real words, and `no` is sound only for the grammar, not for the language.
3. Guessing projects: A (force `--guess=false` for screen and parse and show a banner) or B (keep the project's guess setting, so everything parses as `guessed`), I'd choose A because with guessing on every row is `undecided construct.guess-roots` (observed) and nothing is checkable.
4. Suggestions in v0: A (none, no action shown) or B (TS-side edit-distance candidates verified by parse, F6), I'd choose A for v0 and B in a later slice because PanGloss has no suggest feature and B needs the wordform inventory, a new cost budget and ranking.
5. Add to ignore: A (workspace ignore file only, plus read-only import of FieldWorks `SpellingStatus`) or B (also write the FieldWorks wordform), I'd choose A because the demo never writes the project (CONTEXT rule); FieldWorks itself writes `SpellingStatus=correct` on "Add" (SpellCheckHelper.cs:648).
6. Case: A (try exact, then lower-case) or B (send as typed), I'd choose A because the engine is case-sensitive and `Kapai` is `no shape.invalid` in a lower-case-only table (observed).
7. Which files: A (plain text and `.fw.md` `.v` spans only for v0, USFM next) or B (USFM from the start), I'd choose A because Guide files are the product's core and the language is in their front matter; USFM needs a Paratext settings reader (unverified) for the WS.
8. Apostrophe and hyphen: A (follow the LDML main exemplar set) or B (always join apostrophes like Motif's `DefaultJoinsWords`), I'd choose A because glottal-stop orthographies differ from quote use and the LDML is the project's own declaration; B as the fallback when the LDML lists neither.

## Proposed issues
- Tokenizer package `@vern/words`: word rules from LDML + ADR 0026 defaults. Pure TS, code-point walker, UTF-16 offsets; fixtures from mgz, swh and id LDMLs, FieldWorks apostrophe cases.
- Spell engine interface and serve client. Resident `parse` over JSONL with stdin kept open (EOF-before-answer trap), `--guess=false`, timeouts, restart on fwdata change; `screen` spawn client for bulk.
- Verdict cache. Key `(fingerprint, engineVersion, ws, nfd(word))`, LRU on disk, invalidation on grammar change and settings.
- Diagnostics provider for plain text and `.fw.md` `.v` spans. Severity mapping, status bar, code actions (Show analysis, Add to ignore); front-matter WS resolution.
- Why-not action. Quick pick for the expected morphs, run `pangloss why-not --json`, show the first failing constraint (cold command; check cost on a large project).
- PanGloss request: serve `screen` op (resident screen) and `case`/word-edge guidance. File on PanGloss with the 2,000-word measurements; also ask whether serve should answer already-queued requests when stdin hits EOF.
- Suggestions spike (later). Edit-distance candidates over the wordform inventory filtered by parse; measure on a real grammar.
- USFM adapter (later). Verse-text extraction and Paratext Settings.xml language lookup.
