# Morpheme search: research for vern (2026-12-07)

Status (2026-12-28, #524): PanGloss answers morpheme search. Vern sends the typed items as a `motif.query.v2` `or` to the `queryWords` serve op in chunks while it reads files, in one pass, and shows confirmed, no and undecided answers; it has no screen, confirm phase, query compiler or `maybe` of its own. Everything below is the dated record.

Status (2026-12-11, #217): the workspace search no longer takes the first 20000 words of a whole-corpus read. It streams one file at a time, drops words outside the project's scripts before the screen, screens new wordforms in batches, and reports every limit it hit with the `vern.search.*` setting to raise (see AGENTS.md, search). The cap discussion below predates this.

Status (2026-12-11, #221 #220 #227): the screen and the parse are two phases of the stream. Every file is read and screened first (cheap: about 1 ms a word); then every survivor is parsed, most frequent first, with progress and a cancel that keeps what was parsed. Measured on the tam sample grammar and the pinned v0.39.31: about 25-40 ms a parse; the root செல் has 100 survivors of 30,188 words (4 s, 3 confirmed); the suffix `ான்` has 11,750 survivors (973 confirmed, 296 s). Full parse streamed was chosen over a "Parse the other N" action because results appear as they are parsed, a stop loses nothing, and the survivors are settled by an untraced parse (`readings`, ids only) with a trace only for the confirmed words. After that change (pinned v0.39.31, 27,048 words): root செல் 22 s, suffix `ான்` 152 s for 10,778 survivors, against 296 s with a trace per survivor. The headline is the coverage ("Searched N of M words in X of Y files"), each answer is counted in words and tokens, and the hits export as TSV (copy) or CSV (save).

Status (2026-12-09): vern now screens through the `screen` op on `pangloss serve` (v0.39.24), not the `pangloss screen --query` CLI this report measured; the CLI adapter is deleted. The request is `{op:"screen", words, queries:[{name, objects:[{kind,id}]}]}`; each row answers `maybe`, `no` or `undecided` per query, a refused query carries the build's code, and a request stopped by a bound or by `cancel` keeps `stopReason` and is an error in vern, never read as `no`. `PanGlossEngine.screen` batches 2000 words / 800,000 bytes per request. The measurements below are from the CLI and stay as dated notes.

Sources: Motif origin/main seed-main (`M:` = /home/johnm/work/motif.worktrees/seed-main), PanGloss seed-main 6ce353334 (`P:`), v0.39.17 binary run on COPIES in /tmp/claude-1000/vern-search/work. Nothing unverified is unmarked.

## Findings

### 1. Headline: Motif "morpheme search" is NOT built on `screen --query`
- `screen --query` (marks) is the **Affected Set** engine: "does a grammar object (root/affix/rule/class/...) possibly take part in this word's parse". Motif uses it only from `M:src/SIL.Motif.Commands/Affected/MarkedScreenSource.cs` and `Queries/Subjects/AffectedSubject.cs` (what a Trial/Draft change touches). Issue #699 (closed) frames it exactly so: "which of these words MAY contain X ... not returned means HC has no analysis that uses X" (`gh issue view 699 -R sillsdev/PanGloss`).
- Motif's corpus morpheme search (`realizes`, `morph`, `seq`, `only-via`) runs a **full PanGloss parse of every word type once** (`pangloss batch --analyses --morph-spans`, PanGloss >= v0.34.0), caches it as a "parse index" (`SIL/Motif/cache/realizes-parse-index`, keyed by grammar content + word types + PanGloss build, 384 MiB / 48 files LRU), then answers queries from that cache. About 5 ms per word type; first query "takes minutes on a large grammar", later ones seconds (`M:src/SIL.Motif.Help/Content/en/commands/query-corpus-forms.md:22`, `docs/corpus-queries.md` "Build the parse index").
- Phonological patterns (`phon`, `env`) go to PanGloss `serve` op `match` (ADR 0036 D4; `query-corpus-forms.md:8-12`). Need a grammar (`--at file:x.fwdata`), else `query.phon-needs-grammar`.
- So the brief's chain "corpus -> screen --query -> confirm by parse -> results" is the Motif **Affected Set** chain, not the search chain. Search chain is: corpus -> (pangloss batch parse index, cached) -> predicate over readings; or corpus -> `serve match` for phonology.
- Consequence for vern: a v0 morpheme search can be the same two-step without screen at all: parse every word type once with the engine (we already need that for the analysis view), keep readings with morph spans in memory/disk, filter in TS. `screen --query` becomes a speed-up (skip words that cannot contain X) only for big corpora.

### 2. Motif Query v2 (ADR 0036, `M:docs/adr/0036-motif-query-v2-is-one-json-ast-with-a-text-and-a-builder-view.md`)
- Three faces, one AST: JSON for agents, text for people, builder for the window. Version string `motif.query.v2`. Generated schema golden: `M:tests/SIL.Motif.Tests.Contract/Golden/query.schema.json` (24 KB, draft JSON Schema with `$defs.expr`, `$defs.field`, `x-columns`), served by `motif query --schema` and MCP `motif_query_schema`; code `M:src/SIL.Motif.Contract/Query/{QueryExpr,QueryDocument,QueryExprText,QuerySchema}.cs`.
- Document (top level): `from` (`forms|stems|uses|objects|wordforms` in the golden; the new CLI subject is `words`, see below), `where` (an expr), `at`, `vs`, `sort[{field,dir}]`, `limit`, `group[]`, `minCount`, `examples`, `ids`, `fold`, `distinct`, `score`, `segmentTest` (`engine|identity`), plus hypothesis-testing extras (`change`, `exceptions`, `context`, `members`, `evidence`) that vern does not need.
- **Expr node kinds** (closed set; `QueryExpr.cs`, schema `oneOf`):
  - Boolean: `{"and":[expr,...]}`, `{"or":[...]}`, `{"not":expr}`.
  - Field predicate `{"field":col,"op":op,"value":v}`. Ops: `eq ne in nin lt gt has regex contains exists`. `regex` anchored both ends, `contains` unanchored, both NonBacktracking, <= 4096 chars. Column types text/set/numeric (`x-columns`); op/type mismatch is a typed refusal.
  - Pattern kinds run by PanGloss: `{"phon":"C V C V"}`, `{"env":"[+voice] / # _ V"}`.
  - Morpheme kinds: `{"realizes":{"morpheme":..,"tier":"attested|possible|generated"}}`, `{"only-via":{"entry|msa|form":guid}}`, `{"morph":"sfx:-an"}`, `{"seq":{"items":[..],"adjacent":bool}}`, and C# `QueryVs` (`vs.morph(...)`, compare two grammar states).
  - `morph`/`seq` item grammar: `entry:ID msa:ID form:ID`, bare guid, `root:FORM pfx:FORM sfx:FORM` (needs project), `text:SURFACE`, `root.class:CATEGORY`, or a class/gloss token such as `CAUS` (`QueryExpr.cs` QueryMorphIs doc).
- **Text form** (`QueryExprText.cs:11-30`): `field op value` joined by `and`/`or`/`not`/parens; `not` > `and` > `or`; value is a bare word or `"quoted"`; list ops take comma lists. Op spellings: `is/=`, `not`, `in`, `not in`, `has`, `matches` (regex), `~`/`contains`, `<`, `>`, `exists`, `missing`. Function-style predicates inside the same text: `phon(...)`, `env(...)`, `morph(...)`, `seq(...)`, `realizes(...)`. Lossless round-trip with JSON is a stated invariant (D1).
- CLI shapes: `motif query --corpus words.tsv forms where '<expr>' --at file:p.fwdata [--project p.fwdata] [--json]`; `--query-json file|-`; `--schema`; `--values` (live completion values). The `forms ... --corpus` spelling is being retired for `motif query words --in corpus:<paths>|file:<tsv>|texts --where '<expr>' --select ... --group ...` (`M:docs/corpus-forms-to-words.md`; MCP `motif_query` with `from: words`). Not run by me (no Motif build); text from help pages.
- **Real example queries** (text form; all from Motif docs/help, forms are Motif's own illustrations):
  1. Words with a morph: `morph(sfx:-an)` or `morph(msa:<guid>)`. Plural suffix = whatever entry/msa the grammar names it by; exact rows = word types whose readings use it.
  2. Verb with prefix X and suffix Y: `seq(pfx:me, sfx:-kan)` (gaps allowed); `seq(pfx:me, sfx:-kan, adjacent=true)`; add `and morph(root.class:Verb)`.
  3. Stem + two affixes in order: `seq(root:kib, CAUS, RECP)` (`docs/corpus-queries.md` "Find words").
  4. Any surface rendering of a morpheme: `realizes(entry:<id>:<msa>, attested)`; `not realizes(...)` refused unless the set is complete (D6).
  5. Phonology: `phon(Stop V Stop V)`; `env([V] / # _ Stop) and tokens > 2`; `env(/p/ / [V] _ [V])` (intervocalic p).
  6. Surface-only (no grammar): `form ~ ".*ing$"`, `form matches "me.*kan"`, `parse.state = none and final:3 = "ing"`, `tokens > 2 and shape matches "CVCV.*"`.
  7. Counting: `--group suffix:aan|an|in,parse.state --sum tokens`; `--count-by morph-seq` lists distinct morph chains with types/tokens/examples.
- End to end in Motif: corpus source (word list / weights json / folder of .txt / project Texts / project corpus Sources) -> word types with counts -> if the query needs readings, parse index (PanGloss batch, cached) -> predicates evaluated in C#; `phon/env` sent to `serve match` -> rows (form, tokens, parse.state, readings, optionally `+parses` morphs `{text, entry, msa, form}` ids) -> `matched`, `totals{types,tokens}`, cursor paging, 8 KB page budget, `--out` for everything (`query-subject.md:22`).

### 3. PanGloss side
(Dated: the CLI below is what was measured; vern now uses the `screen` serve op, see the status line at the top.)
- `pangloss screen <grammar> <words.tsv> --summary-out s.json [--out rows.jsonl] [--query q.json]` (`P:docs/formats/screen.md`, `P:rust/crates/pg-cli/src/screen_query.rs`).
  - Input TSV `word<TAB>count`. Row: `{index, wordform, outcome: yes|no|undecided, reason?, queries:{name: maybe|no|undecided}, uses:[names], affected, queryReasons}`.
  - Query file IS documented, in prose only: `{"schema":"pangloss.screen-queries","schemaVersion":1,"queries":[{"name":"..","objects":[{"kind":"root|affix|compound-rule|compound-default|phon-rule|natural-class|environment|feature","id":"<guid>","mayBeAbsent":false}]}]}`. Objects are ORed. Ids are FieldWorks guids: `root` = LexEntry guid, `affix` = MSA guid or LexEntryInflType guid. No JSON Schema file for it (grep of `P:docs` found none; `--describe` has a one-line summary at `surface.rs:899`). Unknown kinds answer `mark.unknown-kind`, never error.
  - Marks are guid-level, one-sided (`no` is sound, `maybe` needs HC). It cannot express forms, glosses, position, order (`seq`), counts, or POS-after-derivation (#700), reduplication (#701). Compound marks still wide (#832, #749, #762).
  - Cost model in docs: ~89 followed queries per million words (answer memory), env gate #839.
- serve ops (`P:docs/formats/serve-protocol.md`, `serve_match.rs`, `serve_effects.rs`): `parse`, `generate`, `inventory`, `match`, `effects`, `shutdown` (confirmed via `--describe` -> `interfaces.serveOps` keys `effects generate inventory match parse`).
  - `match`: `{"id","op":"match","pattern":"[V][C]#","words":[..]|"wordsFile","boundaryMarker?","maxWords","maxMatchesPerWord","segmentTest":"engine|identity"}` -> per word `status ok|unsegmentable|incomplete`, `matches[{segments:[s,e),offsets,left,right}]`. Pattern syntax: `[Class]`, `[+f -f]`, `[alphaF]`, `/x/`, `( )*`, `#`, `+`, and `target / left _ right` environments. `inventory` lists class tokens and features for completion. This is exactly Motif `phon`/`env`, so vern can send phon/env straight through with no translation. Tested here: `[V][C]#` on 3 words returned spans in one response.
  - `effects`: which phonological rules can change a morpheme (grammar debugging, not search). Not needed for v0.
- What Motif translates vs what PanGloss accepts directly: PanGloss accepts raw pattern text (`match`) and guid-object marks (`screen --query`). Motif owns the AST, text parser, column semantics, boolean algebra, grouping, counts, Texts joins. PanGloss does not understand `morph/seq/realizes`; Motif evaluates them over parse-index readings.

### 4. Corpus: where words come from, size, speed
- Words live in the `.fwdata` in two forms and Motif also takes plain files:
  - `WfiWordform` objects (`<Form><AUni ws=..>`): FieldWorks' wordform inventory. Present in real projects, absent in some (the sme grammar copy has 0, Indonesian sample has 70, ceb 44,163).
  - Texts: `StTxtPara` -> `<Run ws>` contents, tokenised into `Segment`s (analysis occurrences) with `WfiAnalysis`/`WfiMorphBundle` for stored analyses (sizes below). Motif's `--in texts` reads these (project Texts); `+positions` gives `<segment guid>:<index>` per analysis use, so click-to-open can link to Interlinear.
  - Workspace files (a `.txt` / word-list TSV in VS Code) are the other source, as Motif `--in corpus:` / `file:` (D10 "runs without a project"). Both are needed for vern: project Texts (default) and workspace files (outside FW).
- I tokenised by hand (regex over `StTxtPara` runs) only to get test lists; vern must use Motif's/FW's rules. Unverified: how Motif tokenises Texts (not read).
- Measured sizes (copies; counts by grep of `<rt class=`): Motif-J5-Indonesian 7 MB (70 WfiWordform, 54 WfiAnalysis, 123 bundles, 76 entries); sme 25 MB (391 StTxtPara, 981 Segments, 12,427 entries, 0 wordforms; 2,209 word types, 16,245 tokens); ceb 167 MB (44,145 StTxtPara, 45,573 Segments, 24,191 entries, 44,163 wordforms, 41,748 text word types, 235,744 tokens, 15 Texts).
- Measured screen speed (v0.39.17, 4 GB cap, nice 10, `--guess=false`, a flag PanGloss #1146 removed: screen now answers as guess-on. A grammar without lexical patterns gets the same answers as guess off. A grammar with a lexical-pattern root is refused by the cascade build (PanGloss serve-protocol.md, v0.39.29: the cascade "refuses lexical-pattern roots"; every word is `undecided` with a `construct.*` reason, and a serve `suggest` says `screen: "refused"` at edit 1), so it never gets a decided answer that guessing could change; the old `GuessRoots` refusal `construct.guess-roots` is gone):
  - Indonesian, 70 words: all 70 decided (69 yes, 1 no) in 0.08 s run. One affix query (`me-` msa `ed253a2a...`): 69 `maybe`, 1 `no`, build 0.18 s; toy grammar so precision uninformative. Warnings: circumfix halves missing (importer diagnostics on stderr).
  - sme, 2,209 types, 1 screen + 5 queries (3 affix, 2 root): wall 17.4 s = load 2.8 s + cascade build 1.8 s + run 12.7 s (the run includes each query's marked screen, 1.1-4.6 s build each). Results: screen yes 267 / no 1,942; affix queries maybe 119, 6, 1; roots 0. (A root with 0 maybes in text is expected.) Note: this is mostly build cost; per word cost falls with list size (doc), but small corpora do not benefit.
  - **ceb (real 24k-entry grammar): the cascade is REFUSED** (`construct.overlapping-simultaneous-multi-token-focus`), so all 41,748 words are `undecided` for the screen and every query. Load 3.3 s, run 0.1 s. So on a real grammar the FST screen may be useless today; the parse-index route works regardless (but costs ~5 ms/type = about 3.5 min for ceb texts, estimate not measured).
  - Parse cost for confirmation: serve doc says parse 70-90 ms per word and load+compile 7-9 s on a 22k-entry project (`serve-protocol.md:3`). I verified `serve` start + one parse + `match` answered in a few seconds on the Indonesian copy; no timing taken.
- Speed summary for design: surface-only filters = instant in TS; `match` = fast (batch of 100k words per request, 10 s/word default timeout); screen marks = seconds for thousands of words, unusable on grammars the cascade refuses; full parse = minutes per 40k types, cacheable.

### 5. Gaps found
- Morph spans (`morphSpans` with segment/byte spans and `text`) exist in `batch --analyses --morph-spans` (`P:docs/parse-analysis-format.md:45-71`) and for `generate` with `trace`. Whether `serve` `parse` returns them: not found in `serve-protocol.md`; unverified. KWIC highlighting of the matched morph inside the word needs them. (The orientation note says serve parse results carry morph-id signatures only.)
- No JSON Schema for the screen-queries file.
- Motif's query code is C#; the schema is the only portable artifact. There is no TS evaluator.

## Proposed design

### Views
1. **Search view (webview)**: top bar = text box (Motif text syntax) with a toggle to a builder (rows of `field op value`, `morph` picker with entry autocomplete, and/or/not groups). Both read/write the same AST. Presets chips ("words with this affix", "prefix + suffix", "vowel pattern"). Source selector: Project Texts | Workspace file(s) | Word list. Scope badge: grammar + parse index state ("parsed 41,748/41,748", "stale").
2. **Results**: three levels, switchable: Words (type, count, readings) -> Morphemes (group by matched morpheme/entry+msa, types/tokens) -> Occurrences (KWIC). Counts everywhere as types/tokens. Row shows the morph breakdown with the matched morph highlighted (needs spans) and refusal/warnings Motif-style (e.g. "set not complete").
3. **KWIC**: one line per token: left context | word | right context, sentence position, text name; click opens the occurrence in the editor/interlinear view (from `StTxtPara` offset or `Segment` guid; workspace files by file:line:col via `vscode.open` with a selection). Sort by left/right word.
4. Results panel read-only; never writes to FieldWorks (owner rule).

### Data flow
```
source -> tokenizer (vern, TS) -> word types + counts + occurrences (offsets)
   -> surface predicates (TS evaluator over AST)            [instant]
   -> phon/env -> engine.match(pattern, words)               [serve match]
   -> morph/seq/realizes -> readings cache (engine parse)    [serve parse, background, persisted]
   -> optional prefilter: screen --query marks (maybe/no)    [later; only if cascade builds]
   -> rows -> grouped by morph / occurrences
```
Cache the readings per (grammar fingerprint, word) on disk under the extension's storage (never in the FW project).

### TS types (sketch; mirrors motif.query.v2 subset)
```ts
type Op = 'eq'|'ne'|'in'|'nin'|'lt'|'gt'|'has'|'regex'|'contains'|'exists';
type Expr =
  | {and: Expr[]} | {or: Expr[]} | {not: Expr}
  | {field: string; op: Op; value?: string|number|boolean|string[]}
  | {phon: string} | {env: string}
  | {morph: string}                                   // 'sfx:-an' | 'entry:..' | 'CAUS' | 'text:..'
  | {seq: {items: string[]; adjacent?: boolean}};
interface QueryDoc { version: 'vern.query.v0' /* or motif.query.v2 */; from: 'words'|'tokens';
  where?: Expr; sort?: {field: string; dir?: 'asc'|'desc'}[]; limit?: number; group?: string[]; }
interface SearchEngine { // part of the one TS engine interface
  match(pattern: string, words: string[], opts?: {segmentTest?: 'engine'|'identity'}): Promise<MatchResult[]>;
  parseMany(words: string[]): AsyncIterable<WordReadings>;   // morph ids + spans
  screenMarks?(words: string[], queries: ScreenQuery[]): Promise<MarkRow[]>; // optional
}
interface ScreenQuery { name: string; objects: {kind: string; id: string; mayBeAbsent?: boolean}[] }
interface Occurrence { word: string; text: string; left: string; right: string; source: {kind:'fw'; segmentGuid: string; index: number} | {kind:'file'; uri: string; line: number; col: number} }
```

### Reuse Motif's schema?
- Option A (recommended for the demo): **vendor `query.schema.json` and the text grammar as the contract, implement a subset** (`and/or/not`, field predicates on a small `words`/`tokens` column set, `phon`, `env`, `morph`, `seq`), refuse the rest with Motif's refusal codes (`query.not-yet-available`). Reasons: free validator and completion shape; the same query pasted into the Motif CLI/Guide `motif-query` block gives the same answer; the builder can be generated from `x-columns`. The schema is JSON and copyable (24 KB), but note `from` still lists `wordforms` and the code moved to `words`, and reserved kinds changed between ADR and code (none reserved now): pin a Motif sha.
- Option B: own tiny AST. Cheaper to start, diverges, loses the "same query in Guide" story.
- Either way keep the TS evaluator separate from the engine so WASM can swap in (CONTEXT: one engine interface).

## Open questions for the owner (ranked)
1. Search chain: **full parse index (like Motif) or FST screen first**, I'd choose full parse index with disk cache, because the screen is refused on the one real grammar I tried (ceb, 24k entries) and gives guid-level marks only, while the parse is exact and we need parses for the analysis view anyway.
2. Query contract: **reuse motif.query.v2 (vendor the schema, subset) or own AST**, I'd choose vendor+subset, because the same text/JSON works in Motif and the Guide, and the schema generates the builder.
3. Corpus: **project Texts plus WfiWordforms, or also workspace files** at v0, I'd choose project Texts first with workspace files as a second source (same tokenizer, KWIC links to file:line), because Texts carry stored analyses and click-to-open for free.
4. Who evaluates the AST: **TS in the extension or shell out to the Motif CLI** (`motif query ...`), I'd choose TS (Motif is a .NET build, not bundled, not WASM, and the owner wants PanGloss alone), accepting a feature subset.
5. Morph spans for highlighting: **require `serve parse` to return morph spans, or fall back to `batch --morph-spans`**, I'd choose ask PanGloss for spans on serve parse, because KWIC without a highlighted morph is weak; fall back to whole-word highlight meanwhile.
6. Builder UI: **text box + builder at v0 or text box only**, I'd choose text box with completion and presets first, because the builder doubles the surface and the text form is lossless to add later.
7. Grouping default: **words or morphemes**, I'd choose words with a "group by morpheme" toggle, since the first question is "which words have X".

## Proposed issues
- **search: tokenizer + corpus sources.** Tokenise project Texts (`StTxtPara` runs, WfiWordform list) and workspace files into word types, counts and occurrences with offsets. Same output for both; never writes to FW.
- **search: query AST + text parser subset.** TS types from vendored `query.schema.json` (pinned Motif sha), text parser/printer with round-trip tests, refusals for unsupported kinds.
- **search: readings cache.** Background `parseMany` through the engine interface, persisted per grammar fingerprint, with progress and stale badge; evaluates `morph`/`seq`.
- **search: phon/env via `match`.** Map `phon`/`env` to serve `match`, use `inventory` for class completion, surface `unsegmentable`/`incomplete` per word.
- **search: results panel.** Words / morphemes / KWIC views, counts as types+tokens, click-to-open occurrence.
- **search: builder view (later).** Generate rows from `x-columns`; edits the same AST.
- **PanGloss: morph spans on serve parse (upstream).** Return `morphSpans` (as `batch --morph-spans`) in `serve` parse results, so hosts can highlight a morph without a batch run.
- **PanGloss: JSON Schema for `pangloss.screen-queries` (upstream).** Documented only in prose in `docs/formats/screen.md`; add a schema file beside `pangloss-parse-analysis.schema.json`.
- **PanGloss/Motif: ceb-class grammars refuse the cascade (upstream, info).** `construct.overlapping-simultaneous-multi-token-focus` makes the FST screen and marks `undecided` for the whole corpus on a real 24k-entry grammar (v0.39.17); ask whether a fix is planned before vern depends on marks.
- **Motif: publish `query.schema.json` as a release asset (upstream, nice to have).** Today it exists as a test golden and via `motif query --schema`; a stable URL/tag lets vern vendor it without a build.
