# Spell check Markdown, USFM and other files

You write in Markdown or keep a book as USFM and want Vern to underline the words that are not words of your language, the way it does in a plain text file. By the end you have seen the same misspelling marked in a `.md` file and a `.usfm` file, and know which files Vern reads.

The pictures use the public Tamil sample grammar (`tam-v0.1.0`) and the three-line passage of [Spell check a Tamil file](spell-check-tamil.md), saved as `stories/story.md` and `stories/story.usfm` in the integration test workspace. No private data is in them.

## Before you start

- Open the folder with your files in VS Code, and a project as in the Tamil walkthrough (`Vern: Download Sample Grammar…`, then `Vern: Pick FieldWorks Project`).
- Spell check is on by default. Nothing else to set: Vern checks every kind of file that Words and Search already read.

## Which files

Plain text (`.txt`), Markdown (`.md`, `.markdown`, `.fw.md`, `.fwmd`) and USFM (`.usfm`, `.sfm`). Words and Search also read XML, JSON and the comments and strings of code, but Spell leaves those alone: an English `README` in a Tamil project, or JSON and code, would be a wall of squiggles. The list is one table in the code, so Words, Search and Spell cannot drift apart; a test fails if they do. To check more kinds, add them to `vern.analysis.documentSelector`.

## 1. Open a Markdown file

![A Markdown file: the heading, the three-line passage, a link and a code span, one word underlined](img/spell-markdown.light.png)

**What you should see**

- The status bar says **Spell: on** and one word is underlined: the misspelling. The `#` of the heading, the link's address `notes.md`, the code span and the `\*` are not checked, and the underline sits on the word itself in your file.
- The same Quick Fix menu and hover as in a text file.

![The same in the dark theme](img/spell-markdown.dark.png)

## The language of each part of a FieldWorks Markdown file

A `.fw.md` or `.fwmd` file, or any Markdown file whose front matter says `fwmd: 1`, says which language its words are in. Vern reads it with FieldWorks Markdown's own reader, so a word is checked in the language the file gives it wherever it is written: in a span inside another span, in a footnote, or in a language block inside a quote.

```markdown
[[an English aside]{lang=en} WORD]{lang=ta} after a span inside a span.

A sentence with a footnote.[^1]

[^1]: The footnote quotes [WORD]{.v}.

> ::: {lang=ta}
> WORD
> :::
```

![The same misspelled Tamil word marked inside a nested span, in a footnote and in a quoted language block](img/fwmd-reading.light.png)

**What you should see**

- The misspelled Tamil word is underlined in all three places. The English words are not.
- A word ends where the language changes: in `[word]{.v}'s` the `'s` is not part of the Tamil word.

**If it does not work**

- A span whose attributes are written wrong, such as `{lang=q q}`, is ordinary text and gets no language.
- `.v` and `.a` give a language only in a file whose front matter says `fwmd: 1` and names `vernacular` or `analysis`.
- A long list, quote, table, indented text or run of lines that Vern cannot divide, over 128 KB, shows "This part is too long to check". Put a heading, with a blank line before it, between two stretches of it, or choose to check it anyway. The choice is forgotten when you next edit that part ([#629](https://github.com/johnml1135/vern/issues/629)). A blank line is enough between ordinary paragraphs, but not inside a list or indented text.

In the dark theme:

![The three marks, dark](img/fwmd-reading.dark.png)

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

Since Vern reads Markdown with FieldWorks Markdown's reader, a long list, quote, table, indented text or unbroken run of lines is no longer cut into pieces. It is read and checked as one part, so typing in it checks all of it again, and over 128 KB it shows "This part is too long to check" and a way to check it anyway ([#616](https://github.com/johnml1135/vern/issues/616)). The integration suite checks a 56,000-line Markdown file end to end (14.5 s on a CI runner; the longest time the editor was held there was 361 ms, and the suite fails above 1.5 s).

## Who this is for

### Writer

Mwajuma-style: a draft in Markdown, 500 to 5,000 words. Her `.md` file is checked like her text files, and her headings, links and code are left alone; footnotes are checked where she wrote them. Works. A draft of more than 128 KB that is one list, one indented text or one unbroken run of lines is not checked until she says "check anyway" ([#616](https://github.com/johnml1135/vern/issues/616)), and she has to say it again after the next edit ([#629](https://github.com/johnml1135/vern/issues/629)).

### Translator

A book as USFM, 27 to 66 files: each file is checked as she opens it; the Words view lists every unrecognized word of the whole folder ([Every unrecognized word of a folder](folder-unknown-words.md)). Works.

### Linguist

Markdown notes: checked in the language the file declares, or the project's default for unmarked text; in `.fw.md` a nested span, a footnote and a language block in a quote each get their own language. XML, JSON and code are not checked unless she adds them to the setting. Works. A word list written as one table or list is checked up to 128 KB, all of it again at each keystroke ([#616](https://github.com/johnml1135/vern/issues/616)); over that it is not checked without "check anyway" ([#629](https://github.com/johnml1135/vern/issues/629)).

### Academic

A long paper in Markdown (50,000 words): the editor stays free while Vern reads it. A list or appendix in it over 128 KB that cannot be divided says so instead of being checked ([#616](https://github.com/johnml1135/vern/issues/616)).
