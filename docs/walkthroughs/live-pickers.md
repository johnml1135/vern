# Pick a link or a word's morphemes in the live Guide editor, without typing markup

For: the Translator and the Writer who keep notes in a Grammar Guide (`*.fw.md`) and read it in the live editor, and the Linguist who builds the Guide. Epic #263, issue #274; the editor itself is [the live editor](live-guide-editor.md). The pictures use the public tam sample project and its own 1,650-line Guide.

## Before you start

- A FieldWorks project is open (**Vern: Pick project**), so the pickers have something to list. The morpheme picker also needs the engine (PanGloss), which starts the first time you ask.
- The Guide is open in the live editor (**Reopen Editor With… > Vern: Live Guide editor (preview)**). The two buttons **Link…** and **Morphemes…** sit in a bar above the page; the keys are Ctrl+Alt+L and Ctrl+Alt+M (Cmd+Alt on a Mac).

## 1. Pick the morphemes and glosses of a word

Click an interlinear gloss so its lines show. Put the caret on the word in the `\tx` line (or on the word in `\mb`, `\ge` or `\ps`), then choose **Morphemes…**.

![The list of analyses of the word, each drawn as FLEx's rows](img/live-pick-morphemes.light.png)

**What you should see**

- A list headed "Morphemes and glosses of <word>", one entry per analysis (A1, A2, ...), each with its Morphemes, Lex. Entries, Lex. Gloss and Lex. Gram. Info. rows, as in the hover.
- Arrow keys and Enter, or a click, choose one. The word's place in `\mb`, `\ge` and `\ps` is replaced by that analysis, other words stay as they were. A gloss that had only `\tx` gets `\mb` and `\ge` lines; the other words are filled with the word itself and `?` so the gloss stays aligned.

**If it does not work**

- "Put the caret on a \tx, \mb, \ge or \ps line of an interlinear gloss": the caret is somewhere else. The note shows next to the buttons.
- "\mb has 3 words and \tx has 2": the gloss was already out of line. Fix it first (the Problems panel names the line); the picker does not guess.
- "<word> has no analysis to pick": the grammar does not parse it. Nothing is changed.

## 2. Link to a Guide section, text or lexicon entry

Put the caret where the link goes (or select the words to replace, or put it inside an existing link to change it) and choose **Link…**. Type a few letters.

![The link picker listing lexicon entries](img/live-pick-link.light.png)

**What you should see**

- The first 50 matching Guide sections, texts and entries, with what each is. Enter or a click inserts the link as FieldWorks Markdown; with the caret on the link the page shows it as a link, and the file holds the same text the text editor would.
- With the caret inside a link, choosing another item replaces that link.

![The link in the paragraph, then changed to another entry](img/live-pick-result.light.png)

**If it does not work**

- "Nothing in the project matches. Is a FieldWorks project open?": open one, or type fewer letters.
- "This file cannot be edited here now": VS Code refused edits to the file; use the text editor.

The dark theme looks the same with the theme colours: [dark morphemes](img/live-pick-morphemes.dark.png), [dark link](img/live-pick-link.dark.png), [dark result](img/live-pick-result.dark.png).

## What is not here yet

List bullets drawn as bullets, pictures drawn as images and `custom-style` divs without fences are the later slices of #263. Typing in the picker never writes the FieldWorks project: it only reads the project index and the engine's answers.

## Persona notes

**The Translator** (Mwajuma-style, a Guide beside her draft of a few hundred lines) is at the keyboard. The walkthrough works for her for links, and for morphemes when the project is open: one button, a list, Enter. Gap: the two buttons are hidden behind "Reopen With…" because the live editor is opt-in (#265); the bar has no help text beyond the tooltips.
**The Linguist** (Ana, the 1,650-line tam Guide, 2,900 entries) is the user the integration test plays: a link to the root `செல்` and the analysis of `சென்றான்` picked in a real VS Code window. Gaps: the picker lists analyses of the word alone (no pick of a single morpheme's gloss from the lexicon's other senses), and a word with many analyses shows the first eight.
**The Writer** does not edit interlinear glosses, but links in notes work the same way. Gap: a link's text is the entry's name, not the words she selected.
**The Academic** does not edit a Guide in the live editor, so is not touched.
