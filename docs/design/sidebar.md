# Vern sidebar and Root finder (vern lead, 2026-12-09)

Status: the sidebar (section 1) is built (#135). The Root finder (section 2) is built (#136) against a stubbed PanGloss: the PanGloss side is agreed (section 3) and filed as sillsdev/PanGloss#1084 (batch `stems`) and #1085 (serve op `lexicon`), neither built yet, so it cannot run live. See "Root finder: built, and what is stub" below.

Owner ask (2026-12-09): a Vern sidebar for searching and seeing items, plus a view for finding new stems in batch: "Unknown words that are not another language that match <regex> — let's find some roots!" A broad "find a root" sidebar with dozens of entries.

## 1. Sidebar (vern)

A `Vern` view container in the activity bar with these views:

| View | Kind | Shows |
|---|---|---|
| Search (`vern.searchView`) | webview view | the Morpheme Search page, moved from the editor panel (`vern.search`, deleted with no alias); `Vern: Search Morphemes` reveals it and runs the query |
| Words (`vern.words`) | tree view | workspace wordforms per language: Unknown / Accepted / Other language / Ignored, with word and token counts; a regex filter; click a word to see its occurrences |
| Grammar Guide (`vern.guide`) | tree view | the Guide tree, moved from the Explorer |
| Root finder (`vern.rootFinder`) | webview view | the batch flow in section 2; built (#136), proposals wait on PanGloss#1084 |

### How the Words view reads a word

- Wordforms come from `routeSpans` and `collectFiles`' limits: `workspaceWordforms` (engine, `search/workspace-words.ts`) extracts each file once, routes each span with `chooseGrammar`, and finds each project's words with that project's segmenter. Spans no project covers are read with the default (else first) project's segmenter into a "No grammar" group, which is all Other language. One wordform budget, `DEFAULT_MAX_WORDFORMS`, is shared by every group; what it leaves out is counted and shown.
- **Unknown** is `check` saying `misspelled` under the span's own grammar. Only that status: `incomplete`, `skipped`, `mixed`, `unknown-language` and `wrong-script` are shown in a "Not decided" group, never as unknown.
- **Other language** is any of: the span routes to another project or to none; the word is outside the language's writing-system script (every letter is; a word that mixes scripts is a look-alike case and stays with the grammar's verdict); another loaded language accepts a word this grammar rejected, by its grammar or by an installed Hunspell dictionary (only when the loaded PanGloss takes dictionaries); a view never starts a serve to ask. **Ignored** is a word on the language's ignored list (`.pangloss/word-lists.<language>.toml`; PanGloss answers `ignored`, a word with no grammar is read from the file) and wins over everything. An accepted word on that list is Accepted.
- The reading is one pure function, `classifyWord`, and the Root finder's first stage is `filterUnknownWords` (both in `packages/engine/src/words/word-filter.ts`): unknown, then not another language, then the regex. The asking is PanGloss's `classify` op (`SpellEngine.classify`, batched in the background lane), which buckets each word itself and asks the installed dictionaries (the contact languages) only about rejected words; `classOfBucket` only groups its twelve buckets into the five the view shows. A sibling project's grammar is not asked: a serve holds the grammars it was started with (`--grammar`, PanGloss #914), which vern does not yet pass.
- **Regex**: a JavaScript `RegExp` with the `u` flag over the NFC word, optionally case-insensitive (`iu`). An invalid pattern is an error value (`bad_pattern`) shown in the view's message line, never a throw. Only words the regex keeps are checked, so a narrow filter is cheap; a new filter cancels the run in flight and goes on from the verdicts already known.
- Nothing is read until the view is first shown. The project changing resets it; `Vern: Refresh Words` reads again. Files added, changed, renamed or deleted outside VS Code (a `git checkout`, a terminal, a file manager) are followed by one file-system watcher over the workspace (#470): its events pass the scan's own `isScanned` test (same excluded folders and file types) and feed the same `ScanInvalidator` as the VS Code file events, which waits for a quiet second. A new folder, empty or not, is one read of everything after that second (its inner folders raise no events of their own); files added later inside a folder that is inside a new folder may be missed until Refresh. A checkout of thousands of files is one read: the changed files only (up to 25), else the whole workspace. While the view is hidden the scan is dropped and the view is marked stale; it reads again when shown. The watcher belongs to `ProjectScoped`: it starts with a chosen project (the first read after a start is a whole one, since files may have changed meanwhile) and stops with it. A read that a PanGloss restart cut across is dropped and made again once PanGloss has settled (`EngineSession.epoch`, `whenSettled`); files that could not be read are counted in the message and never make the scan complete.

### Word report (#25)

`Vern: Word Report` is built on the Words pipeline above and a title-bar action of the Words view: the Words view's shared scan (`SharedScan`: read once for the Words view, the Root finder and the report; the report reads the workspace only when none exists, and "Refresh Words" re-reads) is narrowed to the scope with the scan's exact per-file counts (`scopeWords`), classified by the same `classify` reading, then `buildWordReport` formats it. Only a morpheme section reads files again (`filesIn`), because the scan keeps words, not text. Memory stays bounded: 20 places per word, counts exact. Languages are the span routing the Words view uses; PanGloss language detection (#916) is not needed or used. The primary language uses the status bar's rule (`languageBreakdown`, `PRIMARY_MIN_SHARE`): shares are by word characters of the accepted tokens, 90% or more in one language, else "multilingual" with percentages. The morpheme section runs the Search view's morpheme search over the same files and is skipped, with the reason shown, when it cannot run. Not yet available from PanGloss: the persistent verdict cache (#918), so a big scope re-checks every word; Vern keeps no verdict cache (2026-12-16), PanGloss's own cache answers a repeat. Without `check` the command fails with PanGloss's `unsupported_op` message. The report leads with its coverage (words and files searched of total, from the scan: `scanCoverage`) and a Provenance section (grammar id and config hash, PanGloss version, the limits and word lists in force), and the full counts of every word are offered as TSV (#220, #223). The Words scan keeps the most frequent words under `vern.words.maxWordforms`.

## 2. Root finder flow (waits on PanGloss)

1. **Collect** workspace wordforms per language span (`routeSpans`, `collectFiles`, `workspaceWordforms`).
2. **Unknown**: `check` says `misspelled` under the span's grammar.
3. **Not another language**: drop a word when any of these hold:
   - its span routes to another language (`chooseGrammar`), or is unrouted;
   - another loaded language accepts it (its grammar via `check`, or its Hunspell dictionary);
   - it is not in the language's writing-system script;
   - it is on the ignored list.
4. **Regex**: a JavaScript regex (Unicode flag, NFC input, optional case-folding) over the word; optional second regex over proposed stems. Live count of matching words before running.
5. **Propose**: batch `stems` over the matching words (PanGloss, below), under a deadline, streamed so the first rows appear fast; cancel on edit.
6. **Group**: candidates grouped by (stem, class) across words. A row = a root candidate: stem, class, how many distinct unknown words it explains and their total token count, the word list with each word's parse (affixes stripped). Ranked by words explained, then tokens. Dozens of rows; virtualised list.
7. **Review**: Accept (writes an Added stem to `.pangloss/roots.<lang>.json`, the LexiconDocument), Edit (the "Other..." form: stem, class, gloss, live preview), Reject (session-only, hidden), Ignore words. Multi-select Accept for several rows.
8. **Re-check**: after Accept the explained words are re-checked; rows whose words now all parse drop off and counts update. Spell diagnostics refresh through the existing debouncer.

Steps 1 to 4 are the Words filter above, reused. Steps 5 to 8 need PanGloss.

### Root finder: built, and what is stub (#136)

Pieces, all tested with `FakeEngine` (which lists `stems` and `lexicon` when given `stems` data):

- Engine: `PanGlossEngine.stems(words, {limit})` and `lexicon(doc)` (`serve-engine.ts`; `stems.ts` maps the reply). `stems` refuses over `STEMS_MAX_WORDS` (500) words or a limit outside 1 to 5 before sending, and takes the answer as a prefix in input order (`complete:false`, `stopReason`); a reply that is not that prefix is `bad_reply`. Both answer `unsupported_op` when `ready.capabilities` lacks them; callers gate on `supportsOp(engine, "stems")` and `"lexicon"`.
- `roots/candidates.ts` `groupCandidates`: key (NFC stem, class `id`), row = stem, class, distinct words, tokens, per-word parse; ranked by words then tokens. `roots/propose.ts` `proposeStems`: chunks of 40 words, limit 5, resumes after a stopped prefix; a word that stops alone is `undecided` (noted, never a "no root"). `roots/accept.ts` `acceptRoots`: one write of Added stems to `.pangloss/roots.<lang>.json` with the revision it read (a stem and class already there is skipped).
- Host: `root-finder-controller.ts` (vscode-free) and `features/root-finder.ts`; page `ui/src/RootFinderView.tsx` (windowed list, fixed row height) over the `roots.*` rpc. The filter is the Words view's own reading (`filterUnknownWords` over `factsOfClass`), in a second `WordsController` with its own regex and case flag; the workspace scan is shared with the Words tree (`SharedScan`), so one Run reads the files once.
- Accept: write (the fingerprint is empty: PanGloss hashes the full semantic hash, `ready` sends half of it, so PanGloss re-checks every stem and `exactMatch` is always false, which is not a problem), then `lexicon` (sent as `toWire(doc)`: exactly the schemaVersion 2 keys). A PanGloss that does not list `lexicon` in `ready.capabilities` answers `unsupported_op` and the roots stay saved. The answer is typed (`LexiconReport`): stems PanGloss cannot use (`inactive[]`, up to 100) are named in the notes with the reason and what to do (the spell lightbulb shows the same text as a warning), and a refusal shows its `reason`; spell caches are cleared and the squiggles refreshed; the words of the accepted rows are re-checked with `check`, and a word that is accepted leaves every row. Edit is a stem, class and gloss form; the class choices are the classes seen in the proposals (the grammar's class catalog, PanGloss #915, is not served). There is no live preview: it needs a `stems` check mode that does not exist, so it is left out.
- Without `stems` in the capabilities the view says "This PanGloss does not offer root proposals yet." in a note (no error, no request); the live count still works.

Stub, to re-check when #1084 and #1085 land: the `parse` object of a choice (read leniently as `{surface, morphs:[{form, gloss, kind}]}` or a string), `class` being a full `ClassSignature` (the same shape as the LexiconDocument's `signatures`), the `lexicon` request field name (`document`, inline; PanGloss also allows a path), and the `stopReason` strings. An Accept only takes effect on a PanGloss with `lexicon`. A respawned serve (crash, pool eviction) that lists `lexicon` is sent the workspace's roots file again before it is ready (`ServeEngineOptions.lexicon`, wired from the roots file in `extension.ts`).

### What vern needs from PanGloss (to agree with the PanGloss lead and the spelling lead)

Builds on #1080 `stems` (one word, up to 3 choices; "Other..." preview mode).

- **Q1 Batch input.** `stems {words: [...], limit}`: up to N words (we propose 500) in one request, each with up to `limit` choices (default 3, Root finder asks 5). Or should vern fan out single-word requests? Batch preferred: one session guess-morpher, shared work across words.
- **Q2 Partial answers.** Under a deadline, return per-word results as they finish (`complete:false`, `stopReason`, which words are done), so vern can stream and resume with the rest. Never cached when stopped (as #1080).
- **Q3 Grouping key.** A canonical, stable key for (stem, ClassSignature) so vern groups across words exactly. Or does PanGloss group and return root candidates with their supporting words? We lean: PanGloss returns per-word choices with a `key`; vern groups.
- **Q4 Cost.** Expected cost per word with guessing on, for 500 words on tam/swh/sme. Is there a pre-filter (screen) to skip words no guessed root can explain?
- **Q5 Overlay re-check.** After an Accept, the session lexicon overlay (#961) picks up the new Added stem without a reload, so `check` on the explained words flips to accepted.
- **Q6 Other language.** Any PanGloss-side signal beyond `unknown-language` that helps step 3, or is cross-language acceptance purely vern's job (check against each loaded language)? Until answered it is vern's job, as built in the Words view.

#133 (menu Add stem) shares the stems client.
