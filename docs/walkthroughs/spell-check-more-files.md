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
- A paragraph, a quote, a footnote, or a list with a `{...}` line in it is one part. Over 128 KB it shows "This part is too long to check". Put a blank line between two stretches of a paragraph (in a quote, end the quote), or choose **Check anyway** from the Quick Fix menu on the notice. A list or table over 512 KB, or over 128 KB with more than 20,000 lines, is also one part; put a heading, with a blank line before it, in the middle of it.

**Check anyway** lasts while you edit that part, also if you split it in two. The notice stays away and the words that are not of your language are underlined, which is how you see the part is being checked. The choice is for that place in that file only, and it is not saved: it ends when VS Code closes the document, which can be some minutes after you close its tab, or when you reload the window. In a very large part (a line over 100,000 characters, or a list over 512 KB) every keystroke checks all of it again, and hovers, suggestions and other extensions can wait a second or so.

To stop, put your cursor anywhere in that part and choose **Stop checking this part** from the Quick Fix menu (`Ctrl+.`). Its underlines go, the "too long" notice with **Check anyway** is back, and a check still running on it is cancelled. Other parts and other files keep their choice. If you split the part after choosing it, stopping in either half stops both; if you joined two chosen parts, stopping stops the whole.

![The cursor in the checked quote and the Quick Fix menu offering Stop checking this part](img/spell-check-stop.png)

![A quote of over 128 KB after Check anyway: a misspelling typed in the middle of it is underlined and the status bar says Spell: on](img/spell-check-anyway.png)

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

## Several files at once

The file in your active editor never waits for another file, and its check starts with the part your cursor is in. A file you can see in another split is checked alongside it, so both get underlines as they go. Files you have open but cannot see, such as the tabs behind, wait until the active file is finished. Click one and it stops waiting. While you keep typing in the active file, the hidden ones go on waiting between your pauses. There is no picture, because the only difference is when underlines appear.

## A large Markdown file

A Markdown file of 56,000 lines used to hold up the editor for a second or more while Vern read it, and used to need about a gigabyte of memory. Vern now reads such a file in pieces cut at blank lines, hands the editor a turn between pieces, and keeps far less in memory.

| 2.5 MB of Tamil words in Markdown | Before | After |
|---|---|---|
| Longest time the editor was held (20-line paragraphs) | 1.2 s | 0.06 s |
| Memory while reading | 389 MB | 191 MB |

A long list, a table, or indented or `{.note}` paragraphs are read in pieces too, at the places FieldWorks Markdown allows, so typing in the middle of one checks the piece you are in (a few thousand characters) and not the whole of it ([#616](https://github.com/johnml1135/vern/issues/616)). One paragraph, a quote, a footnote and a list with a `{...}` line in it are still read as one part. The integration suite checks a 200 KB list, types in its middle, and checks a 56,000-line Markdown file end to end.

![A 200 KB list with a misspelling typed in its middle, underlined](img/spell-long-list.light.png)

![The same in the dark theme](img/spell-long-list.dark.png)

## Who this is for

### Writer

Mwajuma-style: a draft in Markdown, 500 to 5,000 words. Her `.md` file is checked like her text files, and her headings, links and code are left alone; footnotes are checked where she wrote them. A draft that is one long list or indented text is checked as she types, a piece at a time. Works. A draft of more than 128 KB that is one unbroken run of lines or one quote is not checked until she says "Check anyway", once; she can go on writing in it with the underlines kept, and if typing gets slow she chooses "Stop checking this part". With several chapters open, the one she is writing in is checked first and the one she has beside it is not held up.

### Translator

A book as USFM, 27 to 66 files: each file is checked as she opens it; the Words view lists every unrecognized word of the whole folder ([Every unrecognized word of a folder](folder-unknown-words.md)). With many books open, the source text beside her draft is checked alongside it, and the tabs behind follow. Works.

### Linguist

Markdown notes: checked in the language the file declares, or the project's default for unmarked text; in `.fw.md` a nested span, a footnote and a language block in a quote each get their own language. XML, JSON and code are not checked unless she adds them to the setting. Works. A word list written as one table or list is checked as she types, a piece at a time, up to 512 KB (128 KB if it has more than 20,000 lines); over that it is not checked without "Check anyway". With it on, a list of 512 KB or more is checked whole at each keystroke, which is slow ([#616](https://github.com/johnml1135/vern/issues/616)); **Stop checking this part** turns it off again. Notes beside a long word list are checked without waiting for the list.

### Academic

A long paper in Markdown (50,000 words): the editor stays free while Vern reads it, and a long list or table in an appendix is read in pieces. Works. A quotation or one unbroken paragraph over 128 KB says it is too long instead of being checked. A tab behind the paper gets its underlines only when the paper is finished, which for a very long one is a wait; clicking the tab ends it.
