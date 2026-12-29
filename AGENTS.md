# vern agent rules

vern is a VS Code extension (TypeScript, React webviews) that shows the PanGloss parser on people's local FieldWorks projects. The engine is `pangloss serve`. There is one PanGloss contract and no sprawl. `.fwdata` never goes into WASM. The shared worker rules (worktrees, waiting, reports) apply too.

## Owner decisions
- **vern is UI and plumbing. Anything beyond that is a PanGloss issue, not vern code** ([ADR 0002](docs/adr/0002-vern-is-ui-and-plumbing.md)). Not plumbing: caches of verdicts, suggestions or analyses; what a word is (tokenising, joining, normalising); word-list and dictionary formats; matching, ranking, filtering or generating candidates; costs and priors; feature sets; language guessing; timeouts, retries, staging or warm-up of engine work; any copy of a PanGloss rule. To build one of these, stop: open an issue in sillsdev/PanGloss naming the op or field vern needs, label the vern issue `waiting:pangloss`, and ship without it. No "for now" copy, no workaround for a PanGloss bug. When unsure, it is a PanGloss issue. vern#448 lists what was built on the wrong side; it is being deleted.
- A feature belongs in vern only if it shows a PanGloss op that another app could use ([ADR 0003](docs/adr/0003-vern-is-a-pangloss-showcase.md)). Name the op in the issue. Small self-contained conveniences for people using PanGloss day to day are the exception (the ADR lists them).
- One VS Code extension (`vern`) wraps PanGloss and `fw.md` npm packages, with no Motif dependencies ([ADR 0007](docs/adr/0007-one-extension-no-motif.md)). Add no Grammar Guide or Issues view code until PanGloss's `.fwdata -> .fw.md` converter ([sillsdev/PanGloss#1877](https://github.com/sillsdev/PanGloss/issues/1877)) lands. Vern does nothing until a project is chosen.
- No migrations, no legacy shims, no compat aliases. Delete the old thing.
- PanGloss is pinned in `pangloss.pin.json` (tag, per-platform sha256, and the sha256 of its `LICENSE` and `THIRD_PARTY_NOTICES.md`). Change the pin only in its own commit, re-record the transcripts in that commit, and say why. Never download an unpinned binary.
- FieldWorks Markdown is pinned in `fwmd.pin.json` to a full commit. vern ships that commit's Markdown parser, vendored in `packages/extract/vendor/markdown-it-fwmd/`, and the integration suite builds its extension. A pin change also runs `node scripts/vendor-fwmd-runs.mjs` and commits the result; a test fails until it does. See [docs/testing.md](docs/testing.md).
- The sample grammar is pinned in `vern-sample.pin.json`. Vern ships and keeps no grammar material.

## Data and privacy
- Never write to a FieldWorks project (`*.fwdata`, or anything under `C:\ProgramData\SIL\FieldWorks\Projects` or `/mnt/c/ProgramData/SIL/FieldWorks/Projects`). Read only. Tests and recordings use a COPY under a tmp dir. Downloads never go into a FieldWorks projects folder.
- Never commit a `.fwdata` or a pangloss binary.
- Private text (a real corpus, its words, a private grammar) never goes into the repo, an issue, a PR, a log or a picture. Timing runs on private text report counts only (`scripts/time-prose.mjs --words-file`). Pictures of private data stay in `vern-notes/`, the local notes folder, which is not a repo.

## Safety and workflow
- NEVER set `DISPLAY=:0`: on WSL it opens VS Code windows on the owner's desktop. Run window tests under `xvfb-run -a`, or let CI run them.
- Workers never push to main on their own. The vern lead, or an agent on the lead's word, lands reviewed work with green CI as a fast-forward. Never force-push main. No long-lived branches.
- Work in a worktree (`stile worktree new vern <name>`), open a PR, rebase onto main before push, `--force-with-lease`.
- Install from WSL only (Node 24, npm workspaces).
- Run heavy commands (install, build, tests) as `stile run --class normal -- <cmd>`.

## Code rules
- Only `packages/engine` (`PanGlossEngine`) starts `pangloss serve`.
- `packages/ui` stays host-agnostic: no `vscode`, no `node:*`, no `acquireVsCodeApi`, no direct engine calls. Biome enforces the imports. The host reaches it through the typed RPC in `ui/src/protocol.ts`.
- Engine errors are values (`Result`), shown in the UI, never swallowed.
- No `any` without a comment saying why. Comments say why, not what. Colours come from `var(--vscode-*)` through `ui/src/primitives/theme.css`.
- Biome only (`npx biome check --write .`), no Prettier or ESLint.
- A new per-project memo goes in `registry.onInvalidate` (`extension.ts` / `project-registry.ts`) and gets a test. A new per-document store, debounce or `isClosed` check in a feature means `open-documents.ts` should hide it.

## Commands
- `npm run build`: tsc -b, esbuild extension, Vite webview.
- `npm run check`: generated-file checks, biome ci, tsc -b, unit tests. CI runs it on every PR.
- The gate before a push (#580): `stile run --class normal --name vern-quick -- npm run check:quick` ([docs/testing.md](docs/testing.md) says what it leaves out). The full check, the build, and the vscode, live and integration suites are CI's; run locally only the one file of those you are working on. READY means CI is 6/6 green on that head, or, after documents only, `check` green with the run that proves the other five ([docs/testing.md](docs/testing.md), "What a CI run runs"). After a failure rerun only the failed files. One stile call per chain of commands, and never the background class for tests.
- `npm run test:unit`: vitest. `npm run test:vscode`: extension host tests (xvfb only). `npm run test:integration`: real-sized suite, needs `node scripts/fetch-pangloss.mjs linux-x64` first.
- A new worktree gets its `node_modules` from `.stile/on-worktree-new`: a reflink copy of a saved one, or `npm ci` where there is none (`VERN_WORKTREE_INSTALL=0` skips both; [docs/testing.md](docs/testing.md), "A worktree's node_modules").

## Definition of done (owner 2026-12-12)
A PR that changes what a user sees or does ships all four; a reviewer HOLDs one that lacks one. `.github/pull_request_template.md` has the boxes.
1. An integration test on real-sized data that asserts outcomes, in `packages/vscode/test/integration/`. Use the generated workspace (`scripts/integration-fixture.mjs`); make no second fixture.
2. Pictures in a real VS Code window, light and dark where colour matters, from `takeScreenshot`. Public data only, in `docs/walkthroughs/img/`.
3. A walkthrough `docs/walkthroughs/<feature>.md` from the template in `docs/walkthroughs/README.md`.
4. A persona review (`docs/personas.md`) in the PR body and the walkthrough, with an issue for every gap.

Before saying done, pass the gate under Commands and have CI green. Report what you ran and what you saw.

## Read before you change
- Engine, search, spell, language, keyboard, Words, start-up, reload, ServeEngine or transcripts: [docs/design/code-map.md](docs/design/code-map.md).
- A test, a live run, a transcript, a pin, a CI job or a picture: [docs/testing.md](docs/testing.md).
- Spell check design: [docs/design/spellcheck.md](docs/design/spellcheck.md). Search: [docs/design/search.md](docs/design/search.md). Sidebar and Root finder: [docs/design/sidebar.md](docs/design/sidebar.md). Open documents: [docs/design/open-documents.md](docs/design/open-documents.md).
- Anything that touches PanGloss: [docs/design/pangloss-service-architecture.md](docs/design/pangloss-service-architecture.md) and [docs/design/decisions.md](docs/design/decisions.md) (owner decisions O1-O70).
- Walkthroughs and pictures: [docs/walkthroughs/README.md](docs/walkthroughs/README.md).
