# Writing in the live Guide editor

For: the Linguist and the Translator, who keep a Grammar Guide as a `*.fw.md` file and would rather read it than its markup.
Status: Preview, opt-in. The text editor stays the default for `*.fw.md`. Epic #237.
Files used below are the public test Guides in `packages/fwmd/test/guides/` (`mixed-scripts.fw.md`, `phonology.fw.md`).

## What you get

A Guide open in the live editor reads like a page. Headings are headings, `**book**` is bold, vernacular text is in its
own colour and font, an interlinear example is a small aligned table, and a `motif-query` block is a card with its live
result. The markup comes back on the line your caret is on, dimmed, and goes again when you leave. It is one document:
the text editor, Git, the Problems panel and Save all see the same file.

## Steps

### 1. Open a Guide in the live editor

Open `mixed-scripts.fw.md`, then pick **Reopen Editor With…** (the arrow in the editor title bar, or
`View: Reopen Editor With…`) and choose **Vern: Live Guide editor (preview)**. Or run `Vern: Open Guide in the live
editor (preview)`.

Before, the same file in the plain text editor, where every bracket and `{.v}` shows:

| Light | Dark |
|---|---|
| ![The same Guide in the text editor: raw markup on every line](img/live-guide-mixed-scripts-text-light.png) | ![The same in a dark theme](img/live-guide-mixed-scripts-text-dark.png) |

After, in the live editor, you see the page, not the markup:

| Light | Dark |
|---|---|
| ![The Guide read as a page: file properties card, heading, vernacular word in green, Arabic span, an Arabic block drawn right to left, interlinear](img/live-guide-mixed-scripts-light.png) | ![The same page in a dark theme](img/live-guide-mixed-scripts-dark.png) |

The file's front matter is a small "File properties" card. The vernacular word *kitabu* is green (your
`vern.vernacular.color`). The Arabic words sit right-to-left in their own run, and the numerals and English around them
stay where you wrote them.

If the file names its writing systems in the front matter (`writing-systems:`, one entry per language tag, with a `font`), that font is used for the
text of that language. If it names none, the open project's are used; if there is no project, the editor font is used and
nothing breaks. If a named font is not installed on your machine, the text falls back to the editor font.

### 2. Click into a line to edit it

Click in the paragraph "The word … is borrowed as kitabu". That line, and only that line, shows its markup again, dimmed:

| Light | Dark |
|---|---|
| ![The caret in the second paragraph: its [ ]{lang=ar} markup shown, the other lines still rendered](img/live-guide-caret-on-line-light.png) | ![The same in a dark theme](img/live-guide-caret-on-line-dark.png) |

Type as you would in the text editor. The tab gets the dirty dot; **Ctrl+S** saves the file; **Ctrl+Z** and
**Ctrl+Shift+Z** undo and redo (they are VS Code's own undo, so they also undo what the text editor beside it did);
**Ctrl+F** opens the editor's find box, and a match inside hidden markup shows its source.

If you click and the caret lands on the wrong line, that is a bug: please file it with the file open (it was one, fixed
in this change, for lines below a card).

### 3. Interlinear examples and tables

Move the caret into an interlinear block (`::: {.interlinear}`) to edit its four lines as text; move out and it is drawn
as the aligned example the Guide preview shows.

| Light | Dark |
|---|---|
| ![An interlinear example drawn as aligned words, glosses and a free translation](img/live-guide-interlinear-light.png) | ![The same in a dark theme](img/live-guide-interlinear-dark.png) |

### 4. With a project open: a real query result, the analysis on hover, and quick fixes

The next three pictures are the live editor on the public tam sample grammar (`vern-sample.pin.json`) with the pinned
PanGloss: `Vern: Pick FieldWorks Project` on the sample's `tam.fwdata`, then a small Guide (front matter with
`vernacular: "ta"`, one sentence with two Tamil words marked `{.v}`, one `motif-query` block).

A `motif-query` block is a card with the block's own fields and, under it, **Live result** from the same run the Guide
preview and the Problems panel use (one search serves all three). Once the engine has loaded it shows the counts and the
words found, with the file and line each came from:

| Light | Dark |
|---|---|
| ![The query card with its live result: 1 use it, 799 no, and the word செய்த with where it was found](img/live-guide-tam-query-result-light.png) | ![The same in a dark theme](img/live-guide-tam-query-result-dark.png) |

Point at a vernacular word and the hover is PanGloss's own analysis: the word, its morphs, the lexicon entries, glosses
and categories (here *செய்த* = *do* + past + relative):

| Light | Dark |
|---|---|
| ![Hover on செய்த: parsed, morphemes செய் த ∅, glosses do PST REL](img/live-guide-tam-hover-light.png) | ![The same in a dark theme](img/live-guide-tam-hover-dark.png) |

A word the grammar does not accept (here *ககககக*) is underlined. Point at it for the message and **Quick fixes…** for the
menu: ignore the word, add it to the word list, add it with another stem, class or gloss, open the analysis, or modify.
Choosing one runs the same action as in the text editor.

| Light | Dark |
|---|---|
| ![The squiggle's tooltip and the quick-fix menu listing This word is fine and the entries marked "(for linguists)"](img/live-guide-tam-quick-fixes-light.png) | ![The same in a dark theme](img/live-guide-tam-quick-fixes-dark.png) |

With no project open, the card says why it did not run ("No FieldWorks project is open"); with a project open but its
engine not yet loaded it says so, and fills in by itself when the engine loads (a Guide never starts an engine). In the
public test Guide the query uses a Motif command vern does not run, and the card says that:

| Light | Dark |
|---|---|
| ![A motif-query card whose live result says vern cannot run this query](img/live-guide-query-card-light.png) | ![The same in a dark theme](img/live-guide-query-card-dark.png) |

The card also refreshes about a second after you stop typing, and when the files the query searches change.

### 5. Go back to the text

`Vern: Reopen Guide as text` (or **Reopen Editor With… > Text Editor**) shows the same document as plain text. Nothing
was converted; the file on disk is whatever you saved.

## What can go wrong, and what you see

- **No Guide-aware project open.** Fonts come from the file or the editor font; query cards say "No FieldWorks project is
  open". Nothing else changes.
- **A font is not installed.** Text falls back to the editor font; the page never shows boxes for text the editor font
  can draw.
- **The file is read-only** (a read-only file system, or a file VS Code will not edit). The page shows "This file is
  read-only" and does not take typing, instead of undoing every key.
- **You type while a different editor changes the same lines.** The two sides are merged. If another editor moves the
  line you are typing into at that instant (a new line above it, say), VS Code turns your edit away because the text
  changed under it; Vern takes the other change first, moves your typing over it and sends it again, so no keystroke is
  lost and the page does not reset (#275). If the page does have to be reset (the two sides cannot be reconciled), what
  you typed and had not yet sent is moved onto the new text instead of being thrown away.
- **The same file is open in two live editors.** Each shows what the other types; neither loses a keystroke (#262).
- **Something in the page breaks.** It is written to the **Vern Live Guide** output channel with the reason (blocked
  resource, script error), so a report can include it.
- **A very long Guide.** A 1,650-line Guide opens in about half a second and a keystroke is drawn in about 15 to 25 ms;
  the whole document is re-read on each edit, which is fine to about 5 MB and is the first thing to change after that.

A whole stretch in one language is a block (the pictures above show one, with the dimmed `{lang=ar dir=rtl}` line over it): write `::: {lang=ar dir=rtl}` on its own line, a blank line, the text, a
blank line, and `:::`. The live editor draws the block's lines in that language, in its direction and in its font; the
sentence after it is back to plain page text. In the file, `lang=` takes a language tag (`ar`, `sw`, `qaa`), `.v` stands
for the `vernacular:` line at the top, and `.a` for the `analysis:` line. Text with no mark is in no particular language.
A plain `.md` file counts as a Guide too when its front matter has `fwmd: 1`: it opens in the Guide language (checks, squiggles and the live editor's "Reopen With" menu), whatever its name. `.fw.md` is the name we recommend.
Older Guides written with `ws=` need `lang=` instead; `ws=` is no longer understood (the Problems panel says so).

Typing is sent to the file when you pause (about 0.4 s), when you leave the page and when you save, so a run of
typing is one undo step (closing the tab in the last 0.4 s after typing, without leaving the page first, can drop those characters) and **Ctrl+S** never saves without the last characters (#272). The Linguist's check: type a
word, press **Ctrl+Z** once, the whole word goes. Undo is one stack in order of time, the same as in VS Code's text editor on the same file: after another editor changed the file, the first **Ctrl+Z** undoes that change and the next one your typing.

## Persona review

### The Linguist (Ana)

Change in this version: her Guide's language marks are FWMD's `lang=` tags and the front matter keeps one entry per tag under `writing-systems:`; the 1,650-line generated Guide opens in the live editor and the Guide view with no error, and the pictures show an Arabic block beside the vernacular word. She must convert an old Guide by hand (`ws=` to `lang=`).

At the keyboard: writing the Grammar Guide for a language she does not speak, with a 1,650-line Guide (the tam Guide) and
a few dozen `motif-query` cards. She reads it far more than she writes it. The walkthrough works for her: the Guide reads
as a Guide, her vernacular examples are in the right script and font without per-span fiddling, and a query card shows
its result where the claim is made. Open: the pickers (link, morpheme, gloss) are still text; she edits an interlinear
by editing its four lines. Filed: structured edits for interlinear and links (#274).

Change in this version (#275, #262, #272): typing during another editor's change to the same lines is merged, not lost; a word typed in one go is one Ctrl+Z; the Guide can be open in two panes. Data: the 1,650-line Guide, a text editor and a live editor side by side. The walkthrough works for her: she types a word while a formatter or the text editor beside changes lines above, and the word is there, once. Open: the two-pane case is tested with a simulated document and one real-VS Code push race, not yet with two real webviews.

### The Translator

At the keyboard: reads a Guide a linguist handed her, fixes a word, adds a note. Data: tens of pages, mixed scripts
(vernacular, Arabic or Greek quotes, English). The walkthrough works: she never sees `[ ]{.v}`; clicking a line shows
what is behind it; Save and Undo are the same keys as everywhere. Gap: no input-method switching per span (the Guide
preview has the same limit, it waits for Paratext 10); a right-to-left run with many `&#x20;` spacing references shows
the references as plain spaces, and the source form (isolated left-to-right) only on the caret's line.

### The Writer

She meets the language block and `lang=` in a file she writes in. The words she needs are "a stretch in Arabic, right to left"; the file says it as `{lang=ar dir=rtl}`, which the page shows dimmed over the block and then draws as Arabic. Gap: nothing offers the tag list while she types it, and a file that still says `ws=` shows a warning in the Problems panel with `lang=` named, but is not converted for her (no automatic conversion, by decision).

Touched only when a Guide is open; spell squiggles appear in the live editor as in the text editor, and a quick fix
(This word is fine, and the entries marked "(for linguists)") is offered from the squiggle's tooltip. The walkthrough works. Squiggles, Guide-check Problems and spell checking also follow a Guide that is open only in the live editor (#267).
Clicking a Problems row reveals the line in the live editor ([walkthrough](live-editor-reveal.md), #273).
Links and interlinear morphemes and glosses are picked from lists, with no markup typed ([walkthrough](live-pickers.md), #274).

### The Academic

Reads a Guide to know what produced a number. The query card's counts come with their coverage line; it is the same
card as in the preview. Nothing in the live editor changes a count.
