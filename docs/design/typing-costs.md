# Typing costs: learning typo costs from the user's own typing (2026-12-09)

Design for issue #112. Docs only, not built (owner 2026-12-09). Builds on [correction-data.md](correction-data.md) (user scope, caps, export), the keyboard prior of #111 (now built by PanGloss: `keyboardCostTable`, v0.44.0, #448) and PanGloss ADR 0022 (`pangloss.costTable/1`, PanGloss #1058). Literature is cited from memory of the papers; numbers I could not re-read are not quoted (see Sources).

## Premise

`suggest` ranks by a cost table. Today the table is a keyboard prior: adjacent keys cost `subAdjacent` 0.5, keyed indels 0.6, layer switches 0.6, everything else the default 1.0 (`KEY_COSTS`; the file says the numbers are guesses to be replaced by typing data). A typist's real slips differ: a phone thumb, a Keyman deadkey habit, a dialect spelling. The learner turns the user's accepted fixes into the same table, and the output stays `pangloss.costTable/1`, so PanGloss needs no change (ADR 0022: "typing data later converts counts into the same table").

## 1. Open questions answered

**How much data before it beats the keyboard prior?** No paper gives a threshold for a single typist, so I do not claim one. What the literature supports is the shape. Kernighan, Church and Gale (1990) estimate the channel from confusion matrices of sub/ins/del/trans counts and divide by corpus character counts; KCG add one half to each count; Church and Gale (1991) show raw counts are unusable because most cells are zero and smooth them with Good-Turing. Brill and Moore (2000) report that a trained string-to-string model beat a single-letter one, and the gain depends on training size. Ristad and Yianilos (1998) learn edit costs by EM from string pairs without alignments; here the alignments are known, so plain counting replaces EM. All of them have the same lesson: sparse counts need a prior. So the design is a Bayesian blend (section 5): with no data the table equals the keyboard prior byte for byte; each pair leaves the prior only as its own evidence accumulates. A pair with fewer than 2 effective observations never moves [est]. Where the crossover lies is measured, not assumed: section 9 replays a synthetic typist with a known confusion matrix and reports top-1 against prior-only as a function of fixes seen. Until that run, treat any number here as a guess [est].

**Keyman deadkey and output events.** Keyman keeps a deadkey as an invisible placeholder in the keyboard's context, matched by a later rule (`dk(backquote) + 'e' > 'è'`), cleared when the field changes or the caret moves (Keyman language reference, `deadkey`). That all happens inside the keyboard. VS Code sees only the text the keyboard emitted, so the editor never observes a deadkey press. The learner therefore records the composed result: a slip with the wrong deadkey is a substitution `è` for `é`, which is exactly how the cost table keys things (NFC grapheme, `keyGrapheme`). Consequences: no keystroke capture is needed (a privacy gain, section 7); an orphaned deadkey leaves no trace and a swapped keystroke order inside a composed sequence cannot be seen, so both stay out of scope, matching Speller 1.0's "deadkey and sequence slips" as later. One-keystroke-to-many-graphemes output is aligned grapheme by grapheme like any text.

**Privacy wording.** Section 7. It extends correction-data.md's user scope: local, per user, per language, never uploaded (the cost table goes inline to the local PanGloss `serve` process only, not the counts), exported only by an explicit command.

## 2. Signals and alignment

Both signals yield a pair `(typed, intended)` for one word, in the language of the span, after NFC. Everything below happens in the extension host; no keystrokes and no surrounding text are read.

| Signal | Trigger | Keep when |
|---|---|---|
| A. Accepted quick fix | The user applies a `Fix to...` suggestion. `typed` is the flagged word, `intended` the suggestion text. | Always, apart from the filters below. This is the same event correction-data.md records as "accepted suggestion", so one hook serves both. |
| B. Fast delete-then-retype | `onDidChangeTextDocument`: within about 500 ms, characters of one word are deleted and a replacement is typed at the same offset, and the finished word differs from the snapshot taken before the deletion. `typed` is that snapshot. | The finished word is accepted by the grammar (verdict cache or `check`) and the snapshot was not, so the pair is a correction and not a rewrite. |

Filters, for both: a single changed region inside one word (no whitespace in either side); `reason` is not undo or redo; the inserted text is typed (one or a few characters per event), never a paste; one cursor; edit distance at most `maxEdits` (2); otherwise the pair is a different word, not a typo, and is dropped. B waits for the word to end (a space or punctuation, or the caret leaving) before it decides, and the 500 ms gap [est] is a setting, not a constant.

Alignment is a Damerau-Levenshtein backtrace over NFC graphemes (the `keyGrapheme` segmenter, `Intl.Segmenter`), not diff-match-patch. dmp works on UTF-16 code units with a semantic clean-up pass, so it splits a base letter from its combining mark and merges neighbouring edits, which is wrong for a table keyed by grapheme. Ties prefer, in order, transposition, substitution, then indel, so `teh` to `the` is one `trans` and not a delete plus an insert. Output per pair: a list of ops `sub(x_typed, y_intended)`, `ins(y)`, `del(x)`, `trans("xy")` with KCG's reading: `trans["xy"]` means typed xy, meant yx (the `CostTable` doc comment already uses it), `sub[typed][intended]`, `ins[g]` is an extra typed `g`, `del[g]` a missing `g`. Aligner version `alignVersion` is stored so a changed aligner can be recognized.

Exposure, the KCG denominator. KCG divide error counts by how often the character was typed. Fixes alone carry no denominator, so the store keeps one integer `W`, the number of words completed while learning is on, with no content. The per-grapheme frequency `f_x` comes from text vern already has (the language's accepted words or roots), uniform over the layout's keys if none. Exposure of `x` is `W * f_x`.

## 3. Storage format and location

One file per language in the user scope of correction-data.md: `<globalStorageUri>/typing/<lang>.json` (machine-local; VS Code's `globalStorage` is not synced by Settings Sync). It sits inside the 1 MiB per-language and 4 MiB user caps of correction-data.md section 4 and is counted against them; it is expected to be far smaller [est, unmeasured]. correction-data.md's user-scope store has no opt-in; this learner has its own explicit, stricter default-off opt-in, and both stores may hold signal-A data, so one Reset clears both (section 6). Writes are write-temp-then-rename.

```json
{ "schema": "vern.typingCounts/1", "lang": "swh", "alignVersion": 1,
  "asOf": "2026-12-09T10:00:00Z", "halfLifeDays": 180, "events": 212, "words": 5400,
  "sub": {"é": {"è": 3.2}}, "ins": {"e": 1.1}, "del": {"a": 0.9}, "trans": {"ie": 2.0} }
```

Counts are decayed real numbers. No word, no typed or intended string longer than a grapheme or an adjacent pair ever enters the file, so a stolen file shows a confusion profile and not a vocabulary. This differs on purpose from correction-data.md, which stores whole pairs. The learner shares the signal-A hook with that store but keeps its own file; if the pair store exists the counts can be rebuilt from it after an aligner change, and if it does not they are simply re-learned. Workspace scope and sharing stay out, as decided for v1 (O57).

## 4. Decay

Exponential, one timestamp per file, applied lazily: before every write and every table build, multiply all counts and `words` by `2^(-days since asOf / halfLifeDays)`, set `asOf` to now, and drop cells below 0.05 [est]. Half-life 180 days [est]: long enough that a quiet month does not erase a habit, short enough that a changed keyboard or phone washes out in about a year. Per-cell recency is not kept; one clock is enough and keeps the format flat. A "Reset learned typing" command deletes the file.

## 5. Blending counts with the keyboard prior into a costTable

Let `P` be the keyboard table (PanGloss `keyboardCostTable`). Its cost `c0(k)` is the listed cost, else the operation's default `d_op` from `defaultCosts` (sub, ins, del 1.0; trans 0.8) and `rho_def` a reference error rate for an unlisted pair, 1e-3 [est]. A cost is read as a rate: `rate = rho_def^cost`, so cost 1 is `rho_def` (a trans at 0.8 reads as a higher rate, by the same formula) and cost 0.5 is 0.032. For an operation on grapheme(s) `k` with decayed count `n_k` and exposure `e_k`:

```
prior_rate = rho_def ^ c0(k)              (c0 = d_op if k not in P)
rate       = (n_k + m * prior_rate) / (e_k + m)
cost(k)    = clamp(ln(rate) / ln(rho_def), c_min, d_op)     c_min = 0.2, m = 20 [est]
```

`m` is the prior's weight in pseudo-observations. With `n_k = 0` and `e_k = 0` this returns `c0` exactly, so a fresh user gets the keyboard table. Many observations of `k` pull the cost down toward the observed rate, and a listed pair never seen in a large exposure rises toward its operation default, so "this typist does not slip onto that neighbour" is learned too. A pair with `n_k < 2` keeps its prior cost, as a noise guard [est]. A learned cell never costs more than its operation's default, and a cell equal to the default is omitted, so the table stays sparse, listed means cheaper, and `defaultCosts` is unchanged; with no data `trans` stays `{}`. Insertions and deletions use the grapheme's exposure; transpositions use `W` times the pair frequency. Round to 3 places like the keyboard table PanGloss builds.

The result is a normal table: `schema: "pangloss.costTable/1"`, `source: "user"` (ADR 0022 lists `user`), `id: "user:<lang>+<base id>#<sha8 of the table body>"`, `version: "<base version>+typing<n>"`. PanGloss caches by content hash, so a changed table is a cache miss: rebuild at most once per session start, and again only after 25 new events [est], so ranking is stable while someone types. If PanGloss rejects the table (`bad_request` naming a field) vern falls back to the keyboard table and says so in the output channel; it does not retry or patch the table.

## 6. Opt-in UX

- Setting `vern.spell.learnTyping`, default off, scope `machine` (a workspace or repo cannot switch it on for someone). Per language override is not offered in v1.
- One prompt, the first time a quick fix is accepted with the setting off: "Vern can learn your typing habits to rank suggestions better. It stays on this computer. [Turn on] [Not now] [Never ask]". "Not now" asks again after 30 days [est]; "Never" is remembered in global state.
- A status line in the spell settings view: events seen, words, when the table last changed, and whether the learned table is in use. "Show learned typing costs" lists the top pairs with counts.
- Commands: `Vern: Export typing costs`, `Vern: Reset learned typing and corrections`. Turning the setting off stops recording at once; it keeps the file until Reset (one command that clears this file and the correction-data store together, with a confirm), and the table stays in use only while the setting is on.

## 7. Privacy wording and export

Text for the prompt and the README: "When this is on, Vern notes which letters you replaced, added, dropped or swapped when you fix a word, together with a count of how many words you typed. It does not keep the words, the text around them, or your keystrokes. The notes stay on this computer in your user data and fade over time. Only a table of costs built from them is passed, to the spell-checking program running on this computer when it ranks suggestions; nothing is sent anywhere else. You can look at them, export them, or delete them at any time." This is consistent with correction-data.md: user scope, machine-local, never shared, exported only by the user. Two points go beyond it and are stated: the learner counts words typed, and aggregated counts are weaker evidence of a person than the pair store.

Export is explicit and plain text: `Vern: Export typing costs` writes to a place the user picks (a save dialog, no default under the workspace, so it is not committed by accident) two files: `typing-costs.<lang>.tsv` (`op, typed, intended, count, exposure`, sorted, deterministic) and the blended `typing-costs.<lang>.costTable.json`. Nothing is uploaded by vern; sharing the file is the user's act.

## 8. Phasing and dependencies

1. The signal-A hook and aligner, with correction-data's store (no engine dependency).
2. Counts, decay, blend, table injection into `suggest` (needs only what #111 already sends).
3. Signal B.
4. Replay measurement of `m`, `rho_def`, half-life and the minimum evidence; tune the `[est]` values. Any change to these bumps `COST_MODEL_VERSION` so cached tables rebuild.

## 9. Test plan for when it is built

- Aligner: sub, ins, del, trans; ties; NFC versus combining marks (`é` as `e` plus acute); surrogate pairs; a Keyman-composed `è` against `é` is one `sub`; distance above 2 is dropped; empty and equal words.
- Signals: A records once per applied fix; B with fake timers at 499 ms and 501 ms; paste, undo, redo, multi-cursor, a rewrite whose result the grammar rejects, and a word that was valid before: none record.
- Blend (property tests): zero data returns the keyboard table byte for byte; costs stay in `[c_min, d_op]`, trans included; at fixed exposure and above the `n_k` gate, more matching evidence never raises a cost; a seen pair is below its prior and an unseen pair in large exposure is above it; `n_k < 2` leaves the prior; output validates against PanGloss's `pangloss.costTable/1` JSON Schema (ADR 0022 says it is published under docs/formats; it is not on PanGloss main yet, so until then validate against the `CostTable` type and ADR 0022).
- Decay: halving at one half-life, pruning below 0.05, the same result whether applied in one step or two.
- Storage: round trip, crash between temp write and rename, over-cap behaviour shared with correction-data.
- Privacy: after a scripted session no word, no string longer than a grapheme pair appears in the file; setting off records nothing; Reset deletes; the setting cannot be turned on from workspace settings.
- Replay (the evidence for the open question): a synthetic typist with a known confusion matrix different from the keyboard prior generates typos for a vern test word list; report top-1 and MRR of `suggest` against prior-only at 10, 50, 200, 1000 fixes, and the point of crossover. This also reveals whether `m = 20` is sensible.
- Integration: through `serve` with a stub `suggest`, the learned table is sent inline and `cost` ordering changes; a rejected table falls back; export files are deterministic.
- vscode tests only under xvfb or CI.

## Decisions for the owner

1. Exposure: keep a single word counter `W` and frequencies from the language's own text so costs are true rates (recommended), or store error shares only and drop the counter (no new observation, less accurate).
2. Counts only in the learner's file, no words, separate from correction-data's pair store (recommended), or derive everything from the pair store (one store, but the learner then holds words and its stricter opt-in cannot stand apart from correction-data, which has none for user scope).
3. Defaults `halfLifeDays` 180, `m` 20, minimum 2 observations, prune 0.05, rebuild after 25 events, 500 ms, 30-day re-ask (all estimates): accept as estimates to be tuned by the replay run?

## Sources

- Kernighan, M., Church, K., Gale, W. (1990). A spelling correction program based on a noisy channel model. COLING 1990.
- Church, K., Gale, W. (1991). Probability scoring for spelling correction. Statistics and Computing 1(2).
- Brill, E., Moore, R. (2000). An improved error model for noisy-channel spelling correction. ACL 2000 (aclanthology.org/P00-1037). I could not extract the PDF text here, so no figures are quoted.
- Ristad, E., Yianilos, P. (1998). Learning string-edit distance. IEEE TPAMI 20(5).
- Damerau, F. (1964). A technique for computer detection and correction of spelling errors. CACM 7(3).
- Keyman Developer, language reference, `deadkey`: help.keyman.com/developer/language/reference/deadkey (read 2026-12-09).
- PanGloss ADR 0022 and `docs/design/speller-1.0.md` (origin/main, 2026-12-09); vern `packages/engine/src/keyboard/`.
