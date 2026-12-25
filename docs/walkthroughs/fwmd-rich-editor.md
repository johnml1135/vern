# Check words in FieldWorks Markdown's Rich Text Editor

For someone who reads a `*.fw.md` file in FieldWorks Markdown's Rich Text Editor. At the end, Vern marks the words there, shows the analysis of the word at the cursor, and offers its fixes. The pictures use the public Tamil sample grammar and made-up words.

> **Before you edit:** use FieldWorks Markdown 0.5.1 or later. Its Rich Text Editor saves a block you edit in one standard style, so a wrapped paragraph becomes one line: read [what changes in your file](fwmd-writing-systems.md#3-look-at-the-page).

To fill in an example's glosses from your dictionary there, see [Pick a gloss or a morpheme from your dictionary](fwmd-pickers.md).

## Before you start

- You need FieldWorks Markdown **0.5.1 or later**, which installing Vern brings with it.
- Choose your project with **Vern: Pick FieldWorks Project**.
- Say which language your words are in. In a `*.fw.md` file, text with no language is not checked. For example `[அவன் செல்வா]{lang=ta}`.

## 1. Open the file and read the marks

Open the file. A word the grammar cannot read has a squiggle, and the status bar counts them. Vern checks what is on your screen first.

![The Rich Text Editor with squiggles and Vern's status items; a word just typed is not marked yet](img/fwmd-rich-typing.png)

**What you should see**

- Squiggles on the words, and in the status bar the language and the number of words not recognized.
- A word you are still typing is not marked until the cursor leaves it.

**If it does not work**

- **Spell: off: no language set**: no text in the file declares a language.
- No squiggles at all: check the FieldWorks Markdown version, or open the file as plain text.

## 2. See the analysis of a word

Right-click a word and choose **Vern: Show Analysis**. The panel then follows your cursor.

![The right-click menu with Vern: Show Analysis](img/fwmd-rich-context-menu.png)

![The analysis panel beside the Rich Text Editor](img/fwmd-rich-analysis.light.png)

**What you should see**

- The morphemes and glosses of the word at the cursor.
- When you select words or analyze the whole `*.fw.md` file, text with no language marked is skipped and the panel says how many words were skipped. If you select only words with no language marked, Vern shows a message with that count instead of saying there are no vernacular words there.

![The Analysis panel noting 3 words with no language marked were skipped alongside the analyzed Tamil word](img/analysis-skipped-no-lang.light.png)

![The same in the dark theme](img/analysis-skipped-no-lang.dark.png)

**If it does not work**

- The menu has no Vern item: no project is chosen.

## 3. Fix a word

A fix edits the file, so try this on a copy first.

Put the cursor in a marked word and press **Ctrl+.**, or use **Vern: Next Misspelling** to reach the next one.

![The Quick Fix menu in the Rich Text Editor](img/fwmd-rich-suggestion.png)

**What you should see**

- The same fixes as in a plain-text file. A word with bold or italic inside it can have fewer (below).
- Choosing a place in the **Words** view or in Search selects it in the Rich Text Editor when it is open there.

**If it does not work**

- If suggestions are still being looked for, Vern tells you when they are ready: press **Ctrl+.** on the word again.

## A letter saved as a code, or bold inside a word

Next to bold or italic, the Rich Text Editor can save a letter as a code such as `&#2960;` (that is `ஐ`). The text still reads and displays the same, and Vern checks the right word and offers its fixes. Where the bold, italic or strikethrough beside it needs it, a fix writes the new letter as a code too, for example `&#2962;`. This picture is of the plain-text editor:

![The quick fix on a word whose first letter is saved as a code](img/fwmd-coded-quickfix.png)

A word with bold, italic or strikethrough that starts or ends inside it gets its fixes too. A fix changes only the letters that differ, so the bold covers the same letters afterwards. Here the first two letters are bold and each fix changes only what comes after them:

![The quick fix on a word whose first letters are bold](img/fwmd-partly-bold-quickfix.png)

Some suggestions are left out, because Vern cannot tell which side of the bold a letter belongs on: a letter added where bold starts or ends, letters changed on both sides, or one of two equal letters removed across the bold. If none is left, the menu says **Fix to... (not offered here: change this word by hand)**. Fix All and Fix Look-alike Letters skip such a word. A word with a link, code or other markup inside it gets no fix at all.

Such a word, or a coded one, in a very long paragraph (over 16,000 characters) gets no fix. Another program that reads the file as plain text will not find the word.

## What is missing here

With FieldWorks Markdown 0.8.0 or later, the coloured language underlines and the box round a look-alike letter are drawn in the Rich Text Editor too ([#578](https://github.com/johnml1135/vern/issues/578)). Older installs show them only in the plain-text editor.

## In the dark theme

![The analysis panel beside the Rich Text Editor, dark](img/fwmd-rich-analysis.dark.png)

## Who this is for

### Writer
You need FieldWorks Markdown, 0.5.1 or later, which installing Vern brings with it. Mark your language or nothing is checked. Do not type your only copy here.

### Linguist
The analysis follows the cursor as in a text file. With FieldWorks Markdown 0.8.0 or later, language underlines and look-alike letter boxes are drawn here too ([#578](https://github.com/johnml1135/vern/issues/578)). Beside bold, some suggestions can be missing from the menu without a line saying so ([#693](https://github.com/johnml1135/vern/issues/693)).

### Translator
This covers Markdown files only, not your USFM books.

### Academic
Words and Search open their places here. Nothing about what they count changes.
