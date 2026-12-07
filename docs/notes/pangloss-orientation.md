> Research snapshot of 2026-12-07 at PanGloss origin/main 6ce35333. Not maintained; re-check before relying on it.

# vern orientation, 2026-12-07
PanGloss = /home/johnm/work/PanGloss.worktrees/seed-main (origin/main 6ce35333). Motif = motif.worktrees/seed-main. Paths below are relative to those.

## Facts

### 1. Grammar loading
- `.fwdata` is read directly, with no FieldWorks export step and no FieldWorks install. `README.md` "Grammar inputs" table and `docs/grammar-inputs.md:1-25`. Also accepted: `.json` pg-snapshot, and legacy HC `.xml` ("being sunset").
- Pipeline: `pg-fwdata` streams the XML into a Snapshot, then `pg_grammar::compile_project`, a port of HCLoader.cs (`docs/grammar-inputs.md:12-25`). The importer is tolerant: dangling refs and stale ad-hoc rules become warnings (stderr, or `ready.diagnostics` in serve).
- It needs only the `.fwdata` file. It does not use the LCM cache or FieldWorks. A live FLEx instance may hold unsaved edits, because the file on disk is the last save.
- Cost: serve doc measures "load and compile 7-9 s per process, parse 70-90 ms" on a 22,237-entry project (`docs/formats/serve-protocol.md:3`).

### 2. User-facing surfaces
- CLI (`docs/cli.md`; `pangloss --describe` prints every verb and flag as JSON):
  - `parse <grammar> <word> [--gloss] [--natural-gloss=eng] [--trace --json --trace-details]` for one word. Default stdout is `word<TAB>signature`, where signature is the sorted `;`-joined analyses of morph ids (`docs/formats/batch-tsv.md:34`).
  - `batch <grammar> words.txt --out x.tsv [--analyses a.jsonl]`: TSV plus a JSONL sidecar of ordered Form/MSA/InflType GUIDs per reading (`docs/parse-analysis-format.md`, schema `pangloss.parse-analysis` v1).
  - Others: `generate`, `import`, `grammar-health`, `stats`, `screen` (`docs/formats/screen.md`), `why-not`, `fst-verify`, `export-hc-xml`.
- Long-running mode exists: `pangloss serve --project <path.fwdata>` (`docs/formats/serve-protocol.md`, schema `pangloss.serve` v4).
  - JSONL over stdin/stdout. It prints `{"type":"ready","loadMs":..,"diagnostics":[..]}`. Then a request `{"id":"1","op":"parse","word":"x"}` returns `{"id","type":"result","exitCode","status":"ok|CAP|TIMEOUT|MEMCAP|SKIPPED","workSteps","guessed","result":...}`.
  - With `traceDetails:true`, `result` is the full trace-details JSON document (`docs/formats/trace-details.md`). With the default, `result` is the one-line `word\tsignature` string.
  - Other ops: `generate`, `inventory`, `match`, `effects`, `shutdown`. Requests are serial, one response per request. Closing stdin exits 0. Errors are typed (`bad_request`, `internal`, ...). A bad startup prints `{"type":"fatal","code":"grammar_load_failed"}` and exits 1.
  - Gap: I found no `gloss` or `natural-gloss` option in the serve protocol doc, and `serve.rs` has only 3 "gloss" hits (probably just the name "pangloss"). The serve parse result gives morph-id signatures, not human glosses. Glosses are a `parse --gloss` feature. I did not verify the exact `--gloss` output shape, because I did not run anything. The trace-details document may carry morph and gloss data. Check it before assuming a gap.
- Library surfaces in the workspace (`rust/Cargo.toml`): `pg-ffi` (C ABI cdylib, `rust/crates/pg-ffi`) and `pg-wasm` (wasm-bindgen cdylib, `rust/crates/pg-wasm`). The WASM build is analysis-only: it loads a precompiled `.pgpack` and excludes grammar compilation (`README.md` near line 93, `rust/crates/pg-wasm/Cargo.toml`). It cannot load a `.fwdata` directly. No node bindings and no LSP found.

### 3. Release artifacts
- Latest tag v0.39.17 (2026-12-07). Many tags per week (v0.39.13 to .17 in days). Motif pins v0.39.15 in `pangloss-release.json`.
- GitHub release assets (`gh release view v0.39.17`): `pangloss-linux-x64` (18.1 MB), `pangloss-win-x64.exe` (17.5 MB), and `pangloss.exe`, which is the same size as the win exe (probably a duplicate alias). Each has a `.sha256`, plus `THIRD_PARTY_NOTICES.md`.
- No macOS and no arm64 release asset. macOS only builds in nightly smoke (`docs/development/releasing.md`: "no macOS file is released").
- Build from source: `docs/development/agent-build-loop.md:142-148` says first build 145 s with a seeded target dir, no-op 18 s. Cold unseeded is longer, and no figure is stated. Not needed for v0 because binaries are published.

### 4. Existing editor work
- grep for vscode / language server / lsp / tree-sitter in PanGloss: only incidental hits (`.gitignore`, a code-comments skill, `docs/code-review-standards.md`). No editor work.
- Motif: no VS Code extension. Only `textediting/` (fwmd, FieldWorks Markdown): ADR 0036 (`textediting/docs/adr/0036-editor-integration-context-and-cli.md`) decides one `fwmd` executable that "may later add `lsp`". The "VS Code client/server architecture, JSON-RPC implementation, editor-server distribution, language id, preview ... npm package approval" are explicitly parked (Motif #57). That is about Markdown records, not grammar parsing. Vern is a separate concern, but avoid colliding with the parked decisions.

## WASM plan (scope change: TypeScript + React + PanGloss as WASM; supersedes the earlier child-process recommendation)
Paths relative to PanGloss `rust/crates/`.

### (a) Does it build to wasm32 today?
- Yes, for the HC-only analysis path. `pg-wasm` is a wasm-bindgen cdylib (`pg-wasm/Cargo.toml:9-11`, `wasm-bindgen = "0.2"`, `serde-wasm-bindgen`, `console_error_panic_hook`). CI job `wasm-js-smoke` ("HC-only WASM JS smoke (required)", `.github/workflows/rust-ci.yml:266-287`) builds for `wasm32-unknown-unknown` with `wasm-bindgen-cli@0.2.126` and runs it under Node 22. `rust/tools/check-wasm-api.js` and `f4-wasm-smoke.js` check the generated package.
- Already gated: `std::time::Instant` replaced by `web-time` (`pg-wasm/Cargo.toml:~32`, workspace `Cargo.toml:121`); mimalloc is only the `pangloss` binary's allocator, "library crates and pg-wasm keep the system allocator" (`Cargo.toml:136`); `#![forbid(unsafe_code)]` in pg-wasm.
- `pg-parse` depends on `rayon` unconditionally (`pg-parse/Cargo.toml:21`), but it is used only by `batch.rs` (`pg-parse/src/batch.rs:34`). It compiles for wasm32 and the parallel batch path is just never called. No threads, so no `std::thread` use found on this path; if you want a smaller binary, put `batch` behind a feature.
- Excluded on purpose: the FST compiler. `pg-wasm/tests/wasm_excludes_compiler.rs:117` asserts `pg-foma` is not reachable from pg-wasm on wasm32. `pg-pack`/`pg-health` carry only plain data for that reason. So wasm has the HermitCrab parser only, no FST.
- Not in the wasm graph: `pg-fwdata`, and the screen engine (`pg-foma`, `pg-foma-runtime`, which depend on the `foma = "=0.5.2"` crate, `pg-foma-runtime/Cargo.toml:21`). The `foma` crate appears to be Rust (foma-rs; `pg-foma/Cargo.toml:28-38` mentions "wasm32 checks in that gate"), so a screen-in-wasm port is plausible but unproven and is not built today.
- Gating needed for fwdata: `pg-fwdata` reads a path (`pg-fwdata/src/lib.rs:95` `import_file(&Path)`), with `std::fs` plus a sibling `WritingSystemStore/*.ldml` read (`:170`). It uses `quick-xml`, `zip` and `sha2` (`pg-fwdata/Cargo.toml:13-19`), which are normally fine on wasm32, but it has never been built for wasm here. Needs a bytes entry point (see b).

### (b) In-memory API from bytes/string?
- HC XML: yes. `pg_grammar::load(xml: &str) -> Result<Grammar, GrammarError>` (`pg-grammar/src/load.rs:467`), exposed as `PanGlossGrammar::new(xml: &str, realize_toml: Option<String>)` (`pg-wasm/src/lib.rs:205`). No filesystem.
- `.fwdata`: not today. Compile is in-memory (`pg_grammar::compile_project(&Snapshot) -> (Grammar, Vec<Warning>)`, `pg-grammar/src/compile/mod.rs:116`; the snapshot is also JSON-deserializable), and a reader-based parser exists (`pg-fwdata/src/xml.rs:338 parse_fwdata_reader<R: BufRead>`), but `mod xml` is private (`pg-fwdata/src/lib.rs:25-30`) and the only public entry points take a `&Path`. Missing: `pg_fwdata::import_bytes(&[u8], name: &str, ldml: Vec<(String,Vec<u8>)>) -> Result<(Snapshot, ImportReport)>`, plus `PanGlossGrammar::fromFwdata(bytes)` in pg-wasm. Small change (factor `import_file_with` over a reader), plus checking the wasm32 build. This is the real blocker for "pick a local project".
- Alternatives that need no PanGloss change for a spike: (1) in Node/VS Code host run `pangloss import X.fwdata --out snap.json` ... but the WASM side takes HC XML, not a snapshot, so (2) `pangloss export-hc-xml` (`docs/formats/export-hc-xml.md`) then feed the XML to `PanGlossGrammar`. Both need the native exe, which the owner ruled out, so they are spike-only.
- Also available: `.pgpack` (precompiled analysis package) via `PgPack::new(bytes: &[u8])` (`pg-wasm/src/lib.rs:622`). The pack loader validates only (grammarId, signature, features); I did not find an `analyzeWord` on `PgPack`, so it is not yet a parse API.

### (c) APIs a JS caller needs (today)
- Word analysis: `PanGlossGrammar.analyzeWord(word) -> UnifiedAnalysisOut` (`pg-wasm/src/lib.rs:496`): `{analyses: [string,string][], structured: [{morphemeIds:number[], rootMorphemeIndex, posId?, guessed, provenance, suppliedRoot?}], capped, wordMemCapped, invalidShape, timedOut, guessed, candidatesGenerated, revision}`. Morpheme ids are indices into `grammar.morphemes`, with no entry-GUID/gloss in this form.
- Richer: `PanGlossGrammar.analyzeText(text, cache, profile) -> {tokens: TokenOut[], newCacheEntries}` (`:281`). Each analysis has `leipzig` (e.g. `1-child`), natural-English `gloss`, `complete`, `residue`, `guessed`, `provenance`, and `morphemeIds: (string|null)[]` per surface morpheme = the morpheme's `<Property name="ID">` (for a FieldWorks-converted grammar this is meant to carry the lexical-entry/form identity; I did not confirm the exact value, check the `:30-60` doc comment). It needs a serialized `pg_analyzer::SegmentationProfile` (required).
- Lexical overlay: `addSuppliedEntry`, `searchSuppliedEntries`, `classCatalog`, `classificationMatrix`, etc. (`:388-488`), a supplied-lexicon feature, not needed for v0.
- Spell check (yes/no/undecided, screen #635/#699): NOT in wasm. It is `pangloss screen` (`docs/formats/screen.md`; `pg-cli/src/screen_cmd.rs`, uses `pg_foma::cascade_intersect::build_cascade` and `pg_foma_runtime::cascade::screen::Screen` -> `Screened`/`ScreenReason`). Contract: `yes` (FST accepts), `no` (never something HC parses), `undecided`. Row `{index, wordform, outcome, reason?}`. For v0 spell check, derive from `analyzeWord`: parse found and not guessed => "known", `invalidShape` => no, otherwise undecided or "guessed". That is HC parse, not the FST screen, but it is correct and available now (the parse is exact; screen only exists for bulk speed).
- Morpheme search (`screen --query`): NOT in wasm. `pg-cli/src/screen_query.rs` / `pg_foma_runtime::cascade::{with_query_screen, MarkSpec, QueryAnswer}`; answers `maybe|no|undecided` per wordform and named query (`docs/formats/screen.md`). Closest wasm-side: none; `match`/`effects` ops exist only in native `serve` (`serve_match.rs`, `serve_effects.rs`).

### (d) Size and load time
- Not measured here (nothing built or run). Evidence available: native serve load+compile 7-9 s for a 22,237-entry FieldWorks project (`docs/formats/serve-protocol.md:3`; the import and compile are included). README says load is 2.5-4.3x faster than v0.12.2. Expect wasm to be roughly 1.5-3x slower than native (inference), so budget 10-25 s for a large project, less for a small one, and run it in a Web Worker.
- A `.fwdata` is "tens of MB" (`docs/grammar-inputs.md`, streaming parser "so there is no whole-file DOM"). Release exe is ~17-18 MB; a wasm module will likely be a few MB (unmeasured; `cargo build` then `wasm-opt` to find out).
- Snapshot JSON and `.pgpack` are the faster-reload forms; a cached snapshot or pack per project avoids re-importing the fwdata on every open.

### (e) Minimal wasm-bindgen surface for v0 (TypeScript-style)
```ts
// exists today in pg-wasm
init(): Promise<void>                                   // wasm init; start() installs panic hook
class PanGlossGrammar {
  constructor(hcXml: string, realizeToml?: string)
  static withWordMemCap(hcXml: string, realizeToml: string|undefined, mib: number): PanGlossGrammar
  analyzeWord(word: string): UnifiedAnalysis            // {analyses, structured[], capped, invalidShape, timedOut, guessed,...}
  analyzeText(text: string, cache: Record<string,CachedWord>|null, profile: SegmentationProfile): {tokens: Token[], newCacheEntries: Record<string,CachedWord>}
}
// needed for "pick a local FieldWorks project" (new, small)
PanGlossGrammar.fromFwdata(fwdata: Uint8Array, projectName: string, ldml?: {name:string, bytes:Uint8Array}[], realizeToml?: string): PanGlossGrammar
PanGlossGrammar.fromSnapshot(json: string): PanGlossGrammar   // fast reload of a cached snapshot
// needed for spell check / morpheme search later (new, larger)
class PanGlossScreen { constructor(grammar: PanGlossGrammar);  // needs foma runtime on wasm32
  screen(words: string[]): ("yes"|"no"|"undecided")[]
  query(words: string[], queries: Query[]): ("maybe"|"no"|"undecided")[][] }
```
Browser/VS Code hosting: reading the fwdata is JS-side (`vscode.workspace.fs.readFile` in the Node/web extension host, or File System Access in the browser), then pass the bytes in; keep PanGloss in a Worker, because a pathological word blocks the thread (`withoutWorkLimits` docs, `lib.rs:211`). Windows-vs-WSL stops mattering: no native binary, and the ProgramData path is read by whichever host can see it (a desktop Windows extension host can read it; a WSL remote host would use `/mnt/c/...`, a web host needs a file picker). A VS Code *web* extension cannot see ProgramData at all, so v0 should be a Node-hosted extension.

### Recommendation
1. Fastest v0: use the existing wasm pipeline with HC XML for a spike (get `export-hc-xml` output once from the CLI), prove hover analysis with `analyzeWord`/`analyzeText` in a Worker.
2. Land `pg_fwdata::import_bytes` + `PanGlossGrammar::fromFwdata` (and check `pg-fwdata` builds for wasm32; add it to `wasm-js-smoke`). This is the one PanGloss item that blocks the "local FieldWorks project" story; hand it to the PanGloss lead.
3. Spell check v0 from HC parse results; real FST screen/query in wasm is a later PanGloss project (foma-rs looks wasm-friendly but is excluded by design today).
4. Measure wasm load time and size on a real project before promising UX; cache the snapshot or pack.
