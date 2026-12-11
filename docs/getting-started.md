# Getting started

Vern is a tech demo. These steps cover what works in v0.2.0. The [README](../README.md) has screenshots and the list of what waits for PanGloss.

## Install

1. Download the `.vsix` for your machine from the [releases page](https://github.com/johnml1135/vern/releases): `vern-win32-x64`, `vern-win32-arm64`, `vern-linux-x64`, `vern-linux-arm64`, `vern-linux-armhf`, `vern-alpine-x64`, `vern-alpine-arm64`, `vern-darwin-x64` or `vern-darwin-arm64`. Alpine (musl) Linux uses the `alpine` files; VS Code picks the right one from the Marketplace by itself.
2. In VS Code run `Extensions: Install from VSIX...` and pick the file, or run `code --install-extension vern-<target>.vsix`.

The vsix carries the PanGloss binary that vern is pinned to (`pangloss.pin.json`), so no download happens at first use. To try a different binary, set `vern.pangloss.path`.

macOS builds are untested: the macOS PanGloss binaries are unsigned and have not been run on a Mac, so Gatekeeper may block them.

## Open a project

Vern reads a FieldWorks project's `.fwdata` file. It never writes to it. It sees the file as last saved, so save in FLEx first.

1. Run `Vern: Pick FieldWorks Project`. The list comes from the folder in `vern.projectsFolder`. When that is empty, vern looks in `C:\ProgramData\SIL\FieldWorks\Projects` (on WSL, `/mnt/c/ProgramData/SIL/FieldWorks/Projects`).
2. To use a project elsewhere, copy it into a folder and set `vern.projectsFolder` to that folder.

The status bar shows each loaded project and its state; click it to pick another. Up to `vern.engine.maxResident` (2) projects stay loaded; one idle for `vern.engine.idleMinutes` (10) is stopped.

## Try a sample grammar

`Vern: Download sample grammar…` (also a step in the Get started walkthrough) downloads a published sample from [motif-sample-grammars](https://github.com/johnml1135/motif-sample-grammars), the one place reusable grammar material lives; the vsix carries none. The release is pinned in `vern-sample.pin.json` (repo, tag `<lang>-v<semver>`, asset `<tag>.zip`, the published sha256, and optionally size). Vern checks the sha256 and refuses a mismatch, refuses a zip whose top level is not exactly `<lang>/` or that has an entry outside it, and unpacks into extension storage or a folder you choose, never a FieldWorks projects folder. When it finishes it opens the sample's `LICENSE` and `SOURCES.yaml` so you see the licence and where the material came from. A build with no sample pinned yet says "no sample pinned in this build".

## What you see

- `Vern: Show Analysis` opens the analysis panel for the word at the cursor in a plain-text file or a `*.fw.md` file. `Vern: Show Analysis for Whole Document` analyses every word. In `*.fw.md` files only `[text]{.v}` spans count as vernacular. In any file, text that declares another language (for example `xml:lang`, or a language set in a `pangloss.config.json` map) is skipped, exactly as search skips it.
- Spell checking (`vern.spell.enabled`, on by default): vernacular words the open project's grammar does not accept get a blue (Information) squiggle that says "not recognized by the grammar", with a quick fix per PanGloss suggestion (once PanGloss offers them) and "Ignore word". It needs a PanGloss whose serve has the `check` op (and `suggest` for the fixes); with an older one it stays off and says so once in the Vern output channel. A word with a letter the language does not use (an English `x` in a Tamil word) gets its own squiggle, "has a letter Tamil does not use: x"; a word the grammar ran out of time or work on is `incomplete`, off by default (`vern.spell.severity.incomplete`). Settings: `vern.spell.severity.notRecognized|misspelled|wrongScript|invalidShape|incomplete` (`error`, `warning`, `information`, `hint` or `off`; default information, and off for `incomplete`), `vern.spell.suggest.timeoutMs` (1000) and `.maxSuggestions` (10), `vern.spell.debounceMs` (500). Every open document is checked in full, whatever its size: the lines you can see first, the rest in the background (the status bar says "Spell: checking N of about M words" while it runs, then "Spell: on"). "Ignore word" writes `.pangloss/ignore.<language>.txt` and "Add to the word list" writes `.pangloss/words.<language>.txt` in the workspace folder (one word per line, `#` comments; `default` when no language is known); both leave a word unflagged, applied after the lookup. Edit or commit the files and the checker reloads them. *Vern: Import FieldWorks Added Words* copies the added words of FieldWorks' `<writing system id>.dic` files (`%APPDATA%\hunspell` on Windows, else the folder in `vern.spell.fieldWorksWordLists`; only read) into `words.<language>.txt` for the open projects' vernacular languages (the default vernacular language's words also go to `words.default.txt`, which a span with no declared language reads; with several workspace folders it asks which one). A folder that still has `.vern/spell/` gets one notice that it is no longer read. Suggestions for a span that declares several languages come in that language order. `vern.pangloss.guess` is off by default; when it is on, Vern says once per workspace that spell findings are relative to guessing.
- Dictionaries and keyboards: `Vern: Download spelling dictionary…` (licence shown first; also offered once per language when a span has no grammar project) and `Vern: Add spelling dictionary files…` install Hunspell dictionaries; `vern.spell.sources` picks grammar, dictionary or off per language. `Vern: Import Keyman keyboard…` and `vern.spell.keyboard` choose the keyboard whose typing slips suggestions weigh.
- The Vern view in the activity bar holds three views. The Grammar Guide view lists the project's Guide sections, if it has one. `Vern: Open Guide Section`, `Vern: Start Guide working copy from this section` and `Vern: New Guide working copy` work on `*.fw.md` Guide working copies in `vern.guide.workingCopyFolder`.
- `Vern: Search Morphemes` finds the words in your workspace files that use a root, gloss, category or entry (`AV`, `root.class:Category`, `entry:ID`, `msa:ID`; separate several with `|`). The Search view in the Vern sidebar shows the results: confirmed, maybe, undecided and ruled-out words with their places. Open files count as they are, saved or not.
- The Words view lists the words of your workspace per language as Unknown (the grammar rejects them), Accepted, Other language (another grammar or dictionary takes them, or they are in another script) or Ignored. The filter button takes a JavaScript regular expression, matched over each word; click a word to see where it occurs.
- `Vern: Word Report` (a button in the Words title bar, and in the Explorer menu of a file or folder) writes a Markdown report over a scope you pick (workspace, folder or file) into a new untitled document: per-language totals, the primary language (one language with 90% or more of the accepted word characters) or "multilingual" with percentages, a per-file table, unknown words with places and top words. It asks for an optional morpheme; give one and the report adds a "words with morpheme X" section from the same search as the Search view (skipped, with the reason, when PanGloss cannot screen). A progress notification can be cancelled; a cancel while checking gives a report of the words checked so far, marked incomplete. It needs a PanGloss with `check`.
- Hover a word, or move the cursor to it, to see its morphs and glosses. In a `*.fw.md` Guide working copy, `motif-query` blocks run live in `Vern: Open Guide Preview to the Side` and show counts and the first hits.

## What waits for PanGloss

Spelling suggestions (PanGloss #912), dictionary checking (#914, #1070), live checks of added roots (#915) and sentence language (#916) are not available yet. A flagged word offers only "Ignore word" for now.
