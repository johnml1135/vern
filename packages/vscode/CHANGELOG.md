# Changelog

Releases are also listed, with generated notes, on the [GitHub releases page](https://github.com/johnml1135/vern/releases). Breaking changes (a renamed or removed setting or command) are called out under each version.

## Unreleased

- The spell status bar, its tooltip and the "Next Misspelling" message spell "recognized" the US way, as VS Code and the diagnostic do; with nothing marked, Next Misspelling now says "every word in this document is recognized".
- `Vern: Pick FieldWorks Project` has two new rows at the end of its list: **Browse for a project…** (a `.fwdata` file or a project folder, remembered for next time like a configured folder) and **Open a FieldWorks backup…** (a `.fwbackup`). A backup is unpacked as a copy in Vern's own storage, one folder per backup (its name plus a hash of its content), so opening the same backup again reuses the copy; the copy is listed as "from backup <file name>". The backup file is never changed and nothing is written next to it. A backup with an unsafe path inside, or with no project file, is refused with a plain message, a backup that would unpack past `vern.backup.maxUnpackedMB` (4096 by default), has too many entries or needs more disk than is free is refused before anything is written, and a large backup shows progress and can be cancelled ([#307](https://github.com/johnml1135/vern/issues/307)). The row that used to read "Choose a .fwdata file…" is now "Browse for a project…".
- Spell check Quick Fix menu and status chips in a Writer's words: **Add "x" as a new word**, **Ignore "x"**, **Add "x" to the word list**; the entries that need stems, classes or glosses say "(for linguists)" and sit below the plain ones. The hover and panel chips say "not recognized", "has a letter this language does not use", "too many possible readings; stopped", "took too long; stopped" and "needed too much memory; stopped"; the technical status moved into the tooltip ([#279](https://github.com/johnml1135/vern/issues/279), [#228](https://github.com/johnml1135/vern/issues/228)).
- Live Grammar Guide editor: no change you can see; the page's hover filter now has a test for each tag, link and attribute it keeps or drops.
- Release and test pipeline only, no change to the extension: the publish job checks that every platform can be downloaded from the Marketplace; CI pictures draw Tamil with the full Noto font; the README picture check catches a single missing squiggle.
- A downloaded sample grammar stays in the list of **Vern: Pick FieldWorks Project**, marked "sample grammar", after the "Use this grammar now" message has gone, also when you chose your own folder for the download ([#296](https://github.com/johnml1135/vern/issues/296)).
- When Search finds nothing for what you typed, it now says that it looks for word parts and not for the words in your text, and shows what can be typed (a word part, a meaning, a category) with examples from your grammar ([#297](https://github.com/johnml1135/vern/issues/297)).

## 0.4.0 (Preview)

The first release on the Visual Studio Marketplace. Earlier versions (0.1.0 to 0.3.1) were never published; their notes stay below for the record.

What a new user gets:

- Spell check from a FieldWorks grammar: a word the grammar does not accept gets a squiggle, with quick fixes to ignore it or add a stem.
- Hover a word for its parse, morphs and glosses; search every word in your files by root, gloss, category or entry.
- A Words view and a Word Report of what the grammar accepts and rejects in your workspace.
- A Grammar Guide editor with outline, checks and a preview, plus a download of a public sample grammar to try it all without a FieldWorks project.

Also in this release:

- An opt-in live editor for a Grammar Guide (`*.fw.md`) that shows the file the way it reads. It is a preview: the text editor stays the default.
- In a very large file the squiggles follow what you are looking at, the status bar says the true count of words not recognized, and there are Next and Previous Misspelling commands.
- Reload Project waits for the old engine to stop before starting on the new copy.

## Details of the 0.4.0 changes

For the curious: the full notes of the three entries above, with issue numbers.

- **Live Guide editor (preview).** A `*.fw.md` file can open in an editor that shows it the way it reads: headings, bold, the vernacular text in its own font and colour, interlinear examples, tables and `motif-query` cards drawn as in the Guide preview, with the markup hidden on every line except the one your caret is on (like Obsidian's live preview). It is opt-in: the text editor stays the default. Use **Reopen Editor With… > Vern: Live Guide editor (preview)**, `Vern: Open Guide in the live editor (preview)`, or set `workbench.editorAssociations` for `*.fw.md` to `vern.fwmdLive`; `Vern: Reopen Guide as text` goes back. It edits the same document as the text editor, so save, undo and redo (VS Code's own), the dirty dot, Git and a text editor open beside it all keep working. Fonts, language and direction come from the file's front matter `writingSystems`, then from the open project; a file that names none uses the editor font. `motif-query` cards show the Guide's live result (the same run the preview and the Problems panel share). Squiggles, hover analysis and quick fixes come from the same providers as in the text editor. A read-only file shows a notice and does not take typing. Known limits: each keystroke is its own undo step (VS Code keeps the one undo stack), one live editor per document, no structured pickers yet, and a quick second edit from another editor while you type on a line it moves can reset the page (your last keystrokes in that instant are lost). See `docs/walkthroughs/live-guide-editor.md`.

- **Squiggles follow the view in a big file.** A document with more than 900 words not recognized is still checked in full, but VS Code is given the 900 nearest to what the editor shows, so the words on screen are always marked, wherever you scroll. The status item says the true total ("Spell: 44,734 words not recognized"), and `Vern: Next Misspelling` and `Vern: Previous Misspelling` step through all of them (#283).

- **Reload Project** returns once the serve on the replaced copy has stopped (#278). Before, it stopped it in the background while the Words view and the others already started one on the new copy, so two serves of the same project could run side by side for a moment. If an analysis is running, the reload can wait a few seconds while it is cancelled; a serve that ignores shutdown is force-killed after 2 s. A reload that raced them was also what made the "engine released on reload" check in the extension test fail under load.

## 0.3.1 (Preview)

Never published: 0.4.0 is the first Marketplace release. Changes since 0.2.0:

### Marketplace

- The extension is published as `johnml1135.vern`, marked Preview, with a Marketplace README, this changelog and the MIT licence in its manifest.
- One build per platform: win32-x64, win32-arm64, linux-x64, linux-arm64, linux-armhf, alpine-x64, alpine-arm64, darwin-x64 and darwin-arm64 (every platform VS Code ships for, except web). Alpine builds carry the musl PanGloss binary; linux-armhf was smoke-tested only under qemu.
- PanGloss's licence and third-party notices ship inside every build.

### New

- **Vern sidebar.** An activity-bar container with Search, Words and the Grammar Guide. The Words view lists workspace wordforms per language as Unknown, Accepted, Other language or Ignored, with a regular-expression filter.
- **Root Finder.** Proposes roots for rejected words in batches, with ranked candidates, expandable parses and per-row Accept, Edit and Reject. Accepting saves a roots file and re-checks the words it explains.
- **Word report.** `Vern: Word Report` writes per-language totals, the primary language, a per-file table and unknown words as Markdown, for a workspace, folder or file.
- **Search export.** The Search view has Copy as TSV and Save as CSV for every listed hit: form, answer, tokens, files, analysis and tokens per file (#227). The headline now says words and tokens, for example "12 confirmed (340 tokens)".
- **Word report header and counts.** The report leads with what it covered ("Searched 20,000 of 30,188 words in 450 of 450 files", with "Partial:" in front when anything was left out) and a Provenance section naming each grammar's id and config hash, PanGloss's version, the limits in force and the ignored, accepted and Added stem counts. `Vern: Word Report` offers the counts of every word as TSV (also `Vern: Save Word Report Counts as TSV`); the Markdown still lists only the first 200 unknown words (#223).
- **Language status bar.** Each document's primary language and the share of accepted words per language.
- **Download sample grammar.** `Vern: Download sample grammar` fetches the pinned, sha256-checked `tam-v0.1.0` release from motif-sample-grammars (#210, #67) into a folder outside FieldWorks and shows its licence and sources.
- **Extension API.** `getPanGloss()` lets other extensions read the bundled PanGloss path and version.
- **Spell check.** Reads `.pangloss` word and ignore lists, imports FieldWorks added words and sends PanGloss each span's ordered languages. "Add stem" and "Other..." in the quick-fix menu add a root from the grammar's own stem classes.
- **Letters outside the alphabet are flagged (#219).** A word with a letter the language does not use (an English `x` in a Tamil word) now gets its own squiggle, "has a letter Tamil does not use: x", at the same level as a misspelled word. New setting `vern.spell.severity.invalidShape` (default information). `vern.spell.severity.incomplete` is now only for words the grammar ran out of time or work on, and stays off by default.
- **Every open document is spell checked in full (#214, #216).** The `vern.spell.maxWords` setting and its notice are removed; a document of any size, including background tabs, is checked with the lines you can see first and the rest in background batches. An edit continues from what is already checked instead of starting over.
- **Spell status for each document (#225).** A status bar item reads "Spell: on" (with "some text skipped: no grammar for X" when part of the document had none), "Spell: checking N of about M words" while a long document is being checked, or "Spell: off: <reason>" (turned off, no project, a kind of document Vern does not read, no language set, no grammar for the language, the engine not ready). Click it to open the setting or read the reason.
- **Outline, breadcrumbs and folding for a Guide (#251).** A Guide file has an Outline, breadcrumbs and Go to Symbol (parts, `GDR-n` sections, `###` headings and `motif-query` blocks), and folds by heading, `:::` block, fence and front matter. A whole-Guide export (one record file per section) gets the same outline, with each section under its part.
- **Run checks from the Guide (#250).** A "Run checks" CodeLens on the Guide's first line, a "Run query" CodeLens above each query Vern runs (it then shows the counts), and a play button in the editor title (`Vern: Run Guide Checks and Queries`) start the project's engine on your say-so and check the examples and run the queries. A Guide still never starts an engine by itself. The Problems and preview text for a Guide that has not run says so and names the action, instead of "run a hover first".
- After **Download sample grammar**, a message offers **Use this grammar now**: it picks the sample's project and opens a few lines of the sample's language in an untitled document to try (the sample's own `corpus/*.txt` instead, if it ships one). A sample with `guide/intro.fw.md` offers to open it. Nothing is written inside the downloaded project (#222).
- `Vern: Pick FieldWorks Project` offers **Choose a .fwdata file…** when no projects are found, and as the last row of the project list, and remembers the folder in extension state (not a setting). A configured folder with no projects falls back to the platform default, then the remembered folder. On macOS and native Linux, where `vern.projectsFolder` is empty, the message no longer says `no .fwdata projects under ""` (#226).
- `Vern: Stop cSpell flagging vernacular words…` adds one `ignoreRegExpList` pattern for the open project's scripts to the workspace's cSpell settings, only after you click Write workspace setting (#215).

### Changed

- A Motif corpus query in a Guide (`motif query corpus forms ...`, which Vern does not run) is one information note in Problems for the whole Guide, not a warning on each block (#249). Queries waiting for an engine are one note too. A run line with a mistake, a refused query and a search error stay warnings.
- Search parses every word the screen could not rule out, most frequent first, with progress ("Parsing ... 312 of 700") instead of leaving all but the first 1,000 as Maybe (#221). Cancel while it parses keeps what was parsed and marks the rest "not parsed: the search was stopped first"; survivors are settled by a cheap untraced parse and only confirmed words are traced for their glosses, so a common suffix takes about half the time (tam sample: 152 s for 10,778 survivors, was 296 s). The setting `vern.search.maxConfirm` is removed (no alias). A Guide's live `motif-query` blocks still parse at most 500 words each. Reasons are said in plain words in Search and in the Guide.
- Search, Words and the Word Report lead with coverage: "Searched N of M words in X of Y files", never a footnote (#220). The Words view and the report keep the most frequent words when `vern.words.maxWordforms` (new, 20000) cuts, not the first words in file order.
- Vernacular text is fern green by default, and the marks are independent. In a Vern document, text in one of the open project's vernacular writing systems (such as Tamil in a `.fw.md` Guide file) shows in `vern.vernacularForeground`, a fern green per theme kind that passes WCAG AA (4.5:1) on the default editor backgrounds (dark `#7FB36B` 6.80:1 on Dark+, light `#4F7942` 5.07:1, high contrast `#9CD08B` 11.81:1, high contrast light `#3F6B34` 6.24:1). Settings `vern.vernacular.color` (`fern`, `theme`, `none` or `#rrggbb`), `.bold`, `.italic`, `.underline` (`none`, `dotted`, `solid`) and `.font` combine and apply at once; the default is fern and nothing else. `theme` uses the green your theme already uses for added files (`gitDecoration.addedResourceForeground`). The writing system's `font` (file front matter, else the project's `writingSystems.<id>.font`) can be applied through CSS in the decoration's `textDecoration` (`vern.vernacular.font` empty); it is `off` by default until that is checked in a real VS Code window, and a missing font falls back silently. The settings can also live in `.pangloss/pangloss.config.json` as `vernacular` so a team shares them: project file, then workspace, then user settings, then the default. `Vern: Configure Vernacular Font` picks them with a live preview and saves to the project, workspace or user. It replaces the unreleased `vern.vernacular.style` setting (no alias). It is separate from the opt-in dotted-underline language lens (`vern.languageLens.enabled`), and the two combine. In a very large document only the visible lines are marked.
- The search view is a keyboard-navigable results tree grouped by file, with a morpheme picker and filter chips.
- The analysis hover is a dense FieldWorks-style interlinear table per analysis (Word, Morphemes, Lex. Entries with affix markers, Lex. Gloss, Lex. Gram. Info.), with "Open in panel" (#212).
- The Analysis panel has one tab per analysis, in the same dense layout (#212).
- Suggest answers of kind phonetic, with a numeric cost field, map to quick fixes in PanGloss order (#203).
- Webviews share one VS Code-native control kit with codicons.
- New fern-frond activity-bar icon.
- Bundled PanGloss is v0.39.31 (was v0.39.24 at 0.2.0) (#209). Roots files are schema version 2 with camelCase keys; a version 1 file is refused with a message to recreate it.
- The Search editor panel is gone; Search lives in the Vern sidebar.

### Fixed

- Spell diagnostics clear when a file is deleted or renamed away.
- PanGloss import warnings notify once per change in the set, keyed by source project, not once per FieldWorks save (#196).
- The activity-bar fern icon is optically centred (#211).
- A setting change drops the running PanGloss resolution so the next call reads the new value, and a setting that changes nothing no longer stops running serves.
- Several Root Finder, Words and Search focus, keyboard and accessibility fixes.
- Chinese, Japanese, Korean and Cantonese projects no longer break script checks: their likely script (Hans, Hant, Jpan, Kore) is not a Unicode script name, so a `\p{Script=…}` pattern threw. One helper maps them (Han, Hiragana, Katakana, Hangul) for the Words view, search pre-screen, the invalid-letter message of spell check and the cSpell pattern.
- Format Document and a new working copy keep the Unicode form your text was written in (#247). A Tamil working copy in NFC stays NFC; before, Format Document rewrote every precomposed vowel sign (U+0BCA, U+0BCB, U+0BCC) as two code points, a large diff for no change you made.
- The Guide link picker finds an entry however the query is normalised (#248). FieldWorks stores NFD and you may type NFC; both sides are compared in NFC and the name is shown as stored.
- The working-copy sidecar `<name>.fw.md.json` is no longer read as text (#252). The Words view, Search, Word Report and spell check skip it, so the project path, GUIDs and hashes in it are not counted as words of your language. It stays beside its working copy.
- **A Guide export opens as a Guide (#244, #246; part of #243).** A whole-Guide export saved as `*.fw.md` (`record:` front matter, `::: {field=...}` divs) no longer shows a red "record file" error. The editor and the preview read it the same way: diagnostics, Problems for the examples and `motif-query` blocks, the link and scroll sync all work, on the export's own lines. Its `{.v}` text takes the open project's vernacular and font. Format Document leaves an export alone, and a hint on its first line says why. An old export's empty `custom-style=""` wrapper no longer hides the `motif-query` block inside it. When the reader leaves something out (an error, text between fields, a field other than title, description and discussion, a second title) the editor marks it as a warning and the preview says so in one line ("N problems in this file").
- **`[text]{.v}` with no `vernacular:` in the front matter is vernacular (#245).** Spell check, hover, vernacular colour, the language status bar and Words read it in the language the folder's `languageMap` gives, else the config's `languages`, else the project's default vernacular. From a list it takes the languages the open project's vernacular covers (`["en", "ta"]` is Tamil for a Tamil project), not the first entry; a `vernacular:` in the front matter wins over all of them.
- **One definition of a Guide file (#243).** The language contribution, the Open Guide Preview button (now `editorLangId == fwmd`), the extractor, the language host, search and the Guide's own queries all take "is a Guide file" from one place. The extension stays `.fw.md`; there is no `.fwmd` alias.
- A document counts as shown when any editor tab shows it, not only a text editor (part of #237). Spell checking, the language lens and the Guide checks in the Problems panel read one shared "shown documents" list (the active tab of each editor group: a text editor, a diff, or a Guide open in a custom editor tab). A Guide open only in a custom editor tab, which has no text editor, gets its Guide-check Problems and is spell checked whole in background batches; its language lens is read but not painted. Closing the tab clears them. No custom editor for Guides ships yet.
