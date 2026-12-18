# Correction data: what vern records, where it lives, how it gets back to FieldWorks (2026-12-08)

Design for issue #23. Docs only. The verdict cache is settled (O21) and is not covered here. Sources: [pangloss-service-architecture.md](pangloss-service-architecture.md), [decisions.md](decisions.md) O17/O21, [cache-store.md](cache-store.md), cascade plan rev 12 (`fst-production-20261103/lanes/fst/cascade-backend/plan.md`, S.2, S.12, Q13, WR2). Owner answers of 2026-12-08 are recorded below as decided (O57). Nothing is implemented until PanGloss `check` and `suggest` exist.

## Premise

Correction data is what the user's choices teach us about one language's typing errors. It is separate from the verdict cache: it is user-authored evidence, not derivable from the grammar, so it must never be evicted as a side effect of a grammar or lexicon change.

The engine side is a design only. Cascade plan rev 12 has no error corpus (Q13) and uses placeholder weights; Phase 3 (WR2) plans "confusion pairs learned from accepted suggestions" and an EM pass. No suggest op or learner exists in code (see [cascade-speller-status.md](cascade-speller-status.md)). So vern can collect data now, but nothing consumes it until PanGloss builds WR2.

## 1. What to record

Three event types, all per language (writing system id), all after NFD normalisation like the rest of vern:

| Record | Fields | Why |
|---|---|---|
| Accepted suggestion | `typed`, `chosen`, `rank`, `count`, `lastUsed` | The positive channel example: the user meant `chosen` when typing `typed`. This is the WR2 training signal. |
| Rejected suggestion | `typed`, `rejected`, `count` | Only recorded when the user then picks a different one or dismisses the list with a manual fix. Used to demote, not to train. |
| Free correction | `typed`, `corrected` (user-typed replacement, no suggestion list) | Same shape as an accepted pair, but flagged `source: manual` because its provenance is weaker (could be a rewrite, not a typo). |

Not recorded: the surrounding sentence or document text (privacy, size, and the plan's channel model is word-level), ignore/add-word actions (those are O17 lists), counts of ignored flags.

A record is only kept when `chosen`/`corrected` is accepted by the grammar at record time (a verdict-cache lookup, or a parse). A pair whose target the speller rejects is noise.

Derived, not stored: per-edit-operation statistics (substitution `c->k`, deletion of a vowel). PanGloss computes these from the pairs when it trains. vern stores the pairs, so the learner can change without re-collection.

## 2. Scope

Recommendation: **both, with a one-way promotion between them.**
- User scope (default, written): machine-local, per writing system, not shared. Raw events land here. This is where privacy-sensitive free corrections stay.
- Workspace scope (opt-in, shareable): `.pangloss/corrections.<lang>.jsonl`, beside `roots.<lang>.json` and `word-lists.<lang>.toml` (O17), so the team gets the same list through the repo. Entries arrive only by an explicit "share these corrections" action that copies aggregated pairs (typed, chosen, count) and never free-correction text without a confirm.
- Reading merges both; workspace wins on conflicts. vern never reads a FieldWorks project to fill it.

**Decided (owner, 2026-12-08):** v1 is user scope only. Workspace sharing comes later.

## 3. Keying

- Primary key: `(lang, typed, chosen)`. Not keyed by grammarId or lexiconHash, because a typing error pattern belongs to the language and the typist, not to a grammar build.
- Each record stores `chosenGrammarId` (the grammar that accepted `chosen`) as an annotation. At read time, entries whose `chosen` is no longer accepted by the current grammar are skipped, not deleted; they can come back if the grammar returns. A periodic compaction drops entries unaccepted for N grammar generations (decided, owner 2026-12-08: N=3 grammar generations).
- `lang` is the span language (O-series: language declared per span), never detected.
- Case: store as typed, match case-folded for lookup, as the cascade plan treats case as free.

## 4. Caps and eviction (real bytes, phone-sized)

Per the owner's memo rule, caps are real file bytes, not entry counts. Estimate [est, unmeasured]: a JSONL row is ~60-100 B, so 100k pairs is ~8 MB. Proposal:

- Per language file: 1 MiB hard cap (about 10-15k pairs), 4 MiB total user scope, 2 MiB workspace per language (workspace files are committed, so smaller).
- Eviction is by score, not LRU: `score = count * recencyDecay`, lowest evicted first. Singleton, `source: manual` pairs older than 90 days go first. Pairs that reached the workspace are never auto-evicted from the user file.
- The write path is append-only JSONL with a compaction (merge counts, rewrite temp, rename) when the file passes cap. The check is on actual file size, so a crash cannot leave it over the cap for long.
- Whoever owns the verdict store keeps its own cap (10 MB per namespace, 50 MB total, O21). Correction data is a separate budget so cache eviction cannot erase it.

**Decided (owner, 2026-12-08):** caps are 1 MiB per language, 4 MiB user total, 2 MiB workspace per language. These are estimates, to be measured.

## 5. Feeding the PanGloss error model

Today: nothing reads it. The plan's channel weights are a fixed-point table (finite, non-negative thousandths) with placeholders, and WR2 describes learning confusion pairs from accepted suggestions.

Proposed contract, to be agreed with the PanGloss lead rather than assumed:
- vern exports a stable file, `corrections.<lang>.jsonl`, one row `{"typed","chosen","count","source"}` (the aggregated form, no timestamps, no free text for `manual` unless shared).
- PanGloss's trainer (WR2) reads it and produces the weight table in its own format. vern does not write weight tables: those are engine artifacts, validated at load by PanGloss.
- Until the trainer exists, the data has one in-vern use: rank a user's previously chosen correction first in the suggestion list ("did you mean what you chose last time"). That needs no engine change and tests the record path.
- The rejected-suggestion rows feed a demotion list only; the plan's search weight is "error weight only", so rejected rows are the ranker's concern, not the search's.

A privacy and sampling caution: one user's corrections are a biased sample (their keyboard, their dialect). Weights learned from a single user should be per-user, and shared weights need a threshold across users, which is a PanGloss training-set decision.

**Decided (owner, 2026-12-08):** weighting is per user by default; only explicitly shared pairs are pooled.

## 6. Routes back into FieldWorks (vern never writes a project)

vern produces files; a person or Motif moves them into FieldWorks.

| Route | What it carries | Fit |
|---|---|---|
| Motif Proposal via `HandAnalysisInput` | Lexicon creations only (entry, sense, allomorph; `Msa` has a category but no inflection class). | Right for *roots/words the user added* (O17 roots file), not for typo pairs. Typo pairs have no FieldWorks slot. |
| Wordform `SpellingStatus` | Tri-state per wordform (correct/incorrect/undecided), mapping 0/1/2 unverified. | A rejected, recurring misspelling can be exported as "incorrect"; an accepted word as "correct". Must go through a Motif Proposal and Apply, because it changes the project. Needs Motif to support a wordform-status change (**issue to file**). |
| Paratext `SpellingStatus.xml` | Same tri-state, schema undocumented in reachable sources. | Export a file the user drops in; do not write to a Paratext project directory. Blocked on schema discovery. |
| Plain export | `corrections.<lang>.tsv` (typed, chosen, count) for a human to use (find-and-replace lists, a hunspell `REP` table). | Always available, zero risk. This is the v1 route. |

FieldWorks has no native store for misspelling-to-correction pairs, so the only faithful routes are SpellingStatus (flag the bad form as incorrect) and the lexicon (add the good form as a word). A correction pair maps to two actions: mark `typed` incorrect, mark or add `chosen` correct. Both are reviewable Proposal items, never auto-applied.

Recommendation: v1 ships the plain TSV export plus an "add chosen as a word" action that already exists (O17). SpellingStatus via Motif is a follow-up that depends on a Motif verb.

**Decided (owner, 2026-12-08):** SpellingStatus=incorrect is only a later route, through a Motif Draft and a person's Apply. v1 ships the TSV export.

## 7. Phasing

1. vern records accepted/rejected/free pairs in user scope with byte caps and the "chosen last time" ranking. No engine dependency.
2. Plain TSV/JSONL export; workspace sharing if Q1 is yes.
3. PanGloss WR2 consumes the JSONL; Motif verb for SpellingStatus proposals.

## Owner questions (summary)

1. Workspace sharing in v1, or user scope only first? (I suggest user only.)
2. After how many grammar generations do we drop pairs whose target is no longer accepted? (I suggest 3.)
3. Are the 1 / 4 / 2 MiB caps right for phone-sized targets?
4. Is per-user learned weighting the default, with only explicitly shared pairs pooled?
5. Is exporting `SpellingStatus = incorrect` for recurring misspellings wanted, given it is project-wide?

## Upstream issues I would file (not filed)

- PanGloss: define and document the `corrections.<lang>.jsonl` input for WR2 (learned confusion pairs); say whether it is trained per user or pooled.
- PanGloss: a `suggest` op parameter or companion that accepts a user preference list (previously chosen corrections) to rank first.
- Motif: a verb/Proposal item to set wordform `SpellingStatus` (and a check of the 0/1/2 mapping in liblcm).
- Motif: confirm `HandAnalysisMsaSpec` inflection-class gap (already in the architecture notes).
- vern (own tracker): implement the user-scope store, caps and TSV export once Q1-Q3 are answered.
