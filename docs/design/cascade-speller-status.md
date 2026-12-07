# Cascade speller status (as of 2026-12-07)

## Answer
- The vernacular speller (cascade backbone plus error-model suggestions) is NOT built. Phase 0 is done; no speller code has landed. Plan status at 2026-11-20: "Ready for owner go - not implemented" (STATUS.md:3).
- Owner of the cascade work: the PanGloss lead, handed over 2026-12-02 (HANDOFF-2026-12-02.md; memory note cascade-owned-by-pangloss-lead). The fst-2 lead is shut down.
- Kill checks: NOT run on swh or sme. Neither is in the deciding set. No Phase 2 entry exists.

## Kill-check criteria and budget (plan.md S.10, lines 494-525)
- Replaces KC-A/KC-B of 6.5 (plan.md:1116-1156, superseded).
- Deciding grammars: Sena, Amharic, Mbugwe; Aweti decides width.
- Checks: KC-S0 (static, first in Phase 2); KC-S1 (model equals reference, Phase 1); (a) recall; (b) time, stop if p50 or p99 over threshold; (c) Incomplete share at E=1 and E=2; (d) precision, on 20 Sena words before phonology work.
- Baselines the backbone must beat: (1) plain HC over the edit-1 ball; (2) incumbent prefilter (`pangloss batch --prefilter on`) over the ball.
- Budget numbers (T1_p50, T1_p99, T2_p50, T2_p99): NOT SET. Plan says "values are Q10; the plan proposes none" (plan.md ~line 500). Q10 is open (plan.md:1518; STATUS.md). Phase 2 cannot start until Q10 is answered.
- Edit distance 2 (owner decision 2026-11-20); edit unit = one grapheme; case free (decisions.md; STATUS.md).

## Landed since 2026-11-20 (evidence)
- Git: /home/johnm/work/PanGloss.worktrees/seed-main at 245c65ee2 (2026-12-07). `git log --since=2026-11-20` shows cascade/screen commits only. Examples: 4b3e29b67 (2026-12-03, screen --query phon-rule marks, #790); 838f601dd (2026-12-04, "Quarantine the old FST backend (compiled foma proposer)", #872).
- No commit message since 2026-11-20 mentions speller, suggest, error model or propose.
- No symbols for the plan's speller API (propose_corrections, SpellOptions, SpellOutcome, ErrorModel) in rust/crates (grep).
- rust/crates/pg-foma-runtime/src/cascade/analyzer.rs header (lines 1-12): the cascade analyzer runs the product with `max_edits = 0`; "the error layers are a later seam". This is direct evidence the error layers are absent.
- max_edits hits at pg-foma-runtime cascade/product.rs:78, 628, 725 and budget.rs:69 are cascade-product budgets, not the plan's speller API (read by grep only; unverified in detail).
- Pre-existing suggestion search in pg-analyzer (dictionary.rs:33-35, 66, 86-94; SuggestionMethod in text.rs), default max edit 2. Last touched by dff243358 (2026-11-10) and 8ffafd036 (2026-11-09), i.e. before 2026-11-20; not the cascade speller. Unverified whether it is the incumbent the plan means.

## Issues (gh issue search, sillsdev/PanGloss, "speller OR suggest OR error model OR cascade", --limit 40)
- No issue titled as a speller or suggestion feature. Results are cascade/screen issues created 2026-11-14 to 2026-12-04, e.g. #635 (screen, OPEN, 2026-12-01), #699/#700/#703/#711 (screen track), #674/#675/#685/#687/#689/#694 (cascade follow-ups, OPEN).
- #200 "Spec: multi-language spell checker, predictor and word analyzer", OPEN, created 2026-11-07, last updated 2026-11-18 (before 11-20).
- Caveat: the search returned about 40 results, the limit, so the list may be truncated.

## Next planned step
- Phase 1 after owner go: WS0 generator, fuzz gate, W0 TEST 1-33 (STATUS.md; plan.md S.11, lines 526-540). Then Phase 2 (kill checks) after Q10.
- Whether the owner gave the go: no entry found in decisions.md (grep for go/kill/speller). Unverified.

## Open questions
- Q10 (kill-check budget values) unanswered.
- Whether the owner's go was given after 2026-11-20 (not in the files read).
- Whether the PanGloss lead has scheduled the speller at all; HANDOFF lists cascade items (CEB refusals, TR, follow-up issues), not the speller.

## Sources (paths)
- /home/johnm/work/fst-production-20261103/lanes/fst/cascade-backend/plan.md (lines 494-525, 1116-1156, 1518)
- /home/johnm/work/fst-production-20261103/lanes/fst/cascade-backend/STATUS.md (line 3 and summary)
- /home/johnm/work/fst-production-20261103/lanes/fst/cascade-backend/HANDOFF-2026-12-02.md
- /home/johnm/work/fst-production-20261103/lanes/fst/cascade-backend/decisions.md
- /home/johnm/work/PanGloss.worktrees/seed-main (git log; rust/crates/pg-foma-runtime/src/cascade/analyzer.rs:1-12)
- gh issue list -R sillsdev/PanGloss (run 2026-12-07)
