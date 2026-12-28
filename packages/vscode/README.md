# Vern

**Preview.** Vern is an early release for people who work on FieldWorks grammars. Expect rough edges, and tell us about them in the [issue tracker](https://github.com/johnml1135/vern/issues).

Vern checks the words in your VS Code workspace against a FieldWorks project's grammar. It uses [PanGloss](https://github.com/sillsdev/PanGloss), a morphological parser for FieldWorks and [Motif](https://github.com/sillsdev/motif) grammars. Vern only reads your project. It never writes to FieldWorks.

Vern is also an example of putting PanGloss into an app of your own: the extension runs PanGloss as a local process and builds spell check, hover, search and reports on its answers. If you want to do the same, read [How vern uses PanGloss](https://github.com/johnml1135/vern#how-vern-uses-pangloss) in the repository README.

## What it does

- **Spell check from the grammar** in plain text, Markdown and USFM files (`vern.analysis.documentSelector` says which). A word the grammar does not accept gets a squiggle with suggested corrections; in a very long list the squiggles follow the lines you are looking at, the status bar gives the true total, and Next/Previous Misspelling step through all of them. Severity and limits are settings; accepted and ignored words are kept in `.pangloss/word-lists.<language>.toml`. **Vern: Text Policy** says what counts as a word. A span in a language with no grammar project can use that language's Hunspell dictionary, which Vern offers to download once per language with its licence shown first.
- **Morpheme search.** Find every word in your workspace files that uses a root, a gloss, a category or an entry. PanGloss rules words out first and a parse confirms the rest. Words built on stems you added in Vern are found by an affix or by picking the stem from the list; a search by word class or meaning does not cover them yet, and says so. **Find a Morpheme** helps you pick one by form, gloss, feature or slot.
- **Build a Word.** Pick a root, add affixes as the grammar's templates allow, and see the word it gives or the rule that blocks it.
- **Root finder.** Proposes roots for words the grammar rejects, so you can accept, edit or reject them into a roots file. Nothing goes into FieldWorks.
- **Analysis.** Hover a word to see its morphs, glosses and entries. `Vern: Show Analysis` opens every parse.
- **Words view and word report.** Lists the wordforms of your workspace per language as Unknown, Accepted, Other language, Ignored or Not decided, says why, and writes a Markdown report.

![Hover on a Tamil word: its parse, morphs and glosses](https://raw.githubusercontent.com/johnml1135/vern/main/docs/images/hover.png)

![Spell check on a Tamil story: the word the grammar does not accept is underlined and listed in Problems](https://raw.githubusercontent.com/johnml1135/vern/main/docs/images/spellcheck.png)

![Morpheme search for a root: the headline says how many words and files were searched and how many matched](https://raw.githubusercontent.com/johnml1135/vern/main/docs/images/search.png)

![The Words view, listing the workspace's wordforms by what the grammar says about them](https://raw.githubusercontent.com/johnml1135/vern/main/docs/images/words.png)

The pictures are rendered by a script on the public Tamil sample grammar.

## What you need

- **A FieldWorks project.** Vern reads the project's `.fwdata` file as last saved, so save in FieldWorks first. Run `Vern: Pick FieldWorks Project`; its list can also browse for a project or open a `.fwbackup` as a copy. If you work in two languages, add the second project with `Vern: Add Another FieldWorks Project`. Vern looks in `vern.projectsFolder`, or in `C:\ProgramData\SIL\FieldWorks\Projects` when that is empty. To try Vern without a project, run `Vern: Download sample grammar`, which fetches a published Tamil sample from [pangloss-public-grammars](https://github.com/johnml1135/pangloss-public-grammars), checked against a pinned sha256, and shows its licence first.
- **A supported platform.** Vern publishes one build per platform: Windows, Linux and macOS, each x64 and arm64. VS Code picks the right one. There is no build for 32-bit ARM Linux or for Alpine (musl) Linux. The macOS PanGloss binaries are unsigned and have not been tested on a Mac, so Gatekeeper may block them. There is no web version.
- **VS Code 1.100 or later.**

## FieldWorks Markdown comes with it

Installing Vern also installs [FieldWorks Markdown](https://marketplace.visualstudio.com/items?itemName=johnml1135.fwmd), an editor and preview for `*.fw.md` files. It opens those files in its Rich Text Editor; **FieldWorks Markdown: Open as Plain Text** goes back. Vern works without it, so you can uninstall it. Uninstalling Vern uninstalls it too, also when you installed it yourself.

**Editing there changes lines in your file.** A block you edit in the Rich Text Editor is saved in one standard style: a paragraph wrapped over several lines becomes one line, even if you changed one word. Blocks you do not edit are unchanged.

## PanGloss is bundled

Each platform build contains one pinned PanGloss executable, sha256-checked when the build was made. Nothing downloads at first use, and Vern runs it as a local child process (`pangloss serve`). To try a different binary, set `vern.pangloss.path`. The PanGloss licence and its third-party notices are in the extension's `dist/pangloss-notices` folder.

## Preview status

Vern is a Preview release. Settings and commands may change between minor versions, and every release's notes list the changes that break something. It stays Preview until 1.0. Planned and not yet available: sentence language detection. A flagged word offers **This word is fine** and, for linguists, adding it to the grammar as a new word.

## More

- [Getting started](https://github.com/johnml1135/vern/blob/main/docs/getting-started.md)
- [Source, issues and design notes](https://github.com/johnml1135/vern)
- Licence: MIT. Third-party notices ship in the extension as `dist/THIRD-PARTY-NOTICES.md`.
