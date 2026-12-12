<p align="center"><img src="docs/assets/vern-the-fern-256.png" alt="Vern the Fern, a green fern with glasses holding a magnifying glass over phonetic symbols" width="200"></p>

# vern

Meet Vern the Fern.

vern is a tech demo. It lets people try [PanGloss](https://github.com/sillsdev/PanGloss) on a local FieldWorks grammar, especially one they built with [Motif](https://github.com/sillsdev/motif). It is also the testbed for deploying PanGloss into editors and the web.

To try it, see [Getting started](docs/getting-started.md). Vern is a VS Code extension (Preview): install `johnml1135.vern` from the Visual Studio Marketplace, or download the `.vsix` for your platform from a [GitHub release](https://github.com/johnml1135/vern/releases) and install it with `Extensions: Install from VSIX...`. Other extensions can read the PanGloss path and version: see the [extension API](docs/extension-api.md). Work is tracked in [issues](https://github.com/johnml1135/vern/issues).

## What works now

All of it reads your FieldWorks project and never writes to it.

- **Analysis.** Hover a word to see its morphs, glosses and entries. `Vern: Show Analysis` opens a panel with every parse.
- **Vern sidebar.** An activity-bar container with Search, Words and the Grammar Guide. Words lists the wordforms of your workspace per language as Unknown, Accepted, Other language or Ignored, with a regular-expression filter; a click shows where the word occurs. **Word report** (`Vern: Word Report`) writes the same classification over a workspace, folder or file as Markdown, with its coverage and provenance first and every word's counts saved as TSV on request. See [docs/design/sidebar.md](docs/design/sidebar.md).
- **Morpheme search.** (In the sidebar.) Find every word in your workspace files that uses a root, a gloss, a category or an entry. PanGloss's `screen` rules words out and a parse confirms every word it could not rule out. The headline says how many words and files were searched of how many there were, and the hits copy or save as TSV or CSV.
- **Spell check.** Words the grammar does not accept get a squiggle, through PanGloss `check`. A word with a letter the language does not use (an English `x` in a Tamil word) gets its own squiggle, "has a letter Tamil does not use: x", at the same level as a misspelled word; set `vern.spell.severity.invalidShape` to change it. A word the grammar ran out of time or work on is `incomplete`, off by default (`vern.spell.severity.incomplete`). Every open document is checked in full, the lines you can see first and the rest in the background, and a status bar item says whether the document is checked and why not. Severity and the ignore list are settings. A span in a language with no grammar project is offered that language's Hunspell dictionary, once per language, with its licence shown first (or add dictionary files yourself). Dictionary checking needs a PanGloss that lists `serve --dictionary` (v0.39.25 and later). Suggestions weigh typing slips by a keyboard cost table (bundled CLDR layouts, or a Keyman keyboard you import).
- **Grammar Guide.** View a project's Guide, start a working copy as a `*.fw.md` file, and edit it with diagnostics, a formatter and a live preview. `motif-query` blocks run against your workspace in the preview. A whole-Guide export from Motif (`guide show --format fw-md`) saved as `*.fw.md` opens the same way: checks and Problems on its own lines, its `{.v}` text in the open project's vernacular, and a note above the preview if anything could not be read. [Walkthrough with pictures](docs/walkthroughs/open-a-guide.md). `[text]{.v}` spans in any `.fw.md` are spell checked and hovered as the project's vernacular when the file names none. An opt-in live Guide editor (Preview, `vern.fwmdLive`) draws the file as it reads with the markup hidden off the caret's line: [walkthrough](docs/walkthroughs/live-guide-editor.md).

![Hover on the word taga: two parses, each with morphs, glosses and entries](docs/images/hover.png)

![The analysis panel for taga, beside the text](docs/images/analysis.png)

![Morpheme search for the root ga: taga is confirmed, 26 other words are ruled out](docs/images/search.png)

![A squiggle under a word the grammar does not accept, and the Problems list](docs/images/spellcheck.png)

![The Guide preview, with a motif-query block that ran against the workspace](docs/images/guide.png)

The screenshots are real output on the MIT conformance witness grammar. A CI step renders them (`scripts/screenshots.mjs`).

## Vernacular text

Vernacular text in a Vern document (spans in one of the project's vernacular writing systems, not the analysis language) is drawn in fern green, in light, dark and high-contrast themes. Run **Vern: Configure Vernacular Font** to choose the colour (fern, the theme's own green, a custom `#rrggbb`, or none), bold, italic, a dotted or solid underline and the font, with a live preview, and where to keep the choice.

The same fields are settings `vern.vernacular.color`, `.bold`, `.italic`, `.underline` and `.font`, or `vernacular` in the project's `.pangloss/pangloss.config.json` so a team sees the same thing. Highest wins, field by field: project file, workspace settings, user settings, default.

```json
{ "version": 1, "vernacular": { "color": "theme", "underline": "dotted" },
  "writingSystems": { "ta-Taml": { "font": "Noto Sans Tamil" } } }
```

The font is off by default, because a different font can move the caret and wrapping in a monospace editor and it has not yet been checked in a real window. Choose "the writing system's font" in the command (or set `vern.vernacular.font` to empty) to use the writing system's `font` from the file's front matter, else this config; a font you do not have falls back to the editor font.

## Trying it, and other spell checkers

- **Sample grammar.** `Vern: Download sample grammar…` fetches the pinned sample. When it finishes, **Use this grammar now** opens the sample's project and a few lines of its language in an untitled document (nothing is written inside the download). If the sample ships a `corpus/` folder, its first `.txt` file opens instead; if it has `guide/intro.fw.md`, the Guide introduction is offered.
- **A project outside the default folder.** On macOS and native Linux there is no default FieldWorks folder. `Vern: Pick FieldWorks Project` then offers **Choose a .fwdata file…** (also when the folder in `vern.projectsFolder` holds no projects), and the list always ends with the same row, so the folder can be changed later. Choose the project's `.fwdata` file; Vern remembers its folder (the one above `<name>/<name>.fwdata`, so its sibling projects are listed next time) in the extension's own state, not in your settings. A configured folder with no projects now falls back to the platform default, then to the remembered folder.
- **cSpell.** The Code Spell Checker extension flags every vernacular word as "Unknown word"; that is cSpell, not Vern. Run `Vern: Stop cSpell flagging vernacular words…` and, after you click **Write workspace setting**, Vern adds one regular expression for the open project's scripts to the workspace's `cSpell.ignoreRegExpList`. It shows the exact text first and never writes without that click. By hand, it is:

```json
{ "cSpell.ignoreRegExpList": ["/[\\p{Script=Tamil}\\p{M}\\u200C\\u200D]+/gu"] }
```

  For a Latin-script language this also skips English words. To turn cSpell off for a folder of vernacular files instead, add the folder to `cSpell.ignorePaths`.

## Off until PanGloss ships it

These are built or planned on the Vern side and wait for PanGloss.

- Suggestions for vernacular words (PanGloss #912). Today a flagged word has only "Ignore word".
- Dictionary checking (#914, #1070). Dictionaries can be downloaded; checking with them starts when PanGloss advertises support.
- Live checks of added roots (#915).
- Sentence language (#916).

Not planned for 0.2.0: input switching in the editor (the Guide preview shows fonts and direction per writing system; per-span input waits for Paratext 10), a WASM backend and a web demo (parked until after Speller 1.0), and Paratext 10.

The Guide viewer and editor are meant to become the basis for Paratext 10 apps later.

## Targets

- VS Code: the v0 target, using the PanGloss CLI only.

## Architecture

TypeScript and React. The views never talk to PanGloss directly; they use one engine interface.

```
 React views (packages/ui)      VS Code code (packages/vscode)
              \                        /
               PanGlossEngine  (packages/engine)
              /                        \
   native backend (v0)              wasm backend (later)
   `pangloss serve` child process   pg-wasm in a Web Worker
   (JSONL over stdio)
```

Decisions:

- D1: one TypeScript interface, `PanGlossEngine`: `loadProject`, `analyze(word|text)`, `screen(words)`, `search(query)`.
- D2: v0 has one backend, native: a bundled, pinned `pangloss` release (sha256 checked) running `pangloss serve` (parse, check, screen, segment). The engine interface (D1) keeps a WASM backend possible later (`pg-wasm` in a Web Worker, which needs PanGloss `import_bytes` and `fromFwdata` to load `.fwdata`). That is future work.
- D3: the VS Code extension is Node-hosted, because a web extension cannot read `ProgramData`. Views are React webviews in host-agnostic React packages.
- D4: npm workspaces monorepo: `packages/engine` (interface and backends), `packages/ui` (host-agnostic React components), `packages/vscode` (extension), `apps/web` (Vite demo page, later). Bundling uses esbuild and Vite. Host-specific code stays out of `ui`.
- D6: the demo never writes to the FieldWorks project. Guide editing edits exported `*.fw.md` files. Writing back to FieldWorks is out of scope for v0; Motif owns that path.

## Development setup

Prerequisites: Node 24 (`.nvmrc`), npm 11, VS Code with the WSL extension.

1. Keep the code in WSL (for example `/home/<you>/work/vern`), open it from Windows VS Code through the WSL extension, and run `npm ci` there. Never install the same checkout from Windows.
2. `npm run build`, then press F5 ("Run Extension") to start an Extension Development Host. Commands: `Vern: Pick FieldWorks Project`, `Vern: Show Analysis`.
3. For fast UI iteration, run `npm run dev -w @vern/web` (browser harness on http://localhost:5173).
4. `npm run check` is the gate: Biome, `tsc -b` and unit tests. Also `npm run test:vscode` (use `xvfb-run -a` on headless Linux) and `npm run test:e2e` (after `npx playwright install chromium`).
5. Before a demo, install a release `.vsix` in plain Windows VS Code. Releases are built by `.github/workflows/release.yml` on a `v*` tag; run it by hand (Actions > release > Run workflow) for a dry run that uploads the vsix files as artifacts and creates no release. To package locally: `npm run build`, `node scripts/fetch-pangloss.mjs linux-x64`, then `npx vsce package --no-dependencies --target linux-x64` in `packages/vscode`.

FieldWorks projects live at `C:\ProgramData\SIL\FieldWorks\Projects\<name>\<name>.fwdata`. From WSL that is `/mnt/c/ProgramData/SIL/FieldWorks/Projects`. The `vern.projectsFolder` setting overrides the location.

PanGloss is pinned in `pangloss.pin.json`. Set `PANGLOSS_BIN` to a pangloss binary to run the live engine test. See [AGENTS.md](AGENTS.md) for the rules and [docs/design](docs/design) for the research reports.

PanGloss reads the `.fwdata` file as last saved. A running FLEx may hold unsaved edits that vern will not see.

## Relation to PanGloss and Motif

- PanGloss (`sillsdev/PanGloss`) is the parsing engine. vern consumes tagged releases (`pangloss serve`). Anything vern needs that PanGloss lacks is filed as an `upstream` issue.
- Motif (`sillsdev/motif`) is where grammars are built. vern reuses its data shapes (`ParserReading`, `ParserReadingMorph`, screen rows), the Query v2 AST (`motif.query.v2`) and the Grammar Guide format.
- Research snapshots from 2026-12-07 are in [docs/notes](docs/notes): [PanGloss](docs/notes/pangloss-orientation.md) and [Motif](docs/notes/motif-orientation.md).

## License

See [LICENSE](LICENSE).

## Releasing

Vern is on the Visual Studio Marketplace as `johnml1135.vern`, marked Preview until v1.0 (decisions O65-O70).

1. Versions: a minor bump on every PanGloss pin change and for each batch of features, a patch for fixes. The version comes from the tag; `packages/vscode/package.json` stays `0.0.0` (do not commit the version `vsce package <version>` writes into it or the lockfile). Add the version's entry to `packages/vscode/CHANGELOG.md` first.
2. Push a `v<version>` tag. `release.yml` runs the gate, builds one vsix per platform in `pangloss.pin.json`, install-tests the Windows one and creates a draft GitHub release.
3. A person publishes the draft. That triggers `.github/workflows/publish.yml`, which verifies every platform vsix and publishes each with trusted publishing (no token). Dry run (works on the draft, before you publish it): Actions > publish > Run workflow with the tag and `dry_run` on.
