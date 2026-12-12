# Design research

Research reports from 2026-12-07. They are snapshots: facts were checked against PanGloss 6ce35333 (v0.39.17) and Motif a36a738. Owner and lead decisions taken from them are in [decisions.md](decisions.md), which wins where a report disagrees.

| Report | Topic |
|---|---|
| [pangloss-service-architecture.md](pangloss-service-architecture.md) | Deep research: PanGloss as a spelling + analysis service (engine form, contract, caches, user data, multilingual, configuration, Hunspell); supersedes parts of decisions.md pending the owner grilling |
| [decisions.md](decisions.md) | Owner decisions (O1-O70) and lead calls (L1-L28) from rounds 1-3, the PanGloss grilling, Marketplace publishing and the live editor |
| [CONTEXT.md](CONTEXT.md) | Shared context for round 1: what vern is, constraints, ground rules |
| [platform.md](platform.md) | Repo layout, toolchain, React in webviews, test framework, CI, shipping the PanGloss CLI, WSL and Windows dev loop |
| [analysis.md](analysis.md) | Analysis view: words, morphemes, glosses, entry hover |
| [search.md](search.md) | Morpheme search with the `screen` serve op and Motif Query v2 |
| [spellcheck.md](spellcheck.md) | Spell checker for vernacular text using `pangloss serve` `check` |
| [spellcheck-multilingual.md](spellcheck-multilingual.md) | Multilingual spell checking: language per span, Hunspell, PanGloss analyze-text, add a word/root |
| [sidebar.md](sidebar.md) | The Vern sidebar (Search, Words, Grammar Guide; built, #135) and the Root finder (designed, waits on PanGloss batch `stems`) |
| [guide.md](guide.md) | Grammar Guide viewer and working-copy editor for fwmd |
| [guide-live-editor.md](guide-live-editor.md) | The live `.fw.md` editor (CodeMirror 6 custom editor, epic #237): architecture, sync, protocol seam, what the webview must re-surface |
| [motif-workflow.md](motif-workflow.md) | Motif workflow and concepts vern relies on |
| [pangloss-gap-and-sota.md](pangloss-gap-and-sota.md) | PanGloss gap analysis against state-of-the-art spellers (Divvun and others), behind the P-questions of the grilling |
| [cache-store.md](cache-store.md) | Persistent verdict cache: store format options (FST map plus log, SQLite), sizing and preseeding |
| [wasm-morpheme-search-cost.md](wasm-morpheme-search-cost.md) | Cost of putting the screen runtime in WASM for in-browser morpheme search |
| [cascade-speller-status.md](cascade-speller-status.md) | Real status of the cascade speller track and its kill checks |
| [correction-data.md](correction-data.md) | Correction-data design (issue #23): what to record, scope, keying, caps, PanGloss error model, routes back to FieldWorks; owner questions open |
| [typing-costs.md](typing-costs.md) | Learning typo costs from the user's own typing (issue #112, design only): signals, counts store, decay, blend into a costTable, opt-in, export, test plan |
