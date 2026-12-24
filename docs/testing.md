# Testing and pictures

How the tests, live runs, transcripts and README pictures work. Moved out of AGENTS.md on 2026-12-16. The commands themselves are in `package.json`; this page holds what they do not say.

Read this before you: add or change a test, record a transcript, bump a pin, change a CI job, or take a picture.

## Pyramid

Use the lowest level that can catch the bug. A fix starts as a failing test. Transcripts are golden files; each carries the pin tag in its header.

1. engine: unit tests and transcript replay through FakePangloss, no binary. Most tests live here.
2. ui: Vitest, Testing Library, happy-dom.
3. live: few tests against the pinned binary (`PANGLOSS_BIN`).
4. extension: few `@vscode/test-cli` tests; assert commands and RPC calls, not webview DOM.

## Before a push

Each test run's temporary folder is in `/dev/shm` when it is there, writable and has 1 GiB free, else in the normal temporary folder, and is removed at the end, also on a signal or a failure; a SIGKILLed run's folder goes when the next run starts (`scripts/test-tmp.mjs`). In one full `npm run check` the folder peaked at 111 MB (sampled every 100 ms, 2026-12-22); above 300 MB, shrink `backup.test.ts`'s 50 MB case or put it on disk.

`npm run check:quick` (`scripts/check-quick.mjs`) runs the generated-file checks, biome on the changed files, `tsc -b`, and `vitest --changed` from the merge base with `origin/main`, uncommitted and untracked files included. It leaves out the six heavy text-reading tests unless `packages/extract`, the engine's `words/extract.ts`, `search/files.ts` or `internal/util.ts`, one of those tests, `scripts/vitest-global-setup.mjs`, `package-lock.json` or a `vitest.config.*` changed. If it cannot tell what changed it runs `npm run check`.

`--changed` follows imports only, so `READERS` in the script lists the tests that read, bundle or spawn files, with the paths that bring each in (manifest and sources for the package and bundle tests, transcripts and the fake server for the engine ones). A test there looks for new test files that find repository files and are not listed.

It can miss a test that reads a file through a helper and is not in `READERS`, one whose paths there are too narrow, and a heavy test reached some other way. CI runs everything. AGENTS.md has the rules for what to run when.

A test of vern's own stalls measures `process.threadCpuUsage()`, not the wall clock, so a busy machine cannot fail it (it is coarse: a few milliseconds at best). A test about order compares order.

## What a CI run runs

The first job of `ci`, `plan` (`scripts/ci-plan.mjs`, #581), decides which of the six jobs run: `check`, `package`, `vscode`, `startup`, `integration`, `live`. A job is skipped only when the same code has already passed it, and the run's summary says what was skipped, why, and links the run that proves it.

| Run | Skips | When |
|---|---|---|
| pull request | all but `check` | only documents changed since an earlier commit of the branch on which all six ran and passed |
| push to `main` | all six | a successful pull request run of this exact commit proves it, and the push changes no `*.pin.json`, `package-lock.json`, `.nvmrc`, `scripts/ci-plan.mjs` or file under `.github/` |
| release tag, or anything else | nothing | |

- A document is a `.md`, `.png` or `.svg` that is not under `packages/` or `.github/`, is not `THIRD-PARTY-NOTICES.md` and is not `docs/walkthroughs/fwmd-writing-systems.md`: the others are packaged or are test data (the integration suite types in that walkthrough's note).
- Every job a documents-only change skips first deletes the documents from its checkout (`node scripts/ci-plan.mjs --remove-documents`), so the definition proves itself: a job that comes to read one fails in the full run, before any skip relies on it. Then take that file out of `isDocument`. The step deletes tracked files only and runs only on a GitHub runner.
- A run is proof only if it tested the commit's own files, so the branch held all of `main` at the time (the `plan` job's step "this run tests the head commit's own files"), and its head is in this repository. A skipped or cancelled job proves nothing, and after documents-only pushes the proof is still the last run where all six ran.
- Any doubt runs everything: a rebase or force push that drops the proven commit, a branch behind `main`, a fork, an API error.

**Reading a run.** `gh pr checks <n>` lists a skipped job as `skipping`. All six `pass`: this run is the proof. Only `check` passes and the rest are `skipping`: open the `plan` job's summary (`gh run view <run> --web`) and follow its link to the run where all six passed. READY then names that run for each job it did not run. Anything else skipped, or a skip with no linked proof, is not READY.

## A worktree's node_modules

`.stile/on-worktree-new` gives a new worktree a reflink copy of one installed `node_modules` (`.stile/link-modules.mjs`, #619), so it writes a few tens of MB and not 400. The data is shared until written; the files are the worktree's own.

- A copy is made from the first `npm ci` for its key: the lock file, `package.json` and each linked workspace's, Node's full version, platform and arch. It is in the main clone's `.git/vern-modules/`. The two copies used last are kept. Deleting `<main clone>/.git/vern-modules` is always safe, and is the way to start afresh.
- With no copy, a file system without reflinks (CI, ext4), or any other doubt, the hook runs `npm ci` and its line says why.

## Running

- Installing vern installs FieldWorks Markdown too (O71). Only the release's `windows-install` job fetches it from the Marketplace; `startup-activation.mjs` installs with `--do-not-include-pack-dependencies`, and the VS Code test hosts load from folders, so they reach no Marketplace.
- `npm run test:vscode` builds, then runs @vscode/test-cli. Locally only under `xvfb-run -a`. Never set `DISPLAY=:0` (on WSL it opens VS Code on the owner's desktop). With no xvfb, let CI run it. `takeScreenshot` also refuses `:0`/`:1` and `WAYLAND_DISPLAY`.
- `packages/vscode/test/suite/workspace-guard.test.ts` fails a `test:vscode` run that leaves `packages/vscode/test/workspace` different from the checkout (#269).

## Integration suite

- Window tests (`test:vscode`, `test:integration`, `scripts/startup-activation.mjs`) share one VS Code per version on a machine (#657, `scripts/vscode-cache.mjs`): `$VERN_VSCODE_CACHE`, else `~/.cache/vern-vscode` (`$XDG_CACHE_HOME` on Linux; `~/Library/Caches` on macOS, `%LOCALAPPDATA%` on Windows). Every run removes all but the two newest and the one it uses. User data and extensions stay in each worktree's `.vscode-test`. An old `packages/vscode/.vscode-test/vscode-*` folder is no longer used and can be deleted. CI does not cache VS Code.
- `npm run test:integration` real-sized integration suite (#218): the pinned PanGloss and the public tam sample (`vern-sample.pin.json`, sha256 checked, zip cached in `~/.cache/vern-sample`, helper `packages/vscode/test/fixtures/tam-sample.ts`) on a generated workspace (3,000 files, about 47,000 words, a 56,000-line word list; `scripts/integration-fixture.mjs`, seeded, with planted forms whose places are in the manifest). `scripts/integration.mjs` makes the workspace and runs `packages/vscode/test/integration/*.test.ts` in a VS Code host (`packages/vscode/.vscode-test.integration.mjs`). The `fwmd-*.test.ts` files run in a second VS Code window with FieldWorks Markdown loaded beside vern (the commit pinned in `fwmd.pin.json`, built by `scripts/fetch-fwmd.mjs`); `scripts/integration.mjs` fails if that suite did not run, and `screenshots.mjs` runs without the window. Only the root search reads the two long lists (they are in `search.exclude` otherwise), and their spell check tests run last (an open document is read by the Words view and the Root finder). The Words view and the Root finder read only when something makes them, and a change of `search.exclude` does not. It asserts outcomes (spell check of the whole list complete and the misspelling on the last line marked, morpheme Search for the root செல் and the suffix ான் with places, hover and panel on a real parse, Root finder says what it did) and a time budget per step (`BUDGET_S`, several times a CI runner's time); timings go to `test-results/integration-timings.txt` and the job summary. In CI the suite runs as two jobs side by side, `integration-part (main)` (the suite on the generated workspace) and `integration-part (windows)` (the upgrade and FieldWorks Markdown windows), by the file lists in `scripts/integration-parts.mjs` (`VERN_INTEGRATION_PART`; unset runs both). On a GitHub runner `(main)` takes about 6 to 7 minutes and `(windows)` about 3 and a half (run 51237780868), each with a 20 minute limit. The `integration` job passes only if both did, puts their pictures together in the `screens` artifact (a rerun replaces it; the job summary says when it could not), and must be green before a merge (a reviewer rule: the repository has no required status checks). A window of its own cannot count on settings an earlier one made: it calls `quietWindow()`. `fwmd.pin.json` names a full commit of FieldWorks Markdown (now that of its v0.6.0 tag, the release the Marketplace installs): bump it in the PR that needs the newer commit (no PR of its own is needed). `fetch-fwmd.mjs` fetches exactly that commit, runs `npm ci --ignore-scripts` and `npm run build:extension`, and keeps the result under `~/.cache/vern-fwmd` (`VERN_FWMD_CACHE`), which CI caches by commit, OS and Node version. None of that build ships in vern's VSIX. What ships is FieldWorks Markdown's parser, `markdown-it-fwmd/runs`, which vern reads Markdown with: `node scripts/vendor-fwmd-runs.mjs` builds it at the pinned commit into `packages/extract/vendor/markdown-it-fwmd/`, with its types, licences, FieldWorks Markdown's expected-runs and cut-point fixtures, the types of the extension's API (`@vern/extract/fwmd-api`), and `PROVENANCE.json` (commit and file hashes). The result is committed, so `npm ci` and the `check` job need no network for it. Bumping the pin means running that script too; `packages/extract/test/fwmd-vendor.test.ts` fails when the vendored commit or a file differs from what the pin and provenance say. Locally only under xvfb (never `DISPLAY=:0`): `node scripts/fetch-pangloss.mjs linux-x64`, then `d=$(mktemp -d -p /dev/shm); VERN_XVFB_FBDIR=$d xvfb-run -a -s "-screen 0 1440x900x24 -nocursor -fbdir $d" npm run test:integration; rm -r $d` (without the two `-fbdir` settings there are no pictures).

## Live tests

- Live swh test (`packages/vscode/src/analysis-live.test.ts`): also `VERN_TEST_SWH` = a COPY of swh.fwdata.
- VS Code host search test (`packages/vscode/test/suite/search.test.ts`): skipped unless `PANGLOSS_BIN` and `VERN_TEST_FWDATA` (a `scripts/witness-copy.mjs` copy of the MIT witness) are set; the `live` CI job runs it under `xvfb-run`. No node proxy fakes `screen` any more.
- Live test: set `PANGLOSS_BIN` to a real pangloss binary; otherwise `engine/test/live` is skipped. CI job `live` runs them on every PR: it fetches the pinned binary with `scripts/fetch-pangloss.mjs` (sha256 and size checked) and the MIT witness at a pinned fieldworks-parser-conformance commit. The copy rule (project file alone, named `w.fwdata`, no WritingSystemStore) is code in `scripts/witness-copy.mjs`, used by the job and by `record-transcript.mjs`. The pin `WITNESS_SHA` (ci.yml) moves with the transcripts, and a PanGloss pin bump changes the `engineBuild` part of `grammarId`, so every transcript is re-recorded with the new pin.

## Real Tamil prose

- Real Tamil prose for timing and quality (#338): `packages/vscode/test/fixtures/tam-prose/` holds about 4,900 words (two Bible narrative books, three Tamil Wikipedia articles; plain text, CC BY-SA 4.0, with `ATTRIBUTION.md`; test data, never shipped in the `.vsix`). `node scripts/fetch-tam-prose.mjs` rebuilds it (`--check` compares). `node scripts/time-prose.mjs <pangloss binary>` prints, against the public tam sample, the types the grammar leaves unknown and the `check`, `stems` and `suggest` times on it. This is where real-text timing and whole-word shares come from; the generated integration fixture (`scripts/integration-fixture.mjs`) is a size stress test only and its numbers are never reported as what users see. Private text goes in `time-prose.mjs --words-file`, and only counts are reported.

## Pictures and README screenshots

- Pictures: `takeScreenshot(name, { theme: "light" | "dark" | "both" })` in `packages/vscode/test/suite/screenshot.ts` reads the screen from Xvfb's framebuffer file (`Xvfb -fbdir`, named by `VERN_XVFB_FBDIR`; no ImageMagick) into `test-results/screens/` (CI artifact `screens` of every run; it refuses `DISPLAY=:0`, and `VERN_REQUIRE_SCREENSHOTS=1`, set in CI, makes a missing `VERN_XVFB_FBDIR` an error). `settleMs` is the longest wait for the view to draw, before the first theme only: the shot is taken as soon as two frames 250 ms apart are alike; no `sleep` is needed before the call. Tamil pictures need the pinned Tamil fonts: run `scripts/install-picture-fonts.sh` (CI and locally; it installs into `$VERN_PICTURE_FONTS`, default `~/.cache/vern-picture-fonts`, and the picture runs point `FONTCONFIG_FILE` at it; it never touches `~/.config` or `~/.fonts`); `scripts/check-picture-fonts.mjs` fails a picture job when picture text has no glyph.
- README screenshots: `npm run screenshots` (`scripts/screenshots.mjs`, list in `scripts/readme-shots.json`) runs `packages/vscode/test/integration/readme-screenshots.test.ts` on the integration fixture (public tam sample, pinned PanGloss) under xvfb with `takeScreenshot`, crops each PNG (geometry in `readme-shots.json`) and writes it as lossless truecolor and overwrites `docs/images/` (a picture within 0.05% of its pixels (log lines `AE name: n/limit`; noisy zones are masked per picture in `readme-shots.json`) at 2% colour fuzz of the committed one is left alone, so render noise is no change). Cropping and comparing need ImageMagick (that workflow alone installs it, with apt), and the pictures the pinned Tamil fonts (`scripts/install-picture-fonts.sh`: sha256-checked Noto Sans Tamil into `$VERN_PICTURE_FONTS`, default `~/.cache/vern-picture-fonts`, with a fontconfig file there that includes the system config and rejects the distro Tamil fonts, which draw some clusters as boxes; `integration.mjs` and `screenshots.mjs` point `FONTCONFIG_FILE` at it for the VS Code they launch and for the font check, so nothing under `~/.config` or `~/.fonts` is touched; run it once locally too; `scripts/check-picture-fonts.mjs` fails the picture jobs when picture text has no glyph); the workflow is the canonical renderer and a local run is a preview. The `readme-screenshots` workflow (manual run and `v*` tags) renders them and pushes a `readme-screenshots/<ref>-<run>` branch with a compare link in the job summary when they differ (the repo does not let Actions open PRs); `scripts/readme-images.test.ts` checks both READMEs, the list and the files agree. One pipeline: do not add another picture script.
