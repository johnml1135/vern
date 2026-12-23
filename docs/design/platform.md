# vern research: platform, stack, test framework (2026-12-07)

Versions are from `npm view <pkg> version` run 2026-12-07 on this box (Node v24.21.0, npm 11.19.0; pnpm is NOT installed).
Items marked UNVERIFIED were not confirmed by a run or a primary doc.

## Findings (with evidence)

Versions (npm view, today): typescript 7.0.2, vitest 5.1.2, vite 8.4.1, esbuild 0.28.2, react 19.3.1,
@types/vscode 1.146.0, @vscode/vsce 4.1.1, @vscode/test-cli 0.0.15, @vscode/test-electron 3.1.0,
@playwright/test 1.65.2, @testing-library/react 16.3.3, happy-dom 21.0.4, @biomejs/biome 2.6.10,
eslint 10.16.0, prettier 3.10.2, @vscode-elements/elements 2.5.1, @vscode-elements/react-elements 2.4.0, @vscode/codicons 0.0.46-24.

- PanGloss v0.39.17 assets (`gh release view v0.39.17 -R sillsdev/PanGloss --json assets`): only
  `pangloss-linux-x64` (18,081,104 B, sha256 faae2974f741a5d4e246e1cb39dc1601fb2e006aa644dd943f9fa48395e7b742) and
  `pangloss-win-x64.exe` (17,455,616 B, sha256 47eaebec5e6c7c2edc40db627605b84a85ba59050a1ace5cbcbf8ee3db85d3b2),
  plus `.sha256` sidecars and THIRD_PARTY_NOTICES.md. No macOS, no arm64. (`pangloss.exe` duplicates the win asset.) Superseded: since v0.39.31 PanGloss ships nine native assets, and vern pins six of them (decisions.md O68).
- `gh` could download it for the owner. UNVERIFIED: whether sillsdev/PanGloss is public. If private, anonymous download
  on a tester's machine fails and bundling is the only option (see Q1 below).
- VS Code docs: Linux CI needs Xvfb; official GitHub Actions recipe is `xvfb-run -a npm test` guarded by
  `runner.os == 'Linux'` (https://code.visualstudio.com/api/working-with-extensions/continuous-integration).
  test-cli config is `.vscode-test.mjs` with `defineConfig({files, version, workspaceFolder, launchArgs, mocha})`;
  arrays of configs run sequentially, `--label` selects one
  (https://code.visualstudio.com/api/working-with-extensions/testing-extension). The same page says CLI runs need no other Code instance running.
  test-electron 3.0.0 had an ENOENT spawn failure on macOS arm64 runners (https://github.com/microsoft/vscode-test/issues/348); irrelevant on Linux/Windows.
- `@vscode/webview-ui-toolkit` is deprecated (Microsoft, 2025-01-01, repo archived)
  (https://github.com/microsoft/vscode-webview-ui-toolkit). Community successor: Vscode Elements, npm `@vscode-elements/elements`
  (web components) and `@vscode-elements/react-elements` (React wrappers); docs https://vscode-elements.github.io/.
  Older docs list the pre-rename package `@bendera/vscode-webview-elements` (https://vscode-elements.github.io/legacy-docs/pages/getting-started); use the new scope.
- Paratext 10 = Platform.Bible, repo https://github.com/paranext/paranext-core (Electron client, an "extension host" process, PAPI, C# library;
  README says "not yet ready for users"). Extensions: `manifest.json`, `src/main.ts` entry, `*.web-view.tsx` files become React WebViews
  loaded in iframes; webview code and CSS are bundled and handed to PAPI as strings (`?inline`); webviews may import only packages Platform.Bible provides;
  assets via `papi-extension:` protocol; component lib `platform-bible-react`
  (https://github.com/paranext/paranext-extension-template README; https://github.com/paranext/paranext-multi-extension-template;
  https://paranext.github.io/paranext-core/platform-bible-react). UNVERIFIED: whether extension main code may import `child_process` or spawn
  binaries (it runs in a Node extension host, so likely yes, but I did not find a doc). UNVERIFIED: the exact PAPI message API
  (commands / network objects), which I did not read.
- Fetching the paranext wiki failed (page error), so Paratext facts above come from the template README and search results only.

## Proposed design

### 1. Repo layout and tooling (decisions)

- **npm workspaces**, not pnpm. Reason: npm 11 is already on the box and in WSL and on the Windows side; zero extra install for the owner or CI;
  the demo has 4 packages and esbuild bundles everything into the vsix, so pnpm's strictness buys nothing. Revisit only if install time hurts.
- **Node 24 LTS** (`.nvmrc` = 24; `engines.node >=24`). The extension host runs on VS Code's own Electron Node, so the extension must not
  use APIs newer than that Node: set esbuild `target: node22` and test on the stable VS Code. (UNVERIFIED which Node current stable VS Code bundles; check with `process.versions.node` in the first integration test and the esbuild target `node22` in `packages/vscode/build.mjs` is where that choice now lives.)
- **TypeScript**: `typescript@^7` (native compiler, npm latest 7.0.2). Use `tsc -b` with project references; every package is `composite`.
  Risk: ecosystem tools (typescript-eslint, vitest type-checking) lagging TS 7 (UNVERIFIED). That is one more reason to pick Biome (below); fallback is pinning `typescript@~6`.
- **Lint/format: Biome 2** (one tool, one config, no TS-version coupling, fast). Skip ESLint+Prettier. Add `eslint-plugin-react-hooks` only if Biome's hook rules prove too weak.
- **Bundlers**: esbuild (extension host, CJS, `external: ['vscode']`, platform node) and Vite 8 (webview bundles + the browser harness). Webviews are built as
  IIFE/ES single-file bundles with stable names (no hashes) into `packages/vscode/dist/webview/`, so `asWebviewUri` and the CSP nonce stay simple.
- Layout:
```
vern/
  package.json            (private, workspaces: ["packages/*"])  tsconfig.json (solution: references only)
  biome.json  .nvmrc  AGENTS.md  pangloss.pin.json
  packages/
    engine/    TS engine interface + PanGloss CLI client (Node only: child_process, JSONL). No vscode, no react.
               src/engine.ts (interface Engine), src/pangloss-cli.ts, src/transcript/ (record + replay), test/fixtures/*.jsonl
    ui/        host-agnostic React components + `Host` interface (the only seam). No vscode, no node, no engine import
               except TYPES from engine (type-only). Vitest + Testing Library.
    vscode/    extension: activate(), engine lifecycle, binary download, diagnostics/hover providers, webview panels, esbuild + vsce.
    web/       Vite harness: renders `ui` in a browser against a dev-server Host (fixtures or the real engine). Playwright e2e lives here.
  tools/       record-transcript.mjs, fetch-pangloss.mjs (reads pin file), check-pin.mjs
```
  Dependency direction: `vscode -> {engine, ui}`; `web -> {engine (dev server only), ui}`; `ui -> engine/types` only. `engine` depends on nothing in the repo.
- Root scripts: `build` (tsc -b), `test` (vitest run in all packages), `test:ext` (test-cli), `test:e2e` (playwright), `check` (biome ci + tsc -b + vitest), `package` (vsce).

### 2. React in VS Code webviews

- **Messaging**: one typed RPC layer in `ui` (about 100 lines, hand-written, no library): `Host` interface =
  `{ call<K extends keyof Api>(m: K, args): Promise<Result<K>>; on<K extends keyof Events>(e: K, cb): Unsub }`.
  Wire format `{id, method, params}` / `{id, result|error}` / `{event, payload}` over `postMessage`. `Api` and `Events` types live in `ui/src/protocol.ts`
  (types only; Paratext and web hosts reuse it). Implementations: `vscode` (acquireVsCodeApi), `web` (WebSocket to the Vite dev server), later `paratext`.
  Never import `vscode` or call `acquireVsCodeApi` outside `ui/src/hosts/vscode.ts`... put even that file in `packages/vscode/webview/` so `ui` stays clean.
- **State**: webview state is disposable; the extension owns truth. Use `retainContextWhenHidden: false` and `getState/setState` for scroll and selection only.
  Large payloads: send ids, fetch details on demand (an analysis of a 5,000-word text is a lot to push as JSON).
- **Theming**: plain CSS using `var(--vscode-*)` (editor-background, foreground, focusBorder, button-*, list-*, font-family, editor-font-family). In the web harness define the same variables in a `harness-theme.css`
  (dark and light sets) so `ui` renders there and the CSS is the contract. Respect `body.vscode-light/dark/high-contrast` classes.
- **Components**: `@vscode-elements/react-elements` for buttons, text fields, tabs, trees, tables, plus `@vscode/codicons`; everything else plain CSS modules.
  Wrap them in `ui/src/primitives/` (`Button`, `TextField`, `Tree`...) so swapping to Paratext's `platform-bible-react` later is a one-folder change. Web components inside React 19 work; test in happy-dom (custom-element support there is UNVERIFIED, mock primitives in unit tests if it bites).
  Reject: FAST/Fluent toolkit (deprecated), Tailwind/shadcn (pulls its own theme, fights VS Code variables).
- **CSP**: `default-src 'none'; script-src 'nonce-<n>'; style-src ${webview.cspSource}; font-src ${webview.cspSource}; img-src ${webview.cspSource} data:`. React `style={}` props may be blocked by a strict `style-src` (UNVERIFIED); prefer CSS classes, and add `'unsafe-inline'` to style-src only if needed (common practice).

Surface choice per feature:

| Feature | Surface | Why |
|---|---|---|
| Analysis panel (words, morphemes, glosses) | Webview panel (editor area), React | rich layout, selection, interactive; one panel per document |
| Morpheme/entry hover inside the panel | React popover in the webview | native hover is not available inside webviews; same card component reused by native hover |
| Entry hover in text editor (plain text / Guide files) | Native `HoverProvider` with `MarkdownString` | free, fast, keyboard accessible; keep a short card (form, gloss, POS); "open entry" link runs a command |
| Morpheme search | Sidebar `WebviewViewProvider` (input + results), result click opens the analysis panel or reveals the word | needs forms, filters, result tables; a TreeView alone cannot hold a query form. Start as webview view; a TreeView only for saved searches later |
| Guide viewer | Webview panel preview (side-by-side with the source), fed by fwmd text | multi-writing-system rendering needs HTML |
| Guide editor | Start as the normal text editor on `.fwmd`/`.md` with diagnostics, completions, and the preview panel; do NOT build a CustomTextEditor in v0 | text editor gives undo, find, git, multi-cursor for free; custom editor only if the owner wants WYSIWYG (grill item) |
| Spell diagnostics | `DiagnosticCollection` + `CodeActionProvider` (quick fix: accept suggestion / "ignore") | exactly what native diagnostics are for; underlines, Problems panel, F8 |
| Engine status (loading 7-9 s, errors) | Status bar item + OutputChannel "Vern" | engine startup is slow per serve doc; show progress via `withProgress` |

### 3. Test framework and CI

**Decisions**: Vitest 5 for all unit tests (engine, ui logic, vscode pure logic); not node:test (no jsdom environment, watch mode, snapshot ergonomics, one runner across packages).
Component tests: Vitest + `@testing-library/react` + `happy-dom` (faster than jsdom; fall back to jsdom per-file if a web component misbehaves). Extension integration: `@vscode/test-cli` + `@vscode/test-electron`
(Mocha inside the extension host; that is what the CLI runs; keep these tests few). Browser e2e: Playwright against `packages/web`. Skip `vscode-extension-tester` (Selenium driving Code's DOM, slow, brittle, and it cannot reach webview content reliably; UNVERIFIED but widely reported).

Pyramid (bottom to top, counts are a target):
1. **Engine unit + transcript replay (~60% of tests)**. `engine` ships a `FakePangloss`: a tiny Node script that speaks serve JSONL on stdio and answers from a recorded transcript (match on request `op` + canonical params, ordered fallback). The real client code path (spawn, framing, timeouts, crash and restart) runs against it, so no binary is needed. Transcripts are recorded by `tools/record-transcript.mjs` against the real binary on a COPY of a .fwdata (per CONTEXT.md rules), committed under `packages/engine/test/fixtures/` with the pin version in the header line; CI fails if a transcript's pin differs from `pangloss.pin.json` (forces a re-record on a pin bump, which is the golden regeneration). Golden file = transcript + the TS-level parsed result snapshot.
2. **UI component tests (~25%)**: components rendered with a `MemoryHost` (in `ui/src/testing/`) that returns fixture data typed by `protocol.ts`. Assertions via Testing Library roles; a few snapshot tests of the analysis tree.
3. **Live test (3-6 tests)**: `engine/test/live/*.test.ts`, skipped unless `PANGLOSS_BIN` is set; runs `serve` against a tiny committed .fwdata fixture (copied to tmp), one parse, one screen, one malformed-request case. CI downloads the pinned binary (`tools/fetch-pangloss.mjs`, sha-checked) and runs it on Linux; optional nightly on Windows. Memory-cap it as the other repos do (`systemd-run --user --scope -p MemoryMax=4G nice -n 10` locally).
4. **Extension integration (5-10 tests)** via `.vscode-test.mjs`: activates the extension with a fake engine path (`vern.pangloss.path` pointing at the FakePangloss launcher), opens a sample file, asserts diagnostics appear, the hover returns the card, and commands open the panel (assert panel exists and received `ready`; do not inspect webview DOM).
5. **Browser e2e (3-5 tests)**: Playwright (chromium) against `packages/web` with fixtures: open analysis, click a morpheme, see the popover, search and click a result, screenshot per theme (light/dark) for visual review. This is the only place the real built webview bundle is exercised in a browser.

What CI runs (GitHub Actions, ubuntu-latest): `npm ci`, `biome ci`, `tsc -b`, `vitest run` (levels 1-2), build, `xvfb-run -a npm run test:ext` (level 4), `playwright test` (level 5, chromium only), then if the fetch step works run level 3. A second job on windows-latest runs levels 1, 2 and 4 (no xvfb needed) because the owner's real target is Windows paths and `.exe`. Package job: `vsce package` and upload the vsix artifact.
Headless local: on WSL2 with WSLg, VS Code test runs usually open a window; use `xvfb-run -a` anyway (apt `xvfb libgbm1 libasound2 libnss3`; UNVERIFIED which libs this distro already has). Remote-WSL itself needs no test change.

### 4. Shipping the PanGloss CLI

**Recommendation: download on first activation, one universal vsix**, with a developer override. Reasons: (a) one small vsix to hand to testers on any OS and one build, versus a separate per-target vsix per platform; (b) the binary changes with every PanGloss release while vern changes more often, and the pin file decouples them; (c) the WSL dev loop needs the linux binary and the Windows install needs the win one, which the download picks automatically; (d) 18 MB in git or vsix per bump bloats the repo.
Cost: first run needs network and the release must be anonymously downloadable (UNVERIFIED, see above). If the repo is private or the demo must work offline, switch to `vsce package --target win32-x64` and `--target linux-x64` with the binary copied into `bin/` at package time by `tools/fetch-pangloss.mjs` (same pin file, so the switch is cheap). Mac/arm64: show "unsupported platform" with the setting to point at a self-built binary.

Pin file `pangloss.pin.json` (repo root, read by the extension at build time and copied into the vsix, and by CI):
```json
{
  "schema": 1,
  "repo": "sillsdev/PanGloss",
  "tag": "v0.39.17",
  "assets": {
    "linux-x64": { "name": "pangloss-linux-x64",   "sha256": "faae2974f741a5d4e246e1cb39dc1601fb2e006aa644dd943f9fa48395e7b742", "size": 18081104 },
    "win32-x64": { "name": "pangloss-win-x64.exe", "sha256": "47eaebec5e6c7c2edc40db627605b84a85ba59050a1ace5cbcbf8ee3db85d3b2", "size": 17455616 }
  },
  "serveSchema": "pangloss.serve/4"
}
```
Download: `https://github.com/<repo>/releases/download/<tag>/<name>`, stream to `<globalStorageUri>/pangloss/<tag>/<name>.partial`, verify sha256 and size, `chmod 755` on linux, atomic rename; skip when the file exists and the hash matches (hash checked once per activation, cheap at 18 MB). Old tag folders are deleted after success. Cache: `context.globalStorageUri` (under Remote-WSL this is the WSL-side storage, so the linux binary lands in WSL; the Windows install gets its own). Settings: `vern.pangloss.path` (dev override, skips download and pin check; its `--version` is read and returned by the extension API's `getPanGloss()` so the caller (Motif) compares it with its own pin, and vern itself does not warn), `vern.pangloss.autoDownload` (default true). Progress via `window.withProgress`; failure message names the URL and how to set the path. The `engine` package only receives a resolved binary path; downloading lives in `packages/vscode` (keeps `engine` pure).

### 5. WSL vs Windows dev loop

- Open `/home/johnm/work/vern` with Remote-WSL (`code .` from WSL or "WSL: Open Folder"). The VS Code UI is on Windows; the extension host and all workspace extensions run in WSL (Linux Node, Linux paths).
  F5 ("Run Extension") starts the Extension Development Host also in the WSL remote, so it spawns the **linux** PanGloss binary from WSL storage.
  The target project is opened or configured via `vern.project` = `/mnt/c/ProgramData/SIL/FieldWorks/Projects/<name>/<name>.fwdata` (the engine only reads it; vern never writes). Cost: /mnt/c is the 9P/drvfs mount, so loading a large .fwdata is slower than native; UNVERIFIED how much, measure with the 7-9 s baseline from the serve doc. Mitigation: setting to copy the .fwdata into the cache dir first (also gives the "never write the FieldWorks project" guarantee by construction; the engine must still be pointed at the copy, never the original, when copying is on).
  Do not use `C:\...` paths inside the WSL host; normalize in one function (`toHostPath`) in `vscode` and unit-test it.
- Windows-side check (the real target): in WSL `npm run package` makes `vern-<ver>.vsix` (universal). From a Windows terminal, `code --install-extension \\wsl$\<distro>\home\johnm\work\vern\vern-<ver>.vsix` (or copy to `C:\Users\<you>\`), reload; the Windows extension host runs the **win-x64.exe** from Windows globalStorage and reads `C:\ProgramData\SIL\FieldWorks\Projects\...` natively. Run `code --uninstall-extension johnml1135.vern` before each reinstall if versions are equal (or bump the patch version in the package script).
  A weaker alternative is "Install from VSIX" in the UI. CI's windows job covers the unit/integration layers so the manual Windows check is only a smoke test.
- Never run `npm install` for the same checkout from both OSes (native deps like esbuild differ); WSL is the only dev environment.

### 6. Paratext 10 reuse: what to keep out of `ui`

Platform.Bible runs webviews as React iframes bundled by webpack with a restricted set of importable packages, and exposes `platform-bible-react` components. So:
- `ui` must have no `vscode`, no `acquireVsCodeApi`, no `node:*`, no `fs`, no global CSS that assumes `--vscode-*` outside `primitives/theme.css` (map tokens in one file so Paratext's theme variables can be swapped).
- No `localStorage`/cookies assumptions (iframes, sandbox); persist through `Host.call('state.set')`.
- Data in via the `Host` interface only; no direct engine import (types only); no `import.meta.env`-specific behavior; no top-level `window.addEventListener` side effects outside host adapters.
- Component packaging: ESM, React as a peer dependency (Paratext provides its own React). Avoid web-component libraries inside `ui` proper, only inside `primitives/`, because Paratext may not allow that dependency.
- Do NOT promise more. Extension-host side in Paratext (spawning the PanGloss CLI from a PAPI extension, per-OS binary shipping) is UNVERIFIED and likely the harder half; WASM engine is the cleaner path there (CONTEXT.md).

## Open questions for the owner (ranked)

1. Is sillsdev/PanGloss releases anonymously downloadable for the people who will try the demo? Download-on-first-run or bundled per-platform vsix? I'd choose download, because one universal vsix and a small repo; bundled only if the repo is private or the demo must run offline.
2. Guide editing: normal text editor on `.fwmd` plus live preview panel, or a WYSIWYG custom editor? I'd choose text editor + preview for v0, because undo, find, git and diagnostics are free and a custom editor is weeks of work.
3. Target VS Code and supported OS for the demo: Windows x64 (+ WSL linux x64 for dev) only, or also macOS/arm64? I'd choose Windows + linux only, because releases ship nothing else; show a clear "unsupported" message elsewhere.
4. Copy the .fwdata to a cache before loading (safe, slower first load, stale if the user edits in FieldWorks), or read in place from /mnt/c or C:\ProgramData? I'd choose copy-on-open with a "refresh" command, because it guarantees we never touch the project and avoids file-lock surprises while FieldWorks is open; read-in-place as an advanced setting.
5. Lint/format: Biome (my pick) or ESLint+Prettier? I'd choose Biome, because one tool and no coupling to the TS 7 upgrade; pick ESLint only if the owner wants typescript-eslint type-aware rules.
6. TypeScript 7 now, or 6 for safety? I'd choose 7 (latest, native compiler is fast), because the toolchain is small; pin 6 if any plugin breaks (first scaffold PR finds out).
7. Does Paratext reuse mean an extension in the Paratext host too, or only React components? I'd choose components only for now, because spawning a CLI from a PAPI extension is unverified.
8. Do we want a visual-regression gate (Playwright screenshots) or just screenshots as review artifacts? I'd choose artifacts only, because fonts differ between WSL, Windows and CI and baselines would flake.

## Proposed issues

1. Scaffold repo: npm workspaces, TS project references, Biome, Vitest, CI skeleton. Four packages (engine, ui, vscode, web) with empty builds, `npm run check` green on Linux and Windows jobs.
2. engine: Engine interface and PanGloss serve client. Spawn, JSONL framing, request ids, timeouts, restart on crash; types from the serve protocol schema `pangloss.serve` v4.
3. engine: transcript recorder and FakePangloss replay. `tools/record-transcript.mjs` plus replay server, fixture header carries the pin tag, CI check that fixtures match the pin.
4. pangloss.pin.json + `tools/fetch-pangloss.mjs`. Pin file as above, sha256 verified download used by CI live tests and by the extension build.
5. vscode: binary resolver and first-run download. globalStorageUri cache, hash verify, progress, `vern.pangloss.path` override, unsupported-platform message.
6. ui: Host interface, typed RPC protocol and MemoryHost. `protocol.ts`, vscode adapter in `packages/vscode/webview`, Testing Library harness.
7. web: Vite browser harness with fixture Host and Playwright smoke. Light and dark theme variable sets, one e2e that opens the analysis panel.
8. vscode: integration test setup. `.vscode-test.mjs`, xvfb CI step, activation + diagnostics test using FakePangloss.
9. vscode: Windows install smoke checklist and `npm run package`. Documented `code --install-extension \\wsl$\...` flow, version bump script.
10. Spike: confirm Paratext extension-host capabilities. Read paranext-core: can main extension code spawn a binary, what PAPI messaging looks like, record in an ADR before any Paratext work.

## Appendix: draft AGENTS.md for vern (<= 80 lines)

```markdown
# vern agent rules

vern is a tech demo: a VS Code extension (TypeScript, React webviews) that lets people try the PanGloss parser
on their local FieldWorks projects. v0 engine = the PanGloss CLI (`pangloss serve`, `screen`, `parse`). WASM is later.

## Hard rules
- Work directly on `main`. Small commits, rebase before push. No long-lived branches.
- NEVER write to a FieldWorks project (`*.fwdata`, anything under `C:\ProgramData\SIL\FieldWorks\Projects` or
  `/mnt/c/ProgramData/SIL/FieldWorks/Projects`). Read only; tests and recordings use a COPY under a tmp dir.
- PanGloss is pinned in `pangloss.pin.json` (tag, per-platform sha256). Change the pin only in its own commit,
  re-record transcripts in that commit, and say why. Never download an unpinned binary.
- All engine access goes through the `Engine` interface in `packages/engine`. No other package spawns PanGloss.
- `packages/ui` must stay host-agnostic: no `vscode`, no `node:*`, no `acquireVsCodeApi`, no direct engine calls.
  Everything reaches it through the `Host` interface and `protocol.ts`.
- No migrations, no legacy shims, no compat aliases. Delete the old thing.
- Do not run heavy commands (the real binary, full builds in loops) without a memory cap:
  `systemd-run --user --scope -p MemoryMax=4G nice -n 10 <cmd>`.

## Layout
- `packages/engine`  Engine interface, PanGloss CLI client, transcript record/replay (FakePangloss). Node only.
- `packages/ui`      React components, Host interface, typed RPC protocol, primitives wrapping vscode-elements.
- `packages/vscode`  extension host code, binary download, providers, webview entry points. esbuild bundle.
- `packages/web`     Vite browser harness for UI iteration and Playwright e2e.
- `tools/`           record-transcript, fetch-pangloss, check-pin.
- Notes and research live in the sibling repo `vern-notes`, not here.

## Commands (run from repo root; Node 24, npm workspaces)
- `npm ci`                    install (WSL only; never install this checkout from Windows)
- `npm run build`             `tsc -b` plus esbuild and Vite bundles
- `npm run check`             biome ci + tsc -b + unit tests (CI runs it)
- `npm run check:quick`       only what the changes reach (the gate before a push)
- `npm test`                  vitest run, all packages (engine transcript replay + ui component tests)
- `npm run test:live`         needs `PANGLOSS_BIN`; real-binary tests; run `node tools/fetch-pangloss.mjs` first
- `npm run test:ext`          VS Code integration tests; on Linux wrap in `xvfb-run -a`
- `npm run test:e2e`          Playwright against `packages/web`
- `npm run web`               start the browser harness (fixtures by default, `VERN_LIVE=1` uses the real engine)
- `npm run package`           build the .vsix
- F5 in VS Code (Remote-WSL) launches the Extension Development Host; set `vern.project` to a COPY or cache path.

## Test pyramid (write tests at the lowest level that can catch the bug)
1. engine: unit + recorded-transcript tests, no binary needed. Most tests live here.
2. ui: Vitest + Testing Library with MemoryHost fixtures.
3. live: few tests against the pinned binary on a tiny committed fixture.
4. extension: few `@vscode/test-cli` tests using FakePangloss; do not assert on webview DOM.
5. e2e: a handful of Playwright tests on the browser harness.
Fix = failing test first at the lowest level that reproduces it. Transcripts are golden files: regenerate with
`node tools/record-transcript.mjs`, review the diff, commit with the pin.
A pin bump also updates `notices` in `pangloss.pin.json` (sha256 of PanGloss's `LICENSE` and `THIRD_PARTY_NOTICES.md` at the new tag): `node scripts/fetch-pangloss.mjs linux-x64` prints the expected and actual hashes, and the CI `package` job fails on a stale one.

## Style
- TypeScript strict, ESM, no default exports in libraries, no `any` without a comment saying why.
- Format and lint with Biome only (`npx biome check --write`). No Prettier/ESLint configs.
- CSS uses `var(--vscode-*)` tokens through `ui/src/primitives/theme.css`; no hard-coded colours.
- Comments explain why, are short, and never restate the code.
- Errors from the engine are values (`Result`), shown in the Vern output channel and the UI; never swallowed.

## Before saying done
Run `npm run check:quick` and have CI green. Report what you ran and what you saw.
```
