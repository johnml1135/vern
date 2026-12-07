> Research snapshot of 2026-12-07 at Motif a36a738fb72428dc6b516af60e0e11f858091d5a. Not maintained; re-check before relying on it.

# Motif orientation for vern (read-only, 2026-12-07)

Source: /home/johnm/work/motif.worktrees/seed-main at a36a738fb72428dc6b516af60e0e11f858091d5a (not edited, not built).
Paths below are relative to that worktree unless absolute. Where a line number is not given, the cite is to the named symbol; line numbers were not all checked.

## Answer in brief

- **Guide format:** the Grammar Guide is stored in FieldWorks (a custom possibility list), not in Motif's store. Its markup is FieldWorks Markdown (`fwmd: 1`), a strict Pandoc profile. Motif-specific blocks are `motif-query`, `motif-claim`, `motif-show`, and an `{.interlinear}` fenced div.
- **Search and screen:** `pangloss screen --query` is the FST-level yes/no/undecided engine. Its rows are read as `screen-row` JSONL. Query v2 is one JSON AST (`motif.query.v2`) with a text form and a builder view.
- **Analysis shapes:** parser readings are `ParserReading` (a list of `ParserReadingMorph`, each with form, gloss, category, guessed flag, and a `silfw:` link). Interlinear lines are word, morphemes, gloss, translation.
- **Spell-check reuse:** the host supplies per-writing-system checkers (`ISpellCheckHost.GetChecker(ws)`); FieldWorks uses Hunspell. Approval of a word is a separate person-only action, not a spell-check.
- **VS Code / LSP / TypeScript:** no VS Code extension, LSP server or TypeScript client exists in Motif. Only `plugin/` (a Claude plugin) and `site/` (an Astro docs site) are present. The rich-text ADRs explicitly defer VS Code work.

## 1. Grammar Guide markdown format

- The Guide lives in FieldWorks, not beside the project. ADR 0005 D1 (docs/adr/0005-the-grammar-guide.md). Motif's record store beside the project holds Motif's own data: Proposals, Trials, query results (README.md; docs/adr/0023-one-store-beside-each-project-inside-a-byte-budget.md).
- Guide template and frame: ADR 0005 D2; `src/SIL.Motif.Contract/Gdr/GuideFrame.cs`, `GdrTemplate.cs`.
- Grouping/grammar blocks: fenced blocks `motif-query`, `motif-claim` (keys `id`, `says`, `words`, `expect`), `motif-show` (ADR 0005 lines ~62, D7–D9). Also `Gdr/GuideQueryBlocks.cs`, `GuideExpectation.cs`, `GuideEvidenceBlock.cs`, `GuideEvidenceTable.cs`, `GuideSourceBlock.cs`.
- Interlinear: `{.interlinear}` fenced div (ADR 0005 D10). Labels in `src/SIL.Motif.Contract/Gdr/GuideInterlinear.cs:7-21`: `word` (vernacular), `morphemes` (vernacular, hyphens and equals), `gloss` (analysis WS, one per morpheme), `translation` (analysis WS, optional).
- Export: one `*.fw.md` per part (ADR 0005 D3).
- Source-link ADR: 0042 (typed sources are items of a Guide sources list; a section cites one by link). Expected ambiguity: 0041.
- Links: project paths with `guid=` (five forms). Example in `textediting/docs/formats/fieldworks-markdown.md`: `[(1)](/texts/Kuwento/3.2){.example guid=...}`.
- FieldWorks Markdown file header: `fwmd: 1`, `analysis`, `vernacular`, and `writingSystems` (each with `lang`, `dir` ltr|rtl, `font`). `.v` marks the vernacular WS; `ws=<id>` any other, e.g. `[a]{ws=ar}`, `[mang-]{.v}` (`textediting/docs/formats/fieldworks-markdown.md`).
- The format is the view, not the store: FieldWorks Markdown is the view; field ops are `text/setParagraphs` and `text/setRichString` (docs/adr/0006-rich-text-is-fieldworks-markdown-in-the-shared-textediting-field.md).
- Spec authority: "The spec and the fixtures define it, not the parser" (textediting/docs/adr/0028-fieldworks-markdown-is-a-pandoc-profile.md). Parser: Markdig.Signed 1.4.0.
- Guide help text, user-facing: `src/SIL.Motif.Help/Content/en/guide/` (AGENTS.md, line ~384). Help itself is plain CommonMark (AGENTS.md line ~391). Not read in detail.

Unverified: whether the `motif-query`/`motif-claim` block syntax above is exact at the current sha; I read it from ADR 0005 summaries, not the parser in `Gdr/GuideQueryBlocks.cs`.

## 2. Search and screen

**Screen (PanGloss engine, FST-level):**
- `pangloss screen --query` is the engine for marked screens; refusal means the whole corpus is screened (docs/adr/0040-a-trial-measures-the-affected-set.md D9, D10). Invoked by `src/SIL.Motif.Host/PanGloss/PanGlossRequest.cs` (~line 612–647: subcommand `screen`, writes rows and summary under a directory).
- Row format: `src/SIL.Motif.Commands/Screen/PanGlossScreenRows.cs`. RowType `screen-row`; fields `index` (0-based input line), `wordform` (echoed exactly), `outcome` (yes/no/undecided), `reason`, `affected`, `uses`, `queryReasons`. Motif rejects rows that do not echo the wordform, and undecided rows must carry a reason.
- Outcomes and undecided reasons: `src/SIL.Motif.Commands/Screen/ScreenRow.cs` (`ScreenOutcomes`: yes/no/undecided; `ScreenInterimReasons`: capped, timed-out, unsegmentable, failed).
- Seam: `src/SIL.Motif.Commands/Screen/ScreenSource.cs` (`IScreenSource.Screen(ScreenInput, notice, token)` returns `ScreenRun` with one row per word). Current interim backend is `FullParseScreenSource` (name "interim: full parse"), a whole-corpus `pangloss batch` cached by grammar, corpus and parser build. Marked-screen backend is `src/SIL.Motif.Commands/Affected/MarkedScreenSource.cs` (name "pangloss screen --query").
- Summaries: `ScreenSummarizer.cs` counts by outcome, reason and frequency band (1, 2-4, 5-19, 20-99, 100+), weighted by tokens.
- PanGloss pin: `pangloss-release.json` at 0.39.15 (tag v0.39.15; describeSchemaVersion 2, batchTsv 5, facts schemaVersion 10). Note: the grammars-rig memory says v0.39.15; I did not check the other version source.

**Query v2 (Motif side):**
- One JSON AST, schema `motif.query.v2`, with a text form and a builder view; schema generated to `query.schema.json` (docs/adr/0036-motif-query-v2-is-one-json-ast-with-a-text-and-a-builder-view.md D1, D8). PanGloss runs phonological patterns (serve op `match`) (D4). `--corpus` works without a project (D10). Token source decided in D11.
- Code: `src/SIL.Motif.Contract/Query/QuerySchema.cs` (not read in detail).
- Command names confirmed in `src/SIL.Motif.Cli/Program.cs`: `query` (line ~2588), `guide` (line ~2280), `proposal`-style verbs with `--draft`, `--query` (line ~2374–2378). MCP tool names `motif_query` / `motif_query_schema` were not confirmed by grep.

Unverified: exact CLI verb spelling for `query affected`, `guide check`, `motif explain`; I did not grep for them.

## 3. Analysis display and data shapes

- Parser output: `src/SIL.Motif.Contract/Responses/ParseAnalysis.cs`:
  - `ParserReading(IReadOnlyList<ParserReadingMorph> Morphs)` with `StoredAnalysisId`, `StoredAnalysisOpinion`, `Signature`, `Identity` (ApprovedMorphology), `SourceIndex`.
  - `ParserReadingMorph(string Form, string Gloss, string Category, string? InflectionType, bool Guessed, string? FieldWorksLink)` (line ~104), plus WS tags (`FormWritingSystem`, `GlossWritingSystem`, `CategoryWritingSystem`, `InflectionTypeWritingSystem`, `EntryWritingSystem`).
  - `Form` is the allomorph with its morph-type markers (e.g. `-a`); `Gloss` is the sense gloss; `Category` is the interlinear abbreviation (e.g. `v`, `v:Any`); `FieldWorksLink` is a `silfw:` link.
- Trace: `src/SIL.Motif.Contract/Responses/WordTraceReading.cs` (`Root`, `Attempts`, `Analyses`, `StopGroups`, `ClosestAttempts`, `RulesOnBestPath`).
- Grouping: `GroupResponse.cs` (`GroupedWord`); `GrammarCheckResponse.cs` (`MultiReadingGroup`).
- Hand-analysis input (write side): `src/SIL.Motif.Contract/HandAnalyses/HandAnalysisInput.cs`: `HandAnalysisForm(Ws, Text, Markers, MorphTypeId)`, `HandAnalysisPiece`, `HandAnalysisEntryCreation`, `HandAnalysisSenseCreation`, `HandAnalysisAllomorphCreation`, `HandAnalysisMsaChoice`; word gloss modes: none, select, auto.
- Lexical entry, citation form, definition, morph type are FieldWorks fields reached through these records; no separate "lexical entry" record type was found in the Contract responses.

Unverified: a complete JSON field list for a "lexical entry" or "analysis" response. I did not read `Responses/*` in full.

## 4. Spell-check and word approval

- Spell-check (host supplied): docs/adr/0020-host-spell-checker.md and textediting/docs/adr/0026-spell-checking-rules.md. `ISpellCheckHost.GetChecker(ws)`; `ISpellChecker` with `Check`, `Suggest`, `Add`, `IsWordForming`, `JoinsWords`. Mixed (blue) and Embedded (red) words; up to 7 inline suggestions. FieldWorks uses Hunspell. Reference: textediting/docs/reference/spelling-and-language-service.md.
- Word approval (Motif, person-only): approve/disapprove an analysis is a change kind `parse-approved` / `parse-disapproved` (`src/SIL.Motif.Commands/ChangeVocabulary.cs:53-56`). A person's answer (approve, disapprove, endorse) is stored on Apply (`ProposalCommands.Answers.cs:59-61`, `:116`). "Only a person approves words": an agent call that would stage an approval is refused.
- Drafts: a Draft is a proposal container. Empty Drafts can be discarded (`ProposalCommands.EmptyDrafts.cs`); pending changes and finalized Drafts are never touched.
- Approved readings feed Assessment (`src/SIL.Motif.Commands/Assess/AssessmentWordRows.cs:155`, "first approved analysis").
- Apply is never done by MCP (README.md; docs/adr/0017-dry-runs-and-trials-use-a-scratch-copy-and-apply-is-read-back.md:61).
- Approval is not the same as spell-check. Reuse for vern would mean the host spell-checker contract (ADR 0020), not Motif's approval flow.

Unverified: `--approved` flag name; `ProposalWordIndex.cs` and `WordDisposition.cs` (App) were not read.

## 5. VS Code, LSP, web, TypeScript

- No VS Code extension, LSP server, or TypeScript client was found in Motif's `.cs`, `.md`, `.json` or `.ts` files (grep). Matches were only textediting docs and `site/package-lock.json`.
- textediting ADR 0028: "Not in 1.0: typesetting and editor support such as a VS Code extension."
- textediting ADR 0030 (language-service box): the language service's data is shaped like the LSP's, and "a later VS Code adapter ... can wrap the same interface" (textediting/docs/adr/0030-language-service-box.md, lines 1–6). This is a design hook, not an implementation.
- textediting ADR 0036 (editor integration): the standalone CLI `textediting/tools/fwmd` checks and formats FieldWorks Markdown outside any host; project context comes from front matter first, then an export manifest (E-9, E-12). The rest of the editor-integration plan is parked.
- `site/` is an Astro docs site (`site/astro.config.mjs`), and `plugin/` is a Claude plugin (`plugin/plugin.json`, `plugin/mcp.json`, `plugin/skills`). Neither is an editor integration. Not verified beyond the directory listing.

Gap: nothing in Motif implements LSP, a VS Code adapter, or a TypeScript/web Guide editor. Vern would be the first consumer of the textediting language-service shape.

## Open questions and unverified items

1. Exact JSON field list for analysis/lexical-entry responses (not read in full).
2. MCP tool names and CLI verb spellings for query/guide/explain (only `query`, `guide` confirmed in Program.cs).
3. Whether `Gdr/GuideQueryBlocks.cs` syntax matches ADR 0005's `motif-query` wording.
4. `ProposalWordIndex.cs`, `WordDisposition.cs` (App) and `src/SIL.Motif.Help/Content/en/guide/grammar-guide.md` were not read.
5. Pangloss version: `pangloss-release.json` says 0.39.15; no cross-check against the PanGloss repo.
