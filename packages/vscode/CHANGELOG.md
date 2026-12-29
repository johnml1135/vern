# Changelog

Releases are also listed, with generated notes, on the [GitHub releases page](https://github.com/johnml1135/vern/releases). Breaking changes (a renamed or removed setting or command) are called out under each version.

## Unreleased

## 0.8.0 (Preview)

**Before you update:** FieldWorks Markdown (`0.10.0`) is now built directly into Vern, so Vern is a single extension with no extension pack (`#683`). If you previously had the separate **FieldWorks Markdown** (`johnml1135.fwmd`) extension installed, you can uninstall it after updating.

### Breaking changes

- **One extension, no extension pack:** Vern no longer depends on or installs `johnml1135.fwmd` (`#683`). The FieldWorks Markdown Rich Text Editor, live Markdown preview, syntax injection, and diagnostics are now part of Vern itself (built on `@fwmd/editor@0.10.0` and `markdown-it-fwmd@0.10.0`). **To do:** uninstall the separate `johnml1135.fwmd` extension if it is still installed.
- **`*.fw.md` and `*.fwmd` files** now open in the built-in FieldWorks Markdown editor and are no longer listed under **Vern Interlinear**.
- **Removed extension API:** The `getPanGloss` and `onDidChangePanGloss` methods on Vern's extension export have been removed ([ADR 0007](https://github.com/johnml1135/vern/blob/main/docs/adr/0007-one-extension-no-motif.md)).

### What changed

- **Search has no Maybe answer any more.** PanGloss now answers each word as it reads your files: **confirmed** (the word uses what you searched for), **No**, or **undecided** with a reason such as "the parse reached its work limit". Words appear while the files are still being read, in one pass, and **Cancel** at any time keeps every answer so far and says what was covered. A class or an inflection-type name can now be searched, as can `form:` items, a bare id, and the analysis of a stem. An item that matched nothing is named beside the results of the others. Words that are not words of the grammar (another script, or a non-word rule) are not listed or counted as searched. A search you stop, or one a project's grammar refuses, says **Partial** in the export and **Incomplete** in the Word Report. A search for a root now takes longer in total, though its first words appear much sooner ([PanGloss #1883](https://github.com/sillsdev/PanGloss/issues/1883)) ([#524](https://github.com/johnml1135/vern/issues/524)).

- **The Analysis list says when words were skipped for having no language.** In a FieldWorks Markdown (`*.fw.md`) file, selecting tagged and untagged words (or analyzing the whole file) notes how many words with no language marked were skipped, and selecting only untagged words says so instead of "no vernacular words there" ([#680](https://github.com/johnml1135/vern/issues/680)).

- **Ignore Word** and **This word is fine** in the Words view now work on all selected unknown rows, with the same untickable checklist and left-out row count as **Add Root**. Words are written once per language list and reclassified together ([#570](https://github.com/johnml1135/vern/issues/570)).

- **The Root finder now says when a reload, close, or language switch clears your ticks or a half-typed Edit.** It shows a note counting the cleared ticks and naming the edited stem (and any gloss you typed), and clears that note once you run **Find roots** again, change the filter, tick a row, or start another edit ([#661](https://github.com/johnml1135/vern/issues/661)).

- **Search keeps the found word readable in a narrow sidebar.** In Search result rows, the analysis now truncates before the found word (which keeps its natural width up to 70% of the row), icons and file count badges stay unclipped, and hovering a row shows both the full word and the full analysis ([#586](https://github.com/johnml1135/vern/issues/586)).

- **The hover now marks stems you added.** A word built on an added stem shows **(added)** beside the stem in **Lex. Entries** (or **Morphemes** when there is no **Lex. Entries** row), with a tooltip naming any FieldWorks entry it replaces, so you can tell added stems from dictionary entries without opening the Analysis panel ([#715](https://github.com/johnml1135/vern/issues/715)).

- In a word report covering more than one language, the **Reasons** section now follows the total table with one table per language (and notes words with no reason yet under any language that has them), so projects with two vernaculars can read each language's reasons separately; single-language reports are unchanged ([#555](https://github.com/johnml1135/vern/issues/555)).

- **The Analysis panel shows the stems you added as your own.** Clicking one opens a card with its form, gloss, word class and file, and a button to edit that file; before, the click did nothing ([#710](https://github.com/johnml1135/vern/issues/710)). A stem that replaces a FieldWorks entry shows its own headword, not the entry's ([#711](https://github.com/johnml1135/vern/issues/711)). After you add, edit or remove stems, the word in the panel is analyzed again (after a hand edit of the file, only while PanGloss is running), and a list of selected words says it was analyzed before the change. If the file of added words cannot be read, the card says so and opens it.

- Vern now ships PanGloss v0.57.0 ([release notes](https://github.com/sillsdev/PanGloss/releases/tag/v0.57.0)). Some compound words now parse differently, and some that used to stop at the memory limit now finish ([PanGloss #1812](https://github.com/sillsdev/PanGloss/issues/1812), [#1819](https://github.com/sillsdev/PanGloss/issues/1819)). Stems you added no longer push compound words into the memory limit ([PanGloss #1835](https://github.com/sillsdev/PanGloss/issues/1835)). A grammar with a merge rule that can overlap itself now shows a new warning: a simultaneous rule that merges sounds, on an input that can overlap itself (such as `aa > d`, where `aaa` can be read two ways), does not have one clear result. To fix it, write one iterative rule for each environment instead. If `vern.pangloss.path` names your own copy of PanGloss, use v0.57.0.

- Vern now ships PanGloss v0.56.0 ([release notes](https://github.com/sillsdev/PanGloss/releases/tag/v0.56.0)). Spelling suggestions now keep to their time limit, and in a Turkish grammar the ranking treats I/ı and İ/i as the same letter in two cases. Parses can change for some words with reduplication, or where one affix or compound rule matches two deleted sounds next to each other. If your text policy turns on Web addresses, Email addresses or File paths and dates, each such address or path is now one word and is left unmarked, instead of its pieces being checked. Characters in `strippable_edge_chars` are now trimmed from the ends of words, and your word-joining characters now also count when suggestions are ranked. If `vern.pangloss.path` names your own copy of PanGloss, use v0.56.0.

- Vern now ships PanGloss v0.55.0 ([release notes](https://github.com/sillsdev/PanGloss/releases/tag/v0.55.0)), extending `predict` with edit-1 fuzzy prefix matching and surface coalescence, fixing `constrain` `order: "surface"` prefix chains before required suffix slots, and activating default `A4_4wt` counts-only ranking weights (breaking: `predict` renames `preferredShells` to `preferredFrames`, which vern does not call). If `vern.pangloss.path` names your own copy of PanGloss, use v0.55.0.

- Vern now ships PanGloss v0.54.0 ([release notes](https://github.com/sillsdev/PanGloss/releases/tag/v0.54.0)), adding lossless TOML `mode: "patch"` editing for `wordLists` and `textPolicy`, plus `predict` and `constrain` service capabilities. If `vern.pangloss.path` names your own copy of PanGloss, use v0.54.0.

- Vern now ships PanGloss v0.53.0 ([release notes](https://github.com/sillsdev/PanGloss/releases/tag/v0.53.0)), adding `parse` `casePolicy`/`form`, structured `line`/`column` on refused TOML docs, `lexiconSuppliedRoots`, `stems` `groupByStem`/`wordCounts`/`candidates`, and supplied-root cascade screen overlays. If `vern.pangloss.path` names your own copy of PanGloss, use v0.53.0.

- Vern now ships PanGloss v0.52.0 ([release notes](https://github.com/sillsdev/PanGloss/releases/tag/v0.52.0)), adding writing-system LDML character sets on `ready`, optional `msaClass` in `generate`, new `lexiconSearch` filters and row metadata, and the `lexiconEntry` lookup op. If `vern.pangloss.path` names your own copy of PanGloss, use v0.52.0.

- Vern now ships PanGloss v0.51.0 ([release notes](https://github.com/sillsdev/PanGloss/releases/tag/v0.51.0)), which finds readings it used to miss in five kinds of word: where a sound rule or allomorph condition has an optional sound before or after it (two kinds), where a deleted sound is needed by both a root and an affix, or by two or more affix slots, and where one rule changes two sounds in the same word. A few words can also lose a reading that was wrong. If `vern.pangloss.path` names your own copy of PanGloss, use v0.51.0 ([#723](https://github.com/johnml1135/vern/issues/723)).

- Vern now reads Markdown with the parser of FieldWorks Markdown 0.6.0. After certain lists, a closing `:::` line no longer ends the wrong block, so the text after it is checked in its own language, and a paragraph with very many unclosed links no longer takes a very long time to check ([#721](https://github.com/johnml1135/vern/issues/721)).

- In FieldWorks Markdown (`*.fw.md`), an unclosed HTML block or code block after a closing `:::` line, or after a `:::` or `{...}` line under a list item, is now read the same as the whole file: hidden HTML text is no longer checked and visible text after it is no longer skipped ([#725](https://github.com/johnml1135/vern/issues/725), [#665](https://github.com/johnml1135/vern/issues/665)).

## 0.7.0 (Preview)

**Before you update:** Vern now also installs FieldWorks Markdown, which opens your `*.fw.md` files in its own editor, and there are no more updates for 32-bit ARM Linux or Alpine Linux. In a project with words you added as stems, Search now takes longer. Read the notes below.

What a writer, translator or linguist can now do:

- Search for an affix or a stem and find the words built on stems you added in Vern (not yet by word class or meaning).
- Edit a `*.fw.md` file as formatted text: FieldWorks Markdown now comes with Vern.
- Fix the spelling of most words that are partly bold, italic or struck through, or that have a letter saved as a code, where before Vern offered no fix.
- Get your team's words, roots and Text Policy from a `git pull` straight away, without reloading the window.
- Be told when PanGloss refuses your Text Policy file, or when Vern cannot read your roots file.
- See the file you are working in checked first, starting where your cursor is.
- Choose **Check anyway** once for a very long paragraph and go on writing with the underlines kept, and **Stop checking this part** to take it back.
- Add two words at the same moment in one VS Code window and keep both; one used to be lost.
- Tell two projects with the same file name apart by their folders, in Search, Words and the Root finder too.

### Breaking changes

No command or setting of Vern is renamed or removed.

- **FieldWorks Markdown is installed with Vern**, on a new install and also when VS Code updates Vern by itself. It opens `*.fw.md` files in its Rich Text Editor. **To do:** nothing to keep it. To edit as text, run **FieldWorks Markdown: Open as Plain Text** or set `"workbench.editorAssociations": { "*.fw.md": "default" }`; or uninstall FieldWorks Markdown, and Vern works without it.
- **Uninstalling Vern uninstalls FieldWorks Markdown too**, also if you had installed it yourself ([#683](https://github.com/johnml1135/vern/issues/683)). **To do:** install FieldWorks Markdown again if you want to keep it.
- **FieldWorks Markdown 0.5.1 saves what you edit in one standard style.** Change one word in a paragraph wrapped over several lines, and the whole paragraph is saved as one line; in an edited block, list numbers run 1, 2, 3, indented code gets fences and reference-style links become direct links. Blocks you do not edit are unchanged ([its changelog](https://github.com/johnml1135/Fieldworks-Markdown/blob/v0.5.1/packages/vscode/CHANGELOG.md)). **To do:** to keep your lines as they are, edit as plain text. In rare cases an empty link or span on a line you edit is removed ([Fieldworks-Markdown#178](https://github.com/johnml1135/Fieldworks-Markdown/issues/178)).
- **Three platforms are no longer built:** `linux-armhf` (32-bit ARM Linux), `alpine-x64` and `alpine-arm64` (Alpine Linux, and any other Linux built on musl). They cost build time in every PanGloss release and few people use them. On one of them you stay at Vern 0.6.0, which gets no more updates. **To do:** nothing, to go on using 0.6.0; for later versions, run Vern on one of the six platforms still built (Windows, Linux with glibc and macOS, each x64 and arm64).

**One cost:** in a project with Added stems, Search parses every word, so it is several times slower. This also goes for the Word Report's morpheme section and Build a Word's **Search for this word**. You can cancel it, and it keeps what it has parsed ([#706](https://github.com/johnml1135/vern/issues/706)).

## Details of the 0.7.0 changes

### Search

- **Search finds words built on stems you added, by affix or by stem.** A search for a suffix or prefix lists their inflected forms, and picking the stem from the list lists every word built on it. A search by word class (`root.class:`) or by meaning does not cover them yet, and says so, also in the **No** section ([#707](https://github.com/johnml1135/vern/issues/707)). A word's analysis names the stem and its gloss. While a project has Added stems, Search parses every word, so it takes longer ([#592](https://github.com/johnml1135/vern/issues/592), [#706](https://github.com/johnml1135/vern/issues/706)).

### PanGloss

- Vern now ships PanGloss v0.50.0 ([release notes](https://github.com/sillsdev/PanGloss/releases/tag/v0.50.0)). Some words can parse differently: compounds that restore a deleted sound, and a rare kind of sound rule. PanGloss now honours the compound rule options that inflect or derive before compounding; a grammar that turns one on reads more compounds, and more slowly. For a dictionary whose language code names no script (`en`, `ru`), PanGloss now tells which words are in another script, and so left alone, from the dictionary's own words; Vern used to guess from the code. If you set `vern.pangloss.path`, use PanGloss v0.50.0 or later.

### Spell check

- A word that FieldWorks Markdown's Rich Text Editor saved with a letter as a code, such as `&#2960;` (it does this next to bold or italic), now gets its fixes. A fix keeps a code where bold, italic or strikethrough needs one ([#685](https://github.com/johnml1135/vern/issues/685)).
- A word with bold, italic or strikethrough starting or ending inside it now gets fixes too, where the changed letters have a clear place between the markers. A suggestion that would leave that unclear (a letter added where bold ends, say) is not offered ([#686](https://github.com/johnml1135/vern/issues/686)).
- In a `*.fw.md`, `.fwmd` or `fwmd: 1` file, the private-use letter U+E000, which a font for a minority script may use, is now read as a letter; a word holding it used to be read as two. It counts as part of a word when the project's writing system lists it, as any private-use letter does. Vern now reads these files as FieldWorks Markdown 0.5.1 does ([#701](https://github.com/johnml1135/vern/issues/701)).
- The box round a look-alike letter in a word with a coded letter is now on the right letter.
- A partly bold or coded word in a paragraph, list item or table cell of more than 16,000 characters gets no fix.
- The file in your active editor is now checked first, starting at your cursor, as it was meant to be. A file visible beside it is checked alongside it; files you have open but cannot see now wait until the active file is finished, until you click one ([#583](https://github.com/johnml1135/vern/issues/583), [#675](https://github.com/johnml1135/vern/issues/675)).
- **Check anyway** now lasts while you edit that part of the file, also if you split it in two, until VS Code closes the document. It used to be forgotten at your next edit inside the part. In a very large part each keystroke then checks all of it again, and Vern can be slow to answer while it does ([#629](https://github.com/johnml1135/vern/issues/629)). To stop, put the cursor in the part and choose **Stop checking this part** from the Quick Fix menu ([#671](https://github.com/johnml1135/vern/issues/671)).
- Far down a long list, a code block opened on a list item's line or left open in an item no longer gets a Markdown file refused as too long, and an HTML tag left open in an item no longer gets commented-out text checked.
- In a `*.fw.md`, `.fwmd` or `fwmd: 1` file, an unusual run of braces, such as `a \{.v}{.v}`, no longer makes Vern run out of memory, and text right after a `{...}` block, as in `[w]{.a}x.b}`, is now checked too ([#690](https://github.com/johnml1135/vern/issues/690)).

### Shared word lists, roots and Text Policy

- Word lists and added roots in a `.pangloss` folder that arrives (a first `git pull`), is replaced or is removed now reach the running PanGloss, with no reload. VS Code often reported nothing for the word lists, and a roots file changed on disk was not sent at all until PanGloss next started ([#689](https://github.com/johnml1135/vern/issues/689)). Adding a word also keeps what a pull has just put in the list file.
- Two words added at the same moment both stay in the list file; one used to be lost. A word that cannot be written is now named in a warning (a few of them, and how many more, for a long list), and Root finder **Ignore** then says so and keeps the rows. This holds within one VS Code window; two windows on one folder can still write over each other ([#696](https://github.com/johnml1135/vern/issues/696)).
- A roots file that cannot be read when Vern starts, or after a pull or a hand edit while it is running, is now named in a warning, with what is wrong ([#695](https://github.com/johnml1135/vern/issues/695)).
- A Text Policy file that arrives together with a new `.pangloss` folder, as in a first `git pull`, is now read, and so is a `.pangloss` folder put in the place of another; removing the folder gives the policy back. VS Code often reported nothing for these, so PanGloss kept the old policy ([#682](https://github.com/johnml1135/vern/issues/682)).
- With two vernacular languages, a change made in **Vern: Text Policy** for the language that is not the default now stays in its file. While a grammar was loaded it used to be removed again, with a message that PanGloss did not take it ([#673](https://github.com/johnml1135/vern/issues/673)).
- While Vern is running, a Text Policy file that PanGloss refuses after a hand edit, a pull or an undo now brings a warning that names the file, once, and the file is left as it is. It used to be noted only in the Vern output ([#660](https://github.com/johnml1135/vern/issues/660)). A file already wrong when the grammar starts brings the same warning once the grammar is up ([#674](https://github.com/johnml1135/vern/issues/674)). A PanGloss that has stopped or is restarting is no longer reported as having refused a change, and a change made in the picker then stays in the file.

### Projects

- Two open projects whose files have the same name are now told apart by their folders, as in **tam (tam)** and **tam (tam-old)**, wherever Vern names an open project: the list of selected words, the status bar and its hover, Search, the Root finder, Words, messages, the Word Report and FieldWorks Markdown's pickers ([#677](https://github.com/johnml1135/vern/issues/677)). The list used to add the name of Vern's own copy folder, and the status bar added nothing. A Word Report never holds a whole folder path: two folders of one name are numbered there. A warning shown while Vern is still opening your projects, before the second is open, can give only the file name ([#702](https://github.com/johnml1135/vern/issues/702)).

### FieldWorks Markdown: known faults in 0.5.1

- Large files are slow, with no warning ([Fieldworks-Markdown#56](https://github.com/johnml1135/Fieldworks-Markdown/issues/56)).
- Editing a line can, rarely, remove an empty link or span, or merge two identical links ([Fieldworks-Markdown#178](https://github.com/johnml1135/Fieldworks-Markdown/issues/178)).
- Rarely, where lists and `:::` blocks are nested, a block ends too early and some text loses its language ([Fieldworks-Markdown#155](https://github.com/johnml1135/Fieldworks-Markdown/issues/155), [#144](https://github.com/johnml1135/Fieldworks-Markdown/issues/144)).

## 0.6.0 (Preview)

**Before you update:** some Markdown files are now read differently, very long paragraphs and quotes may no longer be checked, and neither may text in a private-use language. Read "Breaking changes" below.

What a writer or a linguist can now do:

- Add a second FieldWorks project beside the first, from the status bar or with **Vern: Add Another FieldWorks Project**, so that each language is checked by its own grammar.
- Fill in an interlinear gloss or morpheme from your FieldWorks dictionary in FieldWorks Markdown's Rich Text Editor (**Pick gloss**, **Pick morpheme**).
- Have Markdown words checked in the language the file gives them, also in nested spans, quoted blocks and footnotes.
- Trust that Search and Build a Word show the project you have open now, and that Words and the Root finder keep up when you add or remove one.
- Open a word list that PanGloss refused from the status bar or with **Vern: Open Refused File**.

FieldWorks Markdown is a separate, optional extension: Vern does not install it, and works without it.

### Breaking changes

No command, view or setting is renamed or removed. Three things read differently:

- **Private-use languages.** Text marked only `qaa`, `mis` or `und` is no longer checked with the grammar of a language such as `qaa-x-abc`, and two names such as `qaa-x-abc` and `qaa-x-def` are now two languages. The status bar says there is no grammar for the text, or that some text was skipped. **To do:** mark the text with the full code of the language, as FieldWorks shows it ([#646](https://github.com/johnml1135/vern/issues/646)).
- **Markdown files.** Vern now reads `.md`, `.markdown`, `.fw.md` and `.fwmd` files with FieldWorks Markdown's own parser, whether or not that extension is installed.
  - In a `.fw.md`, `.fwmd` or `fwmd: 1` file, a line holding only `{lang=fr}` now gives the block **below** it that language. **To do:** if you wrote such a line after the text it was meant for (under a paragraph, list or table), move it above that text.
  - In the same files, `{lang=fr}` after a space at the end of a paragraph or list item is hidden and marks nothing, as before it marked nothing; written with no space, it marks only the word or emphasis it touches. **To do:** write `[text]{lang=fr}`.
  - Text struck out with `~~` is checked without the `~~`, and footnotes are checked where they are written, so footnote labels are no longer words.
  - In `.fw.md`, `.fwmd` and `fwmd: 1` files, a badly formed attribute such as `[x]{lang=q q}` is no longer read as a language; it is checked as text, braces included.
- **Very long paragraphs and quotes.** A paragraph or quote, or in a `.fw.md`, `.fwmd` or `fwmd: 1` file a list with a `{...}` line, is now read as one part; 0.5.0 read it in pieces. Over 128 KB it is not checked: Vern says "This part is too long to check" and offers **Check anyway**. **To do:** break a long paragraph or quote with empty lines, or choose **Check anyway** ([#616](https://github.com/johnml1135/vern/issues/616)).

## Details of the 0.6.0 changes

### Projects

- **Vern: Add Another FieldWorks Project** and **Vern: Remove a FieldWorks Project** replace editing `vern.grammarProjects` by hand; the setting still works. The list of **Vern: Pick FieldWorks Project** ends with **Add another project…** while a project is chosen, and Vern says which languages an added project brought ([#607](https://github.com/johnml1135/vern/issues/607), [#611](https://github.com/johnml1135/vern/issues/611), [#612](https://github.com/johnml1135/vern/issues/612)).
- When the spell status says there is no grammar for a language, a click on it now adds a project; 0.5.0 opened the `vern.grammarProjects` setting ([#607](https://github.com/johnml1135/vern/issues/607)).

### Views

- Search and Build a Word now follow the project you pick or close. Old results and choices are cleared, and Build a Word no longer says no project is open while one is ([#644](https://github.com/johnml1135/vern/issues/644), [#639](https://github.com/johnml1135/vern/issues/639)).
- The Root finder no longer carries a tick or a half-typed **Edit** from one project to another ([#654](https://github.com/johnml1135/vern/issues/654)).
- Adding or removing a project now reaches the views: Words reads again, the Root finder reads again when the change touches the language it shows, and Search says when its results lack an added project, with a **Search again** button ([#613](https://github.com/johnml1135/vern/issues/613), [#650](https://github.com/johnml1135/vern/issues/650)).
- The Words view no longer stays on "Checking words..." after you change a PanGloss setting ([#627](https://github.com/johnml1135/vern/issues/627)).

### Spell check

- Markdown is read by FieldWorks Markdown's parser: nested spans, spans holding brackets and a language block inside a quote get their language ([#563](https://github.com/johnml1135/vern/issues/563)).
- A long document is no longer reported as completely checked after its first part.
- A number is said to have a "character" the language does not use, not a "letter".
- The **Vern: Text Policy** picker no longer stays busy until every grammar has loaded ([#601](https://github.com/johnml1135/vern/issues/601)).

### Word lists PanGloss refuses

- Vern warns once while the file stays refused, not again for each new text of it. The status bar's hover has an **Open File** link for each refused file and names the grammars that refused it, and **Vern: Open Refused File** does the same from the keyboard ([#602](https://github.com/johnml1135/vern/issues/602), [#606](https://github.com/johnml1135/vern/issues/606)).
- The Words view keeps the words of the list PanGloss took before, and **Import FieldWorks Added Words** no longer says words were imported when PanGloss did not take them.

### FieldWorks Markdown (optional, installed by you)

- **Pick gloss** fills in the gloss and word class and leaves your morpheme as you wrote it; **Pick morpheme** writes the form too. The sense is recorded in the file, and with FieldWorks Markdown 0.4.0 the list opens on it and reads the project of the example's language ([#549](https://github.com/johnml1135/vern/issues/549), [#617](https://github.com/johnml1135/vern/issues/617)). Pickers need 0.3.0 or later.
- The preview and editor get the fonts and writing directions of every open project, not only the chosen one. When two declare a language differently, the **Vern** output log says which is used ([#567](https://github.com/johnml1135/vern/issues/567), [#608](https://github.com/johnml1135/vern/issues/608)).
- **Use FieldWorks Markdown 0.4.0 or later**, and know its limits. In its Rich Text Editor, Backspace at the start of a quote's first paragraph can delete a link definition in the quote, and retyping a GitHub alert's whole first paragraph turns it into a plain quote ([Fieldworks-Markdown#55](https://github.com/johnml1135/Fieldworks-Markdown/issues/55)); text joined to a code block loses its language ([#79](https://github.com/johnml1135/Fieldworks-Markdown/issues/79)); after a click on a problem in the front matter, typing replaces all of it (fixed in the next FieldWorks Markdown version, [#153](https://github.com/johnml1135/Fieldworks-Markdown/pull/153)). One Undo restores each.

## 0.5.0 (Preview)

**Before you update:** your accepted and ignored words are not carried over, and the Grammar Guide is gone. Read "Breaking changes" below.

What a writer or a linguist can now do:

- Spell check Markdown and USFM files as well as plain text, as soon as VS Code starts, with no Vern view opened first.
- See why a word is not accepted: the Words view gives PanGloss's reason, and each unknown word can be marked fine, ignored or added as a root there.
- Build a word from a root and affixes (the new **Build a Word** view) and see which rule blocks a form.
- Find a morpheme by form, gloss, feature or slot, even with a typo, and search your files for one sense of it. Search does not yet find words built on stems you added in Vern ([#592](https://github.com/johnml1135/vern/issues/592)).
- Say what counts as a word, such as whether numbers, web addresses or #hashtags are checked (**Vern: Text Policy**).
- Open a FieldWorks backup (`.fwbackup`) or browse for a project, and close the project when you are done.
- Be told when the grammar has changed in FieldWorks, and reload it with one click.

### Breaking changes

- **Accepted and ignored words.** 0.4.0 kept them in `.pangloss/words.<language>.txt` and `.pangloss/ignore.<language>.txt`. 0.5.0 does not read or convert these files, so those words are marked again; Vern says so once for each folder that has them, with a button that opens these steps. The files are not deleted. To keep your words, let Vern make the new file, so that its format and language are right:

  1. In your text, on a marked word from your old `words` file, open Quick Fix (Ctrl+.) and choose **This word is fine**. Vern creates `.pangloss/word-lists.<language>.toml` in the first folder of your workspace.
  2. Open that file.
  3. Add the other words from the old `words` file inside the brackets of `accepted`, and the words from the old `ignore` file inside the brackets of `ignored`. Put each word in double quotes with a comma after it. A new file has `ignored = []`; write it over several lines to add words:

     ```toml
     accepted = [
       "the word Vern put there",
       "another word",
     ]
     ignored = [
       "a word from the ignore file",
     ]
     ```

     Leave the `format` and `language` lines as they are.
  4. Save the file.

  Do not copy lines that start with `#`, or a word that is already in the other list. In a word, write a double quote as `\"` and a backslash as `\\`. An entry cannot hold a space. If PanGloss does not take the file, Vern shows its reason, with a button that opens the file.

  If you have only an `ignore` file, do step 1 on one of its words, then move that word from `accepted` to `ignored`. Words from `words.default.txt` and `ignore.default.txt` go in the file of your project's default vernacular language. When Vern next adds a word it sorts the file and drops any comments. Words that came from **Vern: Import FieldWorks Added Words** can be imported again with the same command. An old entry made of the two halves of a word joined by a typographic hyphen (U+2010 or U+2011) no longer matches, because such a word is now one word.
- **The Grammar Guide is removed**: its view, preview, live editor, checks and working copies; the commands **Open Guide Section**, **Start Guide working copy from this section**, **New Guide working copy**, **Open Guide Preview to the Side**, **Run Guide Checks and Queries**, **Insert Link to a Project Item**, **Open Guide in the live editor** and **Reopen Guide as text** (`vern.guide.*`, `vern.fwmd.*`); the setting `vern.guide.workingCopyFolder`; and the `fwmd` language. Your `*.fw.md` files are not touched. Unless another extension takes them, they open as Markdown; they are still spell checked and searched. There is no released replacement yet; if you need the Guide, stay on 0.4.0. A tab left open in the live editor comes back empty after the update: close it and open the file again. An entry in `workbench.editorAssociations` that still says `vern.fwmdLive` does no harm, because the file opens in the text editor; you can remove it.
- **`ws=` marks in `*.fw.md` files are ignored** by spell check and search. Mark a span with `lang=`, `{.v}` or `{.a}` (the last two need `vernacular:` or `analysis:` in the file's front matter). Unmarked text is no longer taken to be in the analysis language.
- **The setting `vern.spell.suggest.timeoutMs` is removed.** Delete it from your settings; PanGloss now sets its own time limits.
- **`vern.pangloss.path`** is read only from your user settings, not from a workspace, and the binary must be PanGloss 0.49.0 or later.
- **More files are spell checked.** The default of `vern.analysis.documentSelector` was plain text and `*.fw.md`; it now includes Markdown (`.md`, `.markdown`), `.fwmd` and USFM (`.usfm`, `.sfm`), so a project's README may get squiggles. Set the selector to narrow it. A selector you set yourself is kept as it is.
- **Keyboards.** Import a Keyman keyboard again if you imported one with 0.4.0. A language with no keyboard of its own is no longer treated as US QWERTY; choose one with `vern.spell.keyboard` if you want typing slips weighed.
- **Add to Word List**, its Quick Fix entry and its command are now called **This word is fine**.

## Details of the 0.5.0 changes

### PanGloss

0.5.0 ships PanGloss v0.49.0 (0.4.0 had v0.39.31). You will notice: spell suggestions weigh typing slips on your keyboard; a word spelled with look-alike letters from another script gets that fix first; and the Root finder and **Add as a new word** name each word class and give example roots, not internal ids.

### Spell check

- Markdown and USFM files are checked, and Vern starts with VS Code. Until you choose a project it does nothing.
- A letter the language does not use is outlined and named in the Problems panel.
- When the search for suggestions takes long, the Quick Fix menu shows what it has and a **Still looking...** entry for the full list. Typing cancels the search.
- A quick fix or hover no longer waits behind a scan of the whole workspace.
- The status bar says how many of the checked words the grammar knew, and no longer reads "100%" for a draft that is mostly unknown.
- Words joined with a typographic hyphen are one word, as with an ordinary hyphen.
- In a USFM file with no line breaks, or after a milestone that is not finished, text is skipped without a message ([#491](https://github.com/johnml1135/vern/issues/491)).
- **Vern: Text Policy** writes `.pangloss/text-policy.<language>.toml`. Numbers are not checked unless you turn that on there.

### Words view, Search and Build a Word

- The Words view shows the reason for a word and the evidence for it, filters by reason, and shows how much of your folder the grammar knows. From a word you can choose **This word is fine**, **Add Root**, **Edit Policy Rule** or **Ignore Word**. The **Unknown** group lists every unrecognized word with its files and lines.
- The Words view follows files changed outside VS Code, and no longer counts Vern's own `.pangloss/` files or `.vscode/` as your text.
- **Find a Morpheme** has Match Case and Whole Word, filters by kind, category and slot, suggests a close spelling, and picks one sense.
- Search is faster on a common suffix, keeps the most frequent words when it reaches its limit, shows morph lines while it runs, says what to type when it finds nothing, and no longer splits a Tamil vowel sign from its letter in a highlight. A cancelled export can still save what it has.
- **Build a Word**: pick a root, add affixes in the order of the grammar's templates, and copy or search for the result.
- Search, its exported file and the Word Report's morpheme section do not include words built on stems you added in Vern, and say so when you have any. Search does not offer those stems to search for. The cause is in PanGloss ([sillsdev/PanGloss#1582](https://github.com/sillsdev/PanGloss/issues/1582); [#592](https://github.com/johnml1135/vern/issues/592)).

### Projects

- **Browse for a project…** and **Open a FieldWorks backup…** are in the project list. A backup is unpacked as a copy and the `.fwbackup` is not changed. **Vern: Remove Unpacked Backups...** deletes old copies, and `vern.backup.maxUnpackedMB` limits their size.
- **Vern: Close FieldWorks Project** stops PanGloss and clears Vern's marks until you choose a project again.
- The status bar says when a project has changed in FieldWorks, including the ones in `vern.grammarProjects`. Nothing reloads until you ask.
- A downloaded sample grammar stays in the project list.

### Large files

- Large Markdown and USFM files, and large files with the language lens on, hold up VS Code much less.

### FieldWorks Markdown

- With FieldWorks Markdown installed, the Markdown preview of a document with `fwmd: 1` front matter uses your project's font and direction for each writing system.
- **Use FieldWorks Markdown 0.3.0 or later.** The Rich Text Editor of 0.2.0, which opens `*.fw.md` files by default, can lose content ([#49](https://github.com/johnml1135/Fieldworks-Markdown/issues/49), [#54](https://github.com/johnml1135/Fieldworks-Markdown/issues/54), [#55](https://github.com/johnml1135/Fieldworks-Markdown/issues/55)). 0.3.0 fixes the first two and most of the third. A few edits still save something other than what you see ([#67](https://github.com/johnml1135/Fieldworks-Markdown/issues/67)), and some, such as dragging text, lose its language ([#79](https://github.com/johnml1135/Fieldworks-Markdown/issues/79)).
- With 0.3.0 or later, Vern's spell check, Quick Fix and analysis work inside that editor. With 0.2.0 you will not see them.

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
