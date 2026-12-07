# Morpheme search in the browser: what the screen side costs in WASM

Date 2026-12-07. PanGloss main 7453b1e2c (v0.39.17). Tags: [meas] measured by me, [doc] from PanGloss docs/issues, [inf] my inference.

## 1. Mechanics

(a) Parse everything and filter. Works today in wasm. `pg-wasm` `analyzeWord`/`analyzeText` already return per-analysis `morpheme_ids` and `root_morpheme_index` (`pg-wasm/src/lib.rs:44,535`), plus a host word cache (`:325-330`). Dedupe the text to word types, parse each once, keep a map morphemeId -> occurrences, filter in TS. Exact, no new engine code. Cost is the parse ([doc], section 3).

(b) Marked screen as a prefilter. `pangloss screen --query` (#699, closed, shipped): `NfaLayer::marked` copies a layer twice, the queried tag moves an arc from copy 0 to copy 1, only copy 1 is final; the marked layer is reduced and run through the lazy `Screen` DFA. Answer per word: `no` (HC has no analysis using the morpheme), `maybe`, `undecided`. Then parse only the `maybe` words with the Morpher to confirm. Sound by one-sidedness (ADR 0017). [doc: docs/formats/screen.md, docs/research/screen-morpheme-query.md]

(c) Nothing else in the code for wasm. Native `serve` has `match`/`effects`, but those are not in wasm. Motif's own corpus morpheme search does (a), not (b): a full `pangloss batch --analyses --morph-spans` parse index, cached (search.md section 1). `--query` there is the Affected Set engine.

Compile time vs runtime, by code location [read]:
- Compile time: `pg_foma::cascade_intersect::build_cascade` (grammar -> `CascadeLayers`/`NfaLayer`s). Its phonology nets call the foma library (`phon::compile_nets`). Also `cascade_intersect::query::resolve` (authored id -> tag/layer), which lives in pg-foma, the compiler crate.
- Runtime, no foma use (grep of `pg-foma-runtime/src/cascade` finds no `foma::`): layer reduce/determinise/compose (`ScreenLayers::build`), marking (`NfaLayer::marked`, `with_query_screen`), and the `Screen` lazy subset-construction walk. The runtime crate depends only on rustc-hash, pg-grammar, pg-parse, pg-rules in that module (`cascade/analyzer.rs` and `readout.rs` use pg_grammar/pg_parse).
- The DFA is lazy and memoised per run (sme: 10,721 dstates after 4,200 words [doc]), so there is no "precompiled DFA" to ship. What a pack could carry is the layers (+ the id->tag table). There is no serialiser for them: #664 says "the cascade layers have no serialisation" (open). `.pgpack` today (#138/#139, open) carries the old foma payload only, no producer, and `pg-wasm` builds no analyzer from it. So: yes, a pack could carry precompiled layers so the browser needs only the runtime, but that is new work in three places: layer (de)serialiser (#664), the id->tag resolver moved out of pg-foma (or its output serialised), a pack section.
- Caveat: marking and reduction still run in the browser at query time (each query builds its own marked screen: 21-247 ms in the spike, 1.1-4.6 s on real sme [doc/meas by vern search.md]). Only the build_cascade step moves to pack-build time.

## 2. Size

Toolchain: wasm32 is installed only for rust 1.100.0 and stable (not the repo-pinned 1.99.0); I built with `cargo +1.100.0`. `wasm-bindgen` CLI, `wasm-pack`, `wasm-opt`, `brotli` are not installed, so no bindgen/opt pass. I built raw `cargo build --release --target wasm32-unknown-unknown` (workspace release profile: fat LTO, opt 3) and stripped custom sections (name, wasm-bindgen metadata) with a script, which approximates post-bindgen size. gzip -9 and xz -9 shown; brotli is typically 10-15% under gzip [inf]. wasm-opt -Oz would likely cut another 10-20% [inf, not measured].

Probe crate (since deleted) = a cdylib calling the real entry points: `Screen`+`ScreenLayers::build`+`with_query_screen` ("screen"), or `pg_grammar::load` + `build_cascade` ("compiler").

| build [meas] | stripped | gzip -9 | xz -9 |
|---|---|---|---|
| pg-wasm today (HC engine, no screen) | 2.71 MB | 927 KB | 654 KB |
| screen runtime alone (probe) | 0.39 MB | 100 KB | 79 KB |
| screen + full compiler alone (probe) | 2.06 MB | 624 KB | 439 KB |
| pg-wasm + screen runtime | 3.18 MB | 1,025 KB | 711 KB |
| pg-wasm + screen + compiler | 4.28 MB | 1,350 KB | 913 KB |

Deltas on top of pg-wasm:
- Screen runtime (screen + marked query + reducer): +0.48 MB raw, +98 KB gzip. So "about 0.5 MB, 100 KB over the wire", not 10 MB.
- Full compiler (build_cascade + foma) on top of that: +1.10 MB raw, +325 KB gzip. Screen + compiler together over today's pg-wasm: +1.57 MB raw, +423 KB gzip.
- Old datapoint [doc]: foma-fst-plan.md:436 recorded a 1.58 MB bundle with the foma engine in 2026-11 (older, different engine); consistent in order of magnitude.
- Not measured: Morpher query cost in memory; real-grammar layer RAM in wasm32 (4 GB address cap, 2 GiB-ish practical); the probe screens only a trivial identity layer, so code size is right but nothing about data.

Precompiled layers per grammar (swh/sme): no artifact or doc records a size. What exists [doc]: a grammar A screen has 12 layers; Zone 0 raw 2,318 states, ~37 distinct after reduction; a composed 23-layer run is 762 states / 11,763 arcs; sme 4,200 words give 10,721 memo dstates. [inf, weak] with ~16-24 bytes per arc, tens of KB for phonology, and the lexical (root) layers scale with the entry count (sme 12,427 entries, ceb 24,191), so plausibly 0.2-3 MB per grammar uncompressed. The HC XML the browser already loads is larger than that for these projects [inf]. Treat as a guess until #664 produces a serialiser; the first thing to measure is `NfaLayer` state/arc counts on swh and sme.

## 3. Speed, 2,000-word text

(a) full parse, Morpher in wasm [doc, native figures; wasm slowdown over native not measured, likely 1.5-3x, inf]:
- toy grammar 0.064 ms/word; swh 1-5 ms plain; sme about 5-6 ms/type; PanGloss doc claims 70-90 ms/word on a 22k-entry grammar (serve-protocol.md:3) and tam ~250 ms/word is a screen figure, not parse.
- 2,000 tokens is roughly 600-1,200 types [inf]. At 5 ms/type: 3-6 s native, maybe 5-15 s in wasm [inf]. At 70-90 ms/type: 1-2 minutes. Cached after the first pass, so a second morpheme query is free (index in memory).

(b) screen + confirm [doc, native]:
- swh 99 us/word; sme 4,200 words about 2 s; sme 2,209 types with 1 screen + 5 queries: 12.7 s run, each query's marked-screen build 1.1-4.6 s; #699 spike: 0.5-163 us/word cold, 0.05-0.25 us/word per extra query warm, 21-247 ms to build a query. tam is slow (~250 ms/word screen).
- Precision: roots 93-100% in one grammar, 6-76% in another; affix rules 0.1-76%; compound 2%. So survivors for one root query are a few percent [inf], and confirming them costs survivors x parse ms.
- 2,000 words, one query, mid grammar [inf]: screen run well under 1 s plus 0.1-5 s query build plus ~5-10% survivors x 5 ms = under 1 s. About 1-6 s total, versus 5-15 s for (a) at 5 ms/type. For 70-90 ms grammars (b) wins big (parse only the survivors); for small texts on fast grammars the query build dominates and (a) is as good.
- Hard limits: cascade refusals give `undecided` for every word (ceb: 41,748 of 41,748 refused; sme refused on main until #683 per one doc note), so (b) must fall back to (a) per grammar. `GuessRoots` on also makes every row `undecided` unless `--guess=false`.

## 4. Recommendation

1. v0: do (a) only. Parse word types once with the wasm Morpher, cache `morpheme_ids` per type, filter in TS. It costs 0 bytes of WASM, is exact, and a morpheme index is also what the analysis view needs.
2. If texts get big or the grammar is slow: add the screen RUNTIME only (about +0.5 MB raw / +100 KB gzip, so size is not the objection), as a prefilter with parse-confirm and automatic fallback to (a) on `undecided`. Do not put the compiler in wasm: it is +1.1 MB raw / +325 KB gzip over that, breaks `wasm_excludes_compiler.rs`, and buys nothing a pack cannot do at build time.
3. The pack must carry (new, gated on #664 and a pack section): serialised cascade layers (not a DFA, which is lazy), the authored-id -> tag/layer table (today in pg-foma `query::resolve`), the HC XML for confirmation, and the build id. Owner decision needed: A) serialise layers in the pack (browser runs marking/reduce/Screen) or B) stay with (a). I would choose B now, A when a measured per-grammar layer size and a real texts timing exist.

Sources and probe: probe workspace `/home/johnm/work/PanGloss.worktrees/wasm-size-probe` was removed with `stile worktree remove --force` (my own scratch edits only). Artifacts in `/tmp/claude-1000/s/791105076789/scratchpad/*.wasm` may be cleaned. Nothing pushed.
