# Design research

Research reports from 2026-12-07. They are snapshots: facts were checked against PanGloss 6ce35333 (v0.39.17) and Motif a36a738. Owner and lead decisions taken from them are in [decisions.md](decisions.md), which wins where a report disagrees.

| Report | Topic |
|---|---|
| [pangloss-service-architecture.md](pangloss-service-architecture.md) | Deep research: PanGloss as a spelling + analysis service (engine form, contract, caches, user data, multilingual, configuration, Hunspell); supersedes parts of decisions.md pending the owner grilling |
| [decisions.md](decisions.md) | Round-1 decisions: owner answers (O1-O7) and lead calls (L1-L24) |
| [CONTEXT.md](CONTEXT.md) | Shared context for round 1: what vern is, constraints, ground rules |
| [platform.md](platform.md) | Repo layout, toolchain, React in webviews, test framework, CI, shipping the PanGloss CLI, WSL and Windows dev loop |
| [analysis.md](analysis.md) | Analysis view: words, morphemes, glosses, entry hover |
| [search.md](search.md) | Morpheme search with `screen --query` and Motif Query v2 |
| [spellcheck.md](spellcheck.md) | Spell checker for vernacular text using `pangloss screen` |
| [spellcheck-multilingual.md](spellcheck-multilingual.md) | Multilingual spell checking: language per span, Hunspell, PanGloss analyze-text, add a word/root |
| [guide.md](guide.md) | Grammar Guide viewer and drafting editor for fwmd |
| [motif-workflow.md](motif-workflow.md) | Motif workflow and concepts vern relies on |
