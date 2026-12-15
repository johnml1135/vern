# Pick a link or a word's morphemes in the live Guide editor, without typing markup

For: the Translator and the Writer who keep notes in a Grammar Guide (`*.fw.md`) and read it in the live editor, and the Linguist who builds the Guide. Epic #263, issue #274; the editor itself is [the live editor](live-guide-editor.md). The pictures use the public tam sample project and its own 1,650-line Guide.

## Before you start

- A FieldWorks project is open (**Vern: Pick project**), so the pickers have something to list. The morpheme picker also needs the engine (PanGloss), which starts the first time you ask.
- The Guide is open in the live editor (**Reopen Editor With… > Vern: Live Guide editor (preview)**). The three buttons **Link…**, **Morphemes…** and **Gloss…** sit in a bar above the page, each with its key drawn on it: Ctrl+K Ctrl+Shift+H, Ctrl+K Ctrl+Shift+M and Ctrl+K Ctrl+Shift+E (Cmd instead of Ctrl on a Mac): press Ctrl+K, then Ctrl+Shift with the letter. These are VS Code keybindings for the live editor, so you can change them in Keyboard Shortcuts; they use no Alt, because Ctrl+Alt is AltGr on Windows and types letters on many layouts. The same three are in the Command Palette as **Vern: Link to a Guide section, text or entry**, **Vern: Pick the morphemes of a word** and **Vern: Pick the gloss of a morpheme** while a Guide is open in the live editor. A fourth button, **Insert picture…** (Ctrl+K Ctrl+Shift+P), is described in [lists, pictures and styled paragraphs](live-structure.md). A line beside the buttons says what the keys do where the caret is: in a gloss that has only `\tx`, "Press Ctrl+K Ctrl+Shift+M to pick the morphemes of <word>"; on a morpheme of `\mb` or `\ge`, "Ctrl+K Ctrl+Shift+E picks another gloss for this morpheme"; with words selected in a paragraph, "Press Ctrl+K Ctrl+Shift+H to link the selected words".

![The toolbar with the keys on the buttons and the hint for the word under the caret](img/live-pick-hint.light.png)

## 1. Pick the morphemes and glosses of a word

Click an interlinear gloss so its lines show. Put the caret on the word in the `\tx` line (or on the word in `\mb`, `\ge` or `\ps`), then choose **Morphemes…**.

![The list of analyses of the word, each drawn as FLEx's rows](img/live-pick-morphemes.light.png)

**What you should see**

- A list headed "Morphemes and glosses of <word>", one entry per analysis (A1, A2, ...; every analysis the engine found, the list scrolls), and a line under it with the count ("12 analyses. Scroll for the others."), each with its Morphemes, Lex. Entries, Lex. Gloss and Lex. Gram. Info. rows, as in the hover.
- Arrow keys and Enter, or a click, choose one. The word's place in `\mb`, `\ge` and `\ps` is replaced by that analysis, other words stay as they were. A gloss that had only `\tx` gets `\mb` and `\ge` lines; the other words are filled with the word itself and `?` so the gloss stays aligned.

**If it does not work**

- "Put the caret on a \tx, \mb, \ge or \ps line of an interlinear gloss": the caret is somewhere else. The note shows next to the buttons.
- "\mb has 3 words and \tx has 2": the gloss was already out of line. Fix it first (the Problems panel names the line); the picker does not guess.
- "<word> has no analysis to pick": the grammar does not parse it. Nothing is changed.

## 2. Pick one morpheme's gloss from the entry's other senses

When `\mb` and `\ge` are already filled and only one morpheme's gloss is wrong, put the caret on that morpheme in the `\mb` or `\ge` line and choose **Gloss…**.

![The senses of the entries spelled like the morpheme, with the gloss each would write](img/live-pick-gloss.light.png)

**What you should see**

- A list headed "Gloss of <form> (now <gloss>)", one row for each gloss of each entry in the project whose form (lexeme form, citation form or an allomorph, without `-` and `=`) is the morpheme's form, with the entry's headword and its parts of speech, and a line with the count ("3 senses of entries spelled வா."). When an entry has the same gloss for a noun sense, a verb sense and a pronoun sense, it is one row with `n, v, pro` beside it (#384), because the page would write the same word for each; the definitions of those senses are listed under the row.

![The gloss GEN once for the entry, with its parts of speech](img/live-pick-gloss-merged.light.png)
- Enter or a click writes that sense's gloss for that one morpheme in `\ge`. The other morphemes of the word, the joiners (`-`, `=`) and every other line stay as they were. A gloss with a space or a `-` in it is written with `.` in their place, so the word does not split.

**If it does not work**

- "This gloss has no \mb and \ge line yet": use **Morphemes…** first.
- "Put the caret on a morpheme in the \mb or \ge line": the caret is on `\tx` or `\ps`.
- "The word has 2 morphemes in \mb and 1 in \ge. Align them first": the two lines disagree; the picker does not guess which morpheme you mean.
- "No entry in the project has the form <form>": nothing to offer; type the gloss.

## 3. Link to a Guide section, text or lexicon entry

Put the caret where the link goes (or select the words that should be the link, or put it inside an existing link to change it) and choose **Link…**. Type a few letters.

![The link picker listing lexicon entries](img/live-pick-link.light.png)

**What you should see**

- The first 50 matching Guide sections, texts and entries, with what each is. Enter or a click inserts the link as FieldWorks Markdown; with the caret on the link the page shows it as a link, and the file holds the same text the text editor would.
- With words selected on one line, the link's text is those words (without the spaces at their ends) and the target is the item you chose: select "old road", choose the entry, and the page reads `The old road to town.` with "old road" as the link. With no selection, the text is the entry's name.
- With the caret inside a link, choosing another item replaces that link. If you gave the link your own words (`[my road](...)`), your words stay and only the target changes (#385). If its text was only the old entry's name, the new link takes the new entry's name, because the old name would be wrong for the new target.
- With words selected over two lines, the picker does not open. Pressing the key or the button makes the note beside the buttons say (once) "A link's words must be on one line. Select words on one line, or put the caret where the link goes." and nothing in the text changes: a link's text is one line, and replacing two lines with an entry's name would lose your words.

![Two lines selected: the Link button says why it did nothing](img/live-pick-link-two-lines.light.png)

![The link in the paragraph, then changed to another entry](img/live-pick-result.light.png)

**If it does not work**

- "Nothing in the project matches. Is a FieldWorks project open?": open one, or type fewer letters.
- "This file cannot be edited here now": VS Code refused edits to the file; use the text editor.

The dark theme looks the same with the theme colours: [dark hint](img/live-pick-hint.dark.png), [dark morphemes](img/live-pick-morphemes.dark.png), [dark gloss](img/live-pick-gloss.dark.png), [dark link](img/live-pick-link.dark.png), [dark result](img/live-pick-result.dark.png).

## What is not here yet

List bullets drawn as bullets, pictures drawn as images and `custom-style` divs without fences are the later slices of #263. Typing in the picker never writes the FieldWorks project: it only reads the project index and the engine's answers.

## Persona notes

**The Translator** (Mwajuma-style, a Guide beside her draft of a few hundred lines) is at the keyboard. The walkthrough works for her for links, and for morphemes when the project is open: one button, a list, Enter; the keys are on the buttons and the line beside them names the one that fits where she is (#374). Remaining gap: the bar still exists only in the opt-in live editor, so a Translator who never switches to it never sees it (#265, the default).
**The Linguist** (Ana, the 1,650-line tam Guide, 2,900 entries) is the user the integration test plays: a link to the root `செல்`, the analysis of `சென்றான்` picked, a link over selected words and two morphemes' glosses picked from the senses of `வா` and `ன்` in a real VS Code window, each with a whole-document equality check. The picker lists every analysis with the count (#375) and one morpheme's other senses (#372). A gloss that an entry writes for several parts of speech is one row (#384).
**The Writer** does not edit interlinear glosses, but links in notes work the same way, and her selected words are the link's text (#373). Changing a link keeps her words (#385); selecting two lines is refused with a message.
**The Academic** (Dr Rao, who quotes Guide examples next to her counts) uses the gloss picker to write the lexicon's own gloss for a morpheme, so an example and the Words and Search results name the morpheme the same way. Gap, decided in #396: the Guide keeps the gloss and not which sense it came from, because fwmd has no place for a sense reference on a gloss tier. A gloss tier line is text only, and the one reference construct is a paragraph link with `guid=`. The proposal for the fwmd spec is in #396; until it exists she quotes the entry and sense by hand.
