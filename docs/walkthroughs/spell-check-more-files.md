# Spell check Markdown, USFM and other files

You write in Markdown or keep a book as USFM and want Vern to underline the words that are not words of your language, the way it does in a plain text file. By the end you have seen the same misspelling marked in a `.md` file and a `.usfm` file, and know which files Vern reads.

The pictures use the public Tamil sample grammar (`tam-v0.1.0`) and the three-line passage of [Spell check a Tamil file](spell-check-tamil.md), saved as `stories/story.md` and `stories/story.usfm` in the integration test workspace. No private data is in them.

## Before you start

- Open the folder with your files in VS Code, and a project as in the Tamil walkthrough (`Vern: Download Sample Grammar…`, then `Vern: Pick FieldWorks Project`).
- Spell check is on by default. Nothing else to set: Vern checks every kind of file that Words and Search already read.

## Which files

Plain text (`.txt`), Markdown (`.md`, `.markdown`, `.fw.md`) and USFM (`.usfm`, `.sfm`). Words and Search also read XML, JSON and the comments and strings of code, but Spell leaves those alone: an English `README` in a Tamil project, or JSON and code, would be a wall of squiggles. The list is one table in the code, so Words, Search and Spell cannot drift apart; a test fails if they do. To check more kinds, add them to `vern.analysis.documentSelector`.

## 1. Open a Markdown file

![A Markdown file: the heading, the three-line passage, a link and a code span, one word underlined](img/spell-markdown.light.png)

**What you should see**

- The status bar says **Spell: on** and one word is underlined: the misspelling. The `#` of the heading, the link's address `notes.md`, the code span and the `\*` are not checked, and the underline sits on the word itself in your file.
- The same Quick Fix menu and hover as in a text file.

![The same in the dark theme](img/spell-markdown.dark.png)

## 2. Open a USFM file

![The same passage as USFM: the markers `\id`, `\c`, `\p` and `\v` are quiet, one word underlined](img/spell-usfm.light.png)

**What you should see**

- The same word underlined, and no marker (`\v 2`) marked as a word.

![The same in the dark theme](img/spell-usfm.dark.png)

**If it does not work**

- The status bar says **Spell: off** and "Vern does not check <kind> documents": the file kind is not in `vern.analysis.documentSelector` (you changed it, or it is a kind Vern does not read). Click the status item to open the setting.
- A Markdown file with no language mark and no grammar for it: the status says how many words were skipped and why.

## A large Markdown file

A Markdown file of 56,000 lines used to hold up the editor for a second or more while Vern read it, and used to need about a gigabyte of memory. Vern now reads such a file in pieces cut at blank lines, hands the editor a turn between pieces, and keeps far less in memory.

| 2.5 MB of Tamil words in Markdown | Before | After |
|---|---|---|
| Longest time the editor was held (20-line paragraphs) | 1.2 s | 0.06 s |
| Memory while reading | 389 MB | 191 MB |
| One paragraph of 56,000 lines (no blank line to cut at) | 1.6 s, 457 MB | 0.9 s, 286 MB |

A text with no blank line at all is still one piece; split it into paragraphs to get the short turns. The integration suite checks a 56,000-line Markdown file end to end (14.5 s on a CI runner; the longest time the editor was held there was 361 ms, and the suite fails above 1.5 s).

## Who this is for

### Writer

Mwajuma-style: a draft in Markdown, 500 to 5,000 words. Before, her `.md` file was not checked at all and the status bar said Spell: off for "markdown" documents; now it is checked like her text files, and her headings, links and code are left alone. Works.

### Translator

A book as USFM, 27 to 66 files: each file is checked as she opens it; the Words view lists every unrecognized word of the whole folder ([Every unrecognized word of a folder](folder-unknown-words.md)). Works.

### Linguist

Markdown notes: checked in the language the file declares, or the project's default for unmarked text. XML, JSON and code are not checked unless she adds them to the setting. Works. The markup of a language-tagged Guide is explained in [Work in a Guide](working-in-a-guide.md).

### Academic

A long paper in Markdown (50,000 words): the editor stays free while Vern reads it. A paper with no blank lines at all is read in one piece (0.9 s for 2.5 MB). No gap filed.
