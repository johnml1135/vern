<p align="center"><img src="docs/assets/vern-the-fern-256.png" alt="Vern the Fern, a green fern with glasses holding a magnifying glass over phonetic symbols" width="200"></p>

# vern

Meet Vern the Fern.

vern is an example app: it shows how to put [PanGloss](https://github.com/sillsdev/PanGloss) into an app of your own. The app is a VS Code extension (Preview) that checks spelling, shows word analyses and searches morphemes in your files, using a FieldWorks grammar, especially one built with [Motif](https://github.com/sillsdev/motif). Read "How vern uses PanGloss" to see what an integration looks like, and the code it points to to copy it. It is also the testbed for deploying PanGloss into editors and the web.

To try it, see [Getting started](docs/getting-started.md): install `johnml1135.vern` from the Visual Studio Marketplace, or download the `.vsix` for your platform from a [GitHub release](https://github.com/johnml1135/vern/releases) and install it with `Extensions: Install from VSIX...`. Work is tracked in [issues](https://github.com/johnml1135/vern/issues).

## How vern uses PanGloss

PanGloss is a command-line program; vern runs it as a child process and talks to it in lines of JSON. You can do the same from any language that can start a process.

1. **Get the binary.** `pangloss.pin.json` names one PanGloss release and the sha256 and size of its build for each platform. `scripts/fetch-pangloss.mjs <platform>` downloads and checks it for the `.vsix`. At run time `resolvePangloss` ([pangloss-resolve.ts](packages/vscode/src/pangloss-resolve.ts)) uses `vern.pangloss.path` if set, else the bundled binary, else a checked download into the extension's storage. [pangloss-locator.ts](packages/vscode/src/pangloss-locator.ts) reads `pangloss --version` to confirm it is the one expected. Apart from a binary you name yourself in `vern.pangloss.path`, nothing runs an unpinned one.
2. **Start a serve.** `pangloss serve --project <file.fwdata>` loads the grammar once and then answers requests on stdin and stdout, one JSON object per line. The first line it writes is `ready`, with the grammar id, the config hash and the capabilities of this build. [serve-client.ts](packages/engine/src/serve-client.ts) starts it, sends each request with an `id` and `op`, matches the replies by `id`, keeps requests in order, and sends `cancel` when a caller aborts.
3. **Ask.** The ops vern calls, all in [serve-engine.ts](packages/engine/src/serve-engine.ts): `parse` (the readings and, with a trace, the morphs and glosses of a word), `check` (is this word in the language: spell check), `suggest` (fixes for a word), `screen` (rule words out before parsing: morpheme search), `segment` (split text into words), `stems` and `inventory` (adding a root), `lexicon` (entries for names and glosses). PanGloss also has `effects`, `generate` and `match`, which vern does not call. Ask a build what it has with `pangloss --describe`; an op the build lacks comes back as `unsupported_op`, and vern turns that feature off and says so.
4. **Put one interface in front.** Every view calls `PanGlossEngine` ([engine.ts](packages/engine/src/engine.ts)), never the process. The one backend today is the native serve ([ServeEngine](packages/engine/src/serve-engine.ts)); a WASM backend can implement the same interface later. [pool.ts](packages/engine/src/pool.ts) keeps a few projects loaded and stops idle ones, and [CachingEngine](packages/engine/src/caching-engine.ts) remembers analyses by grammar id and config hash.
5. **Use the answers.** The spell checker ([spell-controller.ts](packages/vscode/src/spell-controller.ts), with the `check` and `suggest` calls in [spell/](packages/engine/src/spell)) and the morpheme search ([search/](packages/engine/src/search)) show the pattern: collect the words, batch them to one op, show the verdict next to the word.

Other VS Code extensions can ask vern which PanGloss it runs: see the [extension API](docs/extension-api.md). The design notes are in [docs/design](docs/design) and the decisions in [decisions.md](docs/design/decisions.md).

## What works now

All of it reads your FieldWorks project and never writes to it. The pictures are taken by a script on the public Tamil sample grammar (see "The pictures" below).

- **Spell check.** Words the grammar does not accept get a squiggle, a Problems entry, and a status bar item that says whether the document is checked. Fixes come from PanGloss's `suggest`.
- **Analysis.** Hover a word to see its morphs, glosses and entries. `Vern: Show Analysis` opens a panel with every parse.
- **Vern sidebar.** Search, Words and the Root finder. Words lists the workspace's wordforms as Unknown, Accepted, Other language or Ignored; `Vern: Word Report` writes the same as Markdown ([walkthrough](docs/walkthroughs/search-and-word-report.md)).
- **Morpheme search.** Find every word in your files that uses a root, a gloss, a category or an entry. Words built on stems you added in Vern are found by an affix or by picking the stem from the list; a search by word class or meaning does not cover them yet, and says so. Text, Markdown, USFM, XML, JSON and source code are read. The headline says how many words and files were searched of how many there were.
- **FieldWorks Linguistic Markdown files.** A `*.fw.md` or `*.fwmd` file (or a Markdown file whose front matter says `fwmd: 1`) is read like any other format, in the languages its markup declares: spell check, hover, search and Words work on it. Vern only reads it; laying it out and editing it is the job of the FieldWorks Linguistic Markdown extension ([ADR 0004](docs/adr/0004-three-extensions.md)). Installing Vern installs it too; Vern does not need it, so you can uninstall it. Uninstalling Vern uninstalls it too, also if you had installed it yourself. Its Rich Text Editor saves a block you edit in one standard style, so [read what changes in your file](docs/walkthroughs/fwmd-writing-systems.md#3-look-at-the-page) first.

![Spell check on a Tamil story: the word the grammar does not accept is underlined and listed in Problems](docs/images/spellcheck.png)

![The same in the dark theme](docs/images/spellcheck-dark.png)

![Hover on a Tamil word: its parse, morphs and glosses](docs/images/hover.png)

![The analysis panel for the word, beside the text](docs/images/analysis.png)

![Morpheme search for a root: the headline says how many words and files were searched and how many matched](docs/images/search.png)

![The Words view, listing the workspace's wordforms by what the grammar says about them](docs/images/words.png)

More in the user-facing pages: [spell check a Tamil file](docs/walkthroughs/spell-check-tamil.md), [search and the word report](docs/walkthroughs/search-and-word-report.md). The settings are in the extension's Settings page and [getting-started.md](docs/getting-started.md).

### The pictures

`npm run screenshots` recollects every picture above into `docs/images/`: it starts VS Code under a virtual display on the pinned PanGloss and the public tam sample grammar and renders them (`scripts/screenshots.mjs`, the list in `scripts/readme-shots.json`). Run it as `xvfb-run -a -s "-screen 0 1440x900x24" npm run screenshots` (never on a real desktop) with ImageMagick and the pinned Tamil fonts installed (`scripts/install-picture-fonts.sh`, also run locally). The `readme-screenshots` workflow does it on a manual run and when a release tag is pushed, and pushes a branch with the changed pictures, with a compare link in the job summary. A unit test checks that every picture in this README is in the list and committed.

## Vernacular text

Vernacular text in a Vern document (spans in one of the project's vernacular writing systems, not the analysis language) is drawn in fern green, in light, dark and high-contrast themes. Run **Vern: Configure Vernacular Font** to choose the colour (fern, the theme's own green, a custom `#rrggbb`, or none), bold, italic, a dotted or solid underline and the font, with a live preview, and where to keep the choice.

The same fields are settings `vern.vernacular.color`, `.bold`, `.italic`, `.underline` and `.font`, or `vernacular` in the project's `.pangloss/pangloss.config.json` so a team sees the same thing. Highest wins, field by field: project file, workspace settings, user settings, default.

```json
{ "version": 1, "vernacular": { "color": "theme", "underline": "dotted" },
  "writingSystems": { "ta-Taml": { "font": "Noto Sans Tamil" } } }
```

The font is off by default, because a different font can move the caret and wrapping in a monospace editor and it has not yet been checked in a real window. Choose "the writing system's font" in the command (or set `vern.vernacular.font` to empty) to use the writing system's `font` from the file's front matter, else this config; a font you do not have falls back to the editor font.

## Trying it, and other spell checkers

- **Sample grammar.** `Vern: Download sample grammar…` fetches the pinned sample. When it finishes, **Use this grammar now** opens the sample's project and a few lines of its language in an untitled document (nothing is written inside the download). The sample then stays in the list of `Vern: Pick FieldWorks Project`, marked "sample grammar", so you can come back to it after the message has gone. If the sample ships a `corpus/` folder, its first `.txt` file opens instead; if it has `guide/intro.fw.md`, the Guide introduction is offered.
- **A project outside the default folder.** On macOS and native Linux there is no default FieldWorks folder. `Vern: Pick FieldWorks Project` then offers **Browse for a project…** (also when the folder in `vern.projectsFolder` holds no projects), and the list always ends with the same row, so the folder can be changed later. Choose the project's `.fwdata` file, or its folder; Vern remembers the folder (the one above `<name>/<name>.fwdata`, so its sibling projects are listed next time) in the extension's own state, not in your settings. A configured folder with no projects now falls back to the platform default, then to the remembered folder.
- **A FieldWorks backup.** The last row, **Open a FieldWorks backup…**, takes a `.fwbackup` file (FieldWorks: File > Project Management > Back up this Project). Vern unpacks a copy into its own storage (one folder per backup, named by the file and a hash of its content, so the same backup is unpacked once) and lists it as "from backup <file name>". The backup itself is never changed and nothing is written next to it; a large backup shows progress and can be cancelled. See [the walkthrough](docs/walkthroughs/open-project-or-backup.md).
- **cSpell.** The Code Spell Checker extension flags every vernacular word as "Unknown word"; that is cSpell, not Vern. Run `Vern: Stop cSpell flagging vernacular words…` and, after you click **Write workspace setting**, Vern adds one regular expression for the open project's scripts to the workspace's `cSpell.ignoreRegExpList`. It shows the exact text first and never writes without that click. By hand, it is:

```json
{ "cSpell.ignoreRegExpList": ["/[\\p{Script=Tamil}\\p{M}\\u200C\\u200D]+/gu"] }
```

  For a Latin-script language this also skips English words. To turn cSpell off for a folder of vernacular files instead, add the folder to `cSpell.ignorePaths`.

## Waiting and parked

- Sentence-level language detection waits for PanGloss ([#916](https://github.com/sillsdev/PanGloss/issues/916)); today only a span that declares its language is routed.
- The Root finder's proposals are not tested on a public grammar, because the sample has no lexical pattern entry ([#281](https://github.com/johnml1135/vern/issues/281)).
- Parked: a WASM backend and a web demo (until after Speller 1.0), input switching per span, and Paratext 10.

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

- D1: one TypeScript interface, `PanGlossEngine` ([engine.ts](packages/engine/src/engine.ts)): `loadProject`, `analyze`, `readings`, `screen`, `check`, `suggest`, `stems` and a few more, each returning a `Result`. Morpheme search and the Words view are built on top of it in `packages/engine`.
- D2: v0 has one backend, native: a bundled, pinned `pangloss` release (sha256 checked) running `pangloss serve` (`parse`, `check`, `suggest`, `screen`, `segment`, `stems` and more). The engine interface (D1) keeps a WASM backend possible later (`pg-wasm` in a Web Worker, loading PanGloss packs made by `pangloss pack`, never a `.fwdata`). That is future work.
- D3: the VS Code extension is Node-hosted, because a web extension cannot read `ProgramData`. Views are React webviews in host-agnostic React packages.
- D4: npm workspaces monorepo: `packages/engine` (interface and backends), `packages/ui` (host-agnostic React components), `packages/vscode` (extension). Bundling uses esbuild and Vite. Host-specific code stays out of `ui`.
- D6: the demo never writes to the FieldWorks project. Writing back to FieldWorks is out of scope for v0; Motif owns that path.

## Development setup

Prerequisites: Node 24 (`.nvmrc`), npm 11, VS Code with the WSL extension.

1. Keep the code in WSL (for example `/home/<you>/work/vern`), open it from Windows VS Code through the WSL extension, and run `npm ci` there. Never install the same checkout from Windows.
2. `npm run build`, then press F5 ("Run Extension") to start an Extension Development Host. Commands: `Vern: Pick FieldWorks Project`, `Vern: Show Analysis`.
3. Before a push run `npm run check:quick`. CI runs `npm run check` (Biome, `tsc -b` and all unit tests), the build and the other suites; run `npm run test:vscode` (use `xvfb-run -a` on headless Linux) for the file you are working on.
4. Before a demo, install a release `.vsix` in plain Windows VS Code. Releases are built by `.github/workflows/release.yml` on a `v*` tag; run it by hand (Actions > release > Run workflow) for a dry run that uploads the vsix files as artifacts and creates no release. To package locally: `npm run build`, `node scripts/fetch-pangloss.mjs linux-x64`, then `npx vsce package --no-dependencies --target linux-x64` in `packages/vscode`.

FieldWorks projects live at `C:\ProgramData\SIL\FieldWorks\Projects\<name>\<name>.fwdata`. From WSL that is `/mnt/c/ProgramData/SIL/FieldWorks/Projects`. The `vern.projectsFolder` setting overrides the location.

PanGloss is pinned in `pangloss.pin.json`. Set `PANGLOSS_BIN` to a pangloss binary to run the live engine test. See [AGENTS.md](AGENTS.md) for the rules and [docs/design](docs/design) for the research reports.

PanGloss reads the `.fwdata` file as last saved. A running FLEx may hold unsaved edits that vern will not see.

## Relation to PanGloss and Motif

- PanGloss (`sillsdev/PanGloss`) is the parsing engine. vern consumes tagged releases (`pangloss serve`). Anything vern needs that PanGloss lacks is filed as an `upstream` issue.
- Motif (`sillsdev/motif`) is where grammars are built. vern reuses its data shapes (`ParserReading`, `ParserReadingMorph`, screen rows) and the Query v2 AST (`motif.query.v2`).
- Research snapshots from 2026-12-07 are in [docs/notes](docs/notes): [PanGloss](docs/notes/pangloss-orientation.md) and [Motif](docs/notes/motif-orientation.md).

## License

See [LICENSE](LICENSE).

## Releasing

Vern is on the Visual Studio Marketplace as `johnml1135.vern`, marked Preview until v1.0 (decisions O65-O70).

1. Versions: a minor bump on every PanGloss pin change and for each batch of features, a patch for fixes. The version comes from the tag; `packages/vscode/package.json` stays `0.0.0` (do not commit the version `vsce package <version>` writes into it or the lockfile). Add the version's entry to `packages/vscode/CHANGELOG.md` first.
2. Push a `v<version>` tag. `release.yml` runs the gate, builds one vsix per platform in `pangloss.pin.json`, install-tests the Windows one and creates a draft GitHub release.
3. A person publishes the draft. That triggers `.github/workflows/publish.yml`, which verifies every platform vsix and publishes each with trusted publishing (no token). The `publish` job publishes to the Visual Studio Marketplace; a separate sibling job, `open-vsx`, publishes the same per-platform vsix files sequentially to Open VSX (`open-vsx.org`, namespace `johnml1135`) with `ovsx` (pinned at `1.5.0`) and `--trusted-publishing --skip-duplicate --packagePath`. Neither publishing job depends on the other, so a failure in one does not stop or fail the other. Each job polls its registry with `scripts/check-marketplace.mjs` until every platform downloads.
4. Manual dispatch: Actions > publish > Run workflow takes `tag`, `dry_run` (default on, works on a draft before you publish it), and `target` (`all`, `marketplace`, or `open-vsx`). A publishing dispatch (`dry_run` off) runs only from `main`, so a branch dispatch cannot publish.

### Open VSX one-time setup

Releases skip the `open-vsx` job until the repository variable `OPEN_VSX_REGISTERED` is set to `true`. Do not rename `.github/workflows/publish.yml`; both the Marketplace and Open VSX trusted-publisher policies name it.

1. Sign the Publisher Agreement on `open-vsx.org` if not signed yet (an Eclipse account whose GitHub Username matches your Open VSX GitHub account, then Profile > Log in with Eclipse > Show Publisher Agreement > Agree).
2. Publish `johnml1135.fwmd` to Open VSX first, because Vern lists it in `extensionPack`.
3. Upload the first release's per-platform `.vsix` files by hand at `https://open-vsx.org/publish` and wait until every platform is listed. Open VSX registers a trusted publisher only for an extension that already exists and is active there.
4. At `https://open-vsx.org/user-settings/trusted-publishers`, register a trusted publisher: Namespace `johnml1135`, Publisher `GitHub`, Extension `vern`, Organization or User name `johnml1135`, Repository name `vern`, Workflow filename `publish.yml`, Environment name empty.
5. Test it with a manual dispatch on `main`: `tag` = that release tag, `dry_run` off, `target` `open-vsx`. The token exchange must succeed and the already-published platforms are skipped.
6. Enable releases: `gh variable set OPEN_VSX_REGISTERED --body true`.
