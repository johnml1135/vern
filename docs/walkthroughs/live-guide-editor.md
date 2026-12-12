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

You should see the page, not the markup:

| Light | Dark |
|---|---|
| ![The Guide read as a page: file properties card, heading, vernacular word in green, Arabic span, interlinear](img/live-guide-mixed-scripts-light.png) | ![The same page in a dark theme](img/live-guide-mixed-scripts-dark.png) |

The file's front matter is a small "File properties" card. The vernacular word *kitabu* is green (your
`vern.vernacular.color`). The Arabic words sit right-to-left in their own run, and the numerals and English around them
stay where you wrote them.

If the file names its writing systems in the front matter (`writingSystems:` with a `font`), that font is used for the
text of that language. If it names none, the open project's are used; if there is no project, the editor font is used and
nothing breaks. If a named font is not installed on your machine, the text falls back to the editor font.

### 2. Click into a line to edit it

Click in the paragraph "The word … is borrowed as kitabu". That line, and only that line, shows its markup again, dimmed:

| Light | Dark |
|---|---|
| ![The caret in the second paragraph: its [ ]{ws=ar} markup shown, the other lines still rendered](img/live-guide-caret-on-line-light.png) | ![The same in a dark theme](img/live-guide-caret-on-line-dark.png) |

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

### 4. Query cards show their live result

A `motif-query` block is a card with the block's own fields and, under it, **Live result** from the same run the Guide
preview and the Problems panel use (one search serves all three).

| Light | Dark |
|---|---|
| ![A motif-query card with the Live result beneath it](img/live-guide-query-card-light.png) | ![The same in a dark theme](img/live-guide-query-card-dark.png) |

In the picture the result says why it did not run: `vern runs only 'motif query words --where …'; 'forms' is not
supported` (the public test Guide uses a Motif command vern does not run). With a project open and its engine loaded, the
card shows counts and the first hits. With no project it says so; a Guide never starts an engine. The card refreshes
about a second after you stop typing.

### 5. Go back to the text

`Vern: Reopen Guide as text` (or **Reopen Editor With… > Text Editor**) shows the same document as plain text. Nothing
was converted; the file on disk is whatever you saved.

## What can go wrong, and what you see

- **No Guide-aware project open.** Fonts come from the file or the editor font; query cards say "No FieldWorks project is
  open". Nothing else changes.
- **A font is not installed.** Text falls back to the editor font; the page never shows boxes for text the editor font
  can draw.
- **You type while a different editor changes the same lines.** The two sides are merged; if a change moves the very line
  you are typing into at that instant, the page resets to the file and the last keystrokes are lost (the text editor
  would have kept them; #275). This needs two editors changing one place within about a tenth of a second.
- **Something in the page breaks.** It is written to the **Vern Live Guide** output channel with the reason (blocked
  resource, script error), so a report can include it.
- **A very long Guide.** A 1,650-line Guide opens in about half a second and a keystroke is drawn in about 15 to 25 ms;
  the whole document is re-read on each edit, which is fine to about 5 MB and is the first thing to change after that.

Known gap: each keystroke is its own undo step (#272).

## Persona review

### The Linguist (Ana)

At the keyboard: writing the Grammar Guide for a language she does not speak, with a 1,650-line Guide (the tam Guide) and
a few dozen `motif-query` cards. She reads it far more than she writes it. The walkthrough works for her: the Guide reads
as a Guide, her vernacular examples are in the right script and font without per-span fiddling, and a query card shows
its result where the claim is made. Open: the pickers (link, morpheme, gloss) are still text; she edits an interlinear
by editing its four lines. Filed: structured edits for interlinear and links (#274).

### The Translator

At the keyboard: reads a Guide a linguist handed her, fixes a word, adds a note. Data: tens of pages, mixed scripts
(vernacular, Arabic or Greek quotes, English). The walkthrough works: she never sees `[ ]{.v}`; clicking a line shows
what is behind it; Save and Undo are the same keys as everywhere. Gap: no input-method switching per span (the Guide
preview has the same limit, it waits for Paratext 10); a right-to-left run with many `&#x20;` spacing references shows
the references as plain spaces, and the source form (isolated left-to-right) only on the caret's line.

### The Writer

Touched only when a Guide is open; spell squiggles appear in the live editor as in the text editor, and a quick fix
(Fix to, Ignore, Add to word list) is offered from the squiggle's tooltip. The walkthrough works. Gap: Problems-panel
clicks reveal the line in the text editor, not in the live editor (#273).

### The Academic

Reads a Guide to know what produced a number. The query card's counts come with their coverage line; it is the same
card as in the preview. Nothing in the live editor changes a count.
