# Vern

**Preview.** Vern is an early release for people who work on FieldWorks grammars. Expect rough edges, and tell us about them in the [issue tracker](https://github.com/johnml1135/vern/issues).

Vern checks the words in your VS Code workspace against a FieldWorks project's grammar. It uses [PanGloss](https://github.com/sillsdev/PanGloss), a morphological parser for FieldWorks and [Motif](https://github.com/sillsdev/motif) grammars. Vern only reads your project. It never writes to FieldWorks.

## What it does

- **Spell check from the grammar.** A word the grammar does not accept gets a squiggle. Severity, an ignore list, a word list and limits are settings. A span in a language with no grammar project can use that language's Hunspell dictionary, which Vern offers to download once per language with its licence shown first.
- **Morpheme search.** Find every word in your workspace files that uses a root, a gloss, a category or an entry. PanGloss rules words out first and a parse confirms the rest.
- **Root Finder.** Proposes roots for words the grammar rejects, so you can accept, edit or reject them into a roots file. Nothing goes into FieldWorks.
- **Grammar Guide.** View the project's Grammar Guide, start a working copy as a `*.fw.md` file, and edit it with an outline, folding, diagnostics, a formatter and a live preview. `Run checks` (a lens above the Guide) starts the engine and checks the examples; `motif-query` blocks run against your workspace, and Motif corpus queries are listed as not run. An opt-in **live Guide editor** (Preview) shows the file as it reads, with the markup hidden off the line you are on: **Reopen Editor With… > Vern: Live Guide editor (preview)**.
- **Analysis.** Hover a word to see its morphs, glosses and entries. `Vern: Show Analysis` opens every parse.
- **Words view and word report.** Lists the wordforms of your workspace per language as Unknown, Accepted, Other language or Ignored, and writes a Markdown report.

![Hover on the word taga: two parses, each with morphs, glosses and entries](https://raw.githubusercontent.com/johnml1135/vern/main/docs/images/hover.png)

![Morpheme search for the root ga: taga is confirmed, 26 other words are ruled out](https://raw.githubusercontent.com/johnml1135/vern/main/docs/images/search.png)

![A squiggle under a word the grammar does not accept, and the Problems list](https://raw.githubusercontent.com/johnml1135/vern/main/docs/images/spellcheck.png)

![The Guide preview, with a motif-query block that ran against the workspace](https://raw.githubusercontent.com/johnml1135/vern/main/docs/images/guide.png)

The screenshots are real output on a conformance test grammar.

## What you need

- **A FieldWorks project.** Vern reads the project's `.fwdata` file as last saved, so save in FieldWorks first. Run `Vern: Pick FieldWorks Project`. Vern looks in `vern.projectsFolder`, or in `C:\ProgramData\SIL\FieldWorks\Projects` when that is empty. To try Vern without a project, run `Vern: Download sample grammar`, which fetches a published sample from [motif-sample-grammars](https://github.com/johnml1135/motif-sample-grammars) once a sample is pinned in the build.
- **A supported platform.** Vern publishes one build per platform: Windows x64 and arm64, Linux x64, arm64 and armhf, Alpine Linux x64 and arm64, macOS x64 and macOS arm64 (every platform VS Code ships for, except web). VS Code picks the right one. The Linux armhf build was smoke-tested only under qemu. The macOS PanGloss binaries are unsigned and have not been tested on a Mac, so Gatekeeper may block them. There is no web version.
- **VS Code 1.100 or later.**

## PanGloss is bundled

Each platform build contains one pinned PanGloss executable, sha256-checked when the build was made. Nothing downloads at first use, and Vern runs it as a local child process (`pangloss serve`). To try a different binary, set `vern.pangloss.path`. The PanGloss licence and its third-party notices are in the extension's `dist/pangloss-notices` folder.

## Preview status

Vern is a Preview release. Settings and commands may change between minor versions, and every release's notes list the changes that break something. It stays Preview until 1.0. Planned and not yet available: spelling suggestions for vernacular words, dictionary checking with PanGloss, live checks of added roots and sentence language detection. A flagged word offers "Ignore word" and the Root Finder's "Add stem" for now.

## More

- [Getting started](https://github.com/johnml1135/vern/blob/main/docs/getting-started.md)
- [Source, issues and design notes](https://github.com/johnml1135/vern)
- Licence: MIT. Third-party notices ship in the extension as `dist/THIRD-PARTY-NOTICES.md`.
