# vern agent rules

vern is a tech demo: a VS Code extension (TypeScript, React webviews) that lets people try the PanGloss parser
on their local FieldWorks projects. v0 engine = the PanGloss CLI (`pangloss serve`: parse, check, screen, segment). Architecture: docs/design/pangloss-service-architecture.md and decisions.md; one PanGloss contract, no sprawl; .fwdata never goes into WASM.

## Hard rules
- Work directly on `main`. Small commits, rebase before push, fast-forward only. No long-lived branches.
- NEVER write to a FieldWorks project (`*.fwdata`, anything under `C:\ProgramData\SIL\FieldWorks\Projects` or
  `/mnt/c/ProgramData/SIL/FieldWorks/Projects`). Read only; tests and recordings use a COPY under a tmp dir.
  Never commit a `.fwdata` or a pangloss binary.
- PanGloss is pinned in `pangloss.pin.json` (tag, per-platform sha256). Change the pin only in its own commit,
  re-record transcripts in that commit, and say why. Never download an unpinned binary.
- All engine access goes through `PanGlossEngine` in `packages/engine`. No other package spawns PanGloss.
- `packages/ui` stays host-agnostic: no `vscode`, no `node:*`, no `acquireVsCodeApi`, no direct engine calls.
  The host reaches it through the typed RPC in `ui/src/protocol.ts` and `rpc.ts`.
- No migrations, no legacy shims, no compat aliases. Delete the old thing.
- Heavy commands (npm install, builds, tests) run capped:
  `systemd-run --user --scope -p MemoryMax=8G nice -n 10 <cmd>` (4G for the real binary).

## Layout
- `packages/engine`  `PanGlossEngine` + types, `FakeEngine`, `CachingEngine` (the one in-session memo of word analyses, keyed by the grammarId + configHash the engine reports and honouring `cacheable`; the extension wraps every pool engine in it, so panel, hover, Guide checks and search share it; not the persistent O21/O47 verdict store, which lives in PanGloss), `ServeClient` (JSONL over stdio, serial queue; a request takes an AbortSignal and an abort sends serve `cancel`; a line over serve's 1,048,576 bytes is refused before sending), `ServeEngine`, `fake-pangloss.ts`
  (FakePangloss: replays a transcript, and answers an unrecorded `segment` with `fake-segment.ts`; run `node src/fake-pangloss.ts <transcript>`). Node only.
  `search/`: morpheme search (`searchMorphemes`, `searchWorkspace`: gloss/category resolved to entry ids with a `Lexicon`, wordforms found with `@vern/extract` and split into words by PanGloss's `segment` op (`PanGlossEngine.segment`; vern adds the single-hyphen join; one format table in `@vern/extract` `formats.ts`: extension or languageId to extractor, code grammars lazy from `dist/grammars`; each file is extracted once per search (`extractFiles`) and routing and word-finding share it; one `VernacularFilter` (`vernacularFilter`, `chooseGrammar`'s script-aware match); extractor diagnostics shown as "vern extract" problems), the query's marks go to `PanGlossEngine.screen`, the `screen` serve op; `screen.ts` batches 2000 words / 800,000 bytes per request, a stopped request is an error with the stop reason, a refused query is a `refused` status with the build's code).
- `packages/engine/src/language/`: language per span (#20). `languageSourcesFor` is the only place sources are assembled (markup, file front matter, `languageMap` and `languages` from the merged `pangloss.config`, project default); features never call it directly but go through the host's `LanguageHost` (`vscode/src/language-host.ts`, config per owning workspace folder). `language/grammar.ts` `chooseGrammar` picks the project for a span's ordered languages (#21: first language a project's vernacular includes, then the default project for an empty set, else skipped); `createRouter(pool, {catalog, defaultProject})` routes by it and `searchWorkspaceRouted` searches per project; the host's catalog is the open project plus `vern.grammarProjects` (`vscode/src/grammar-catalog.ts`). Hover, the analysis panel and the Guide's interlinear checks route the same way (#95): `words/routed.ts` (`routedWordAtOffset`, `routedWordsOfText`) finds each word with the segmenter of its span's project and returns that project; the host's `currentCatalog` syncs `vern.grammarProjects`; the controller analyses a word under its project (`Target`); a Guide example's language is its word line's writing systems (`exampleLanguages`) and an example no project covers is `no-grammar`, never parsed by the open project. Text in a language no project has gets no analysis (the `Vern: ... no Vern project has` info on the command).
- `packages/engine/src/spell/`: spell checking on PanGloss's `check` and `suggest` serve ops (never `parse`, never `screen`). `PanGlossEngine.check/suggest` return `unsupported_op` when the loaded server's `ready.capabilities` lacks the op; `SpellEngine` has no gate on `state` (a pooled engine is idle until a request loads it), so "this PanGloss lacks check" is decided only by that answer. It dedupes words, batches (default 100, clamped 1..65,536, so hover and follow can run between batches on the FIFO serve), cancels by signal, and caches finished verdicts in a `SpellCache` keyed (project, grammarId, configHash) plus, per entry, casePolicy, language set and word. `RoutedWord.lang` is the project's own vernacular tag for the span's language, sent as `languages`. `packages/vscode/src/spell-checker.ts` (findings, categories and wording, quick fixes), `spell-ignore.ts` (per-language plain word lists at `<workspace folder>/.vern/spell/<language>.txt`, applied after the verdict), `spell-controller.ts` (vscode-free: one `LatestOnly` per document, off switch, word cap, once-only output lines, lazy `suggest`; refreshes go through the same runners) and `features/spellcheck.ts` (wiring; settings `vern.spell.enabled`, `.severity.<notRecognized|misspelled|wrongScript|incomplete>` (error|warning|information|hint|off; information, information, information, off), `.suggest.timeoutMs` (1000), `.suggest.maxSuggestions` (10), `.debounceMs`, `.maxWords` (5000 distinct words; larger documents are skipped with one output line)). The `ignoreWord` command and "Fix all wrong-script letters" (`source.fixAll`) are in `features/spellcheck.ts`; `SpellEngine.slow` (no `screen` capability) plus the reply's `screen` (`used|unavailable|refused`) and `maxEditsApplied` from `suggest`; `screenCannotAnswer` in `screen.ts` is the one refusal reading, shared with search sends `suggest` maxEdits 1 and labels the fixes; the `wrong-script` status is inert until PanGloss sends it (`FakeEngine` `wrongScript` and `screen` test it). Without `check` there is no diagnostic and no UI, one output line; without `suggest` the lightbulb offers nothing. Design: `docs/design/spellcheck.md` (status note at its top).
- `packages/engine/src/keyboard/`: keyboard cost tables for spell `suggest` (#111). `buildCostTable(layout)` makes a sparse `pangloss.costTable/1` from ISO-positioned key layers (priors named in `costs.ts`, geometry in `grid.ts`); bundled CLDR release-42 layouts (`data/layouts.generated.json`, generated by `scripts/gen-keyboard-layouts.mjs` from `vendor/cldr-keyboards/`, `--check` is in `npm run check`; Unicode licence in `data/UNICODE-LICENSE.txt` and THIRD-PARTY-NOTICES) with BCP 47 -> layout in `data/layouts.json`; `importKmp` reads a user-supplied .kmp (own bounded ZIP reader, .kmx via `@keymanapp/common-types`; nothing is fetched or bundled from Keyman); `resolveKeyboard` = `vern.spell.keyboard` setting, else layouts.json, else US QWERTY; `KeyboardStore` caches per project. `suggest` carries `costTable` only when `ready.capabilities` lists `suggest.costTable` (the name pinned on PanGloss #1058). Host: `vscode/src/spell-keyboard.ts` (vscode-free) and `features/spell-keyboard.ts` (status bar, "Vern: Import Keyman keyboard").
- `packages/fieldworks` `openProject` (cache copy, L17) and `ProjectIndex` (streaming saxes reader of the .fwdata and LDML). Node only; see its README.
- `packages/ui`      React components (`AnalysisPanel`, `EntryCard`, `GuideView`), `primitives/` wrapping vscode-elements, typed RPC. `ui/host` is the React-free entry.
- `packages/vscode`  extension (`src/`), webview entry (`webview/`), `build.mjs` (esbuild), `vite.webview.config.ts`.
  Package name is `vern` (extension id `johnml1135.vern`). `src/engine-session.ts` is the vscode-free engine side (binary, pool and router, settings snapshot, serve limits per owning folder; tested on its own); `src/webview-panel.ts` opens every panel and the rpc server records calls; `webview/host-rpc.ts` is the one page rpc client; `extension.ts` only wires.
- `apps/web`         Vite browser harness for UI iteration; Playwright smoke test in `e2e/`.
- Notes and research live in /home/johnm/work/vern-notes (a local notes folder, not a repo); the design reports are indexed in `docs/design/`.

## Commands (repo root; Node 24, npm workspaces; install from WSL only)
- `npm run build`        tsc -b, esbuild extension, Vite webview and harness
- `npm run check`        biome ci + tsc -b + unit tests (the gate before every push)
- New worktrees: `.stile/on-worktree-new` runs `npm ci --prefer-offline` (~8 s) so `npm run build` works at once; it fails loudly
  if node/npm is missing or the Node major differs from `.nvmrc`. `VERN_WORKTREE_INSTALL=0` skips it. (stile runs main's copy of the hook.)
- `npm run test:unit`    vitest, all packages
- `npm run test:vscode`  builds, then @vscode/test-cli. Locally ONLY under `xvfb-run -a` (headless). NEVER set `DISPLAY=:0`:
  on WSL it pops VS Code windows on the owner's desktop. No xvfb installed? Let CI run it (push and watch the vscode job).
- `npm run test:e2e`     Playwright (chromium) against `apps/web`; first `npx playwright install chromium`
- Live swh test (`packages/vscode/src/analysis-live.test.ts`): also `VERN_TEST_SWH` = a COPY of swh.fwdata.
- Live test: set `PANGLOSS_BIN` to a real pangloss binary; otherwise `engine/test/live` is skipped. CI job `live` runs them on every PR: it fetches the pinned binary with `scripts/fetch-pangloss.mjs` (sha256 and size checked) and the MIT witness at a pinned fieldworks-parser-conformance commit, then prints cold and warm `screen` timing (`scripts/time-screen.mjs`, #107; its step is `continue-on-error`). The copy rule (project file alone, named `w.fwdata`, no WritingSystemStore) is code in `scripts/witness-copy.mjs`, used by the job and by `record-transcript.mjs`. The pin `WITNESS_SHA` (ci.yml) moves with the transcripts, and a PanGloss pin bump changes the `engineBuild` part of `grammarId`, so every transcript is re-recorded with the new pin.
- F5 in VS Code (Remote-WSL) runs "Run Extension" from `.vscode/launch.json`.

## Test pyramid (lowest level that can catch the bug)
1. engine: unit + transcript replay through FakePangloss, no binary. Most tests live here.
2. ui: Vitest + Testing Library + happy-dom.
3. live: few tests against the pinned binary (`PANGLOSS_BIN`).
4. extension: few `@vscode/test-cli` tests; assert commands and RPC calls, not webview DOM.
5. e2e: a handful of Playwright tests on the harness.
A fix starts as a failing test. Transcripts are golden files; each carries the pin tag in its header.

## Toolchain notes
- TypeScript 7.0.2 works with Vitest 5, Vite 8, esbuild, Biome 2 and @vscode/test-cli. If a tool breaks on TS 7, pin `typescript@^6` and say why here.
- Source files import with `.ts`/`.tsx` extensions (`allowImportingTsExtensions`, `erasableSyntaxOnly`); Node runs `.ts` directly.
- VS Code stable 1.149 bundles Node 24.22; esbuild targets node22.
- The pangloss binary is downloaded on first use into globalStorage and sha256-checked (`resolvePangloss()` in `packages/vscode/src/pangloss-resolve.ts`); `vern.pangloss.path` overrides it.
- `ServeEngine` (engine) implements `PanGlossEngine` over `pangloss serve`; `analyze` does `full` (traceDetails) and `light` (plain parse). FakePangloss reads its transcript from `--project`; a `{"type":"crash"}` response exits without replying. Live test: `PANGLOSS_BIN` + `VERN_TEST_FWDATA` (a COPY of the MIT conformance witness `adhoc-prohibition-affix-environment-copies`). Recorded transcripts for it come from `node scripts/record-transcript.mjs <binary> <witness-fieldworks-dir> <requests.jsonl> <out.jsonl> "<note>"` (it refuses a binary that is not the pin); the live test replays them against the real binary. `suggest` is not in the pinned release, so its transcripts are hand-written; the Indonesian transcripts are older and not re-recorded.

## Style
- TypeScript strict, ESM, no default exports in libraries, no `any` without a comment saying why.
- Biome only (`npx biome check --write .`). No Prettier or ESLint.
- CSS uses `var(--vscode-*)` tokens through `ui/src/primitives/theme.css`; no hard-coded colours outside the harness.
- Comments explain why, are short, and never restate the code.
- Engine errors are values (`Result`), shown in the UI; never swallowed.

## Before saying done
Run `npm run check`; for extension changes also the vscode tests (headless xvfb or CI, never DISPLAY=:0). Report what you ran and what you saw.
