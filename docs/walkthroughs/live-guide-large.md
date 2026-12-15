# A very large Guide in the live editor

For: the Linguist who keeps a long Grammar Guide (thousands of lines, or a file of several megabytes) and opens it in the live editor.
Status: Preview. Issue #264. See [Writing in the live Guide editor](live-guide-editor.md) first.
Files used: the Guides in `packages/fwmd/test/guides/`, repeated as records until the file is about 5 MB (public text only).

## What you get

The live editor draws its preview (hidden markup, vernacular fonts, cards, interlinear and table blocks) only for the lines on screen and a margin around them. A keystroke costs the same in a 5 MB file as in a small one. Lines far from the screen are not drawn until you scroll to them.

The extension host (the part of VS Code that runs Vern) also stays free. A Guide of 50,000 lines or more is read in a background thread after you pause typing for 1.5 seconds, never while you type, and the squiggles, checks, queries, lenses, outline, preview and Run checks all use that one read. A very large Guide shows at most 2,000 squiggles, errors first.

## Steps

### 1. Open the big file

Open the file, then **Reopen Editor With... > Vern: Live Guide editor (preview)**. The first screen appears at once.

### 2. Type

Click a line and type. The page answers as it does in a small file, and the line you are on shows its markup.

### 3. Stop typing

Right after you open the file, the status bar says **Checking this large Guide...** (with a turning arrow), and so does a line under the toolbar of the live editor. That means the first read is running in the background and nothing has been found yet: an empty list at this moment is not "no findings". Keep typing if you like. When the findings arrive both lines go away. If the read fails, the lines go away too and the first line of the Guide gets the warning described below. The same status shows if you have the Guide open in the text editor.

Wait two seconds. Squiggles, the outline and the Problems list refresh from a background read; VS Code stays responsive while it runs (other tabs, menus and the cursor keep working).

### 4. Jump to the end

Press **Ctrl+End**. The editor reads the file in short slices so the page never freezes. While it is still reading, a note under the text says **Still reading this large document: the preview is partial, and parts below show their source until it finishes.** Lines the reading has not reached show their markup as plain text. The note goes away by itself and the page fills in.


**If it does not look right:** the text is never lost or changed by the note; it is only the preview. If the note stays for minutes, the file is very large; use the text editor for that file and tell us the size.

### What it looks like

The example numbers on the cards come from the host's one read of the Guide, not from the page, so they are right on a Guide of any size (this one is a 1,650-line Guide, the real size; a multi-MB one draws the same):

![Numbered example cards in the live editor, light](img/live-guide-numbers.light.png)
![The same, dark](img/live-guide-numbers.dark.png)

Spell checking reads a very long file in full, in small slices, and marks the last line too (a 56,000-line word list):

![The last line of a 56,000-line file marked by the spell check, light](img/live-guide-spell-long.light.png)
![The same, dark](img/live-guide-spell-long.dark.png)

A Guide of about 5 MB (about 166,000 lines) in the live editor, from the integration suite. The line under the toolbar says how many findings the page shows: Vern keeps the most serious 2,000 and says how many Guide findings there are in all, and how many come from other checks.

![A 5 MB Guide in the live editor, "2,000 of 46,698 Guide findings shown, plus 1,298 other", light](img/live-guide-large-5mb.light.png)
![The same, dark](img/live-guide-large-5mb.dark.png)

While the first read is running (#381), a 5 MB Guide in the live editor, light and dark. The line under the toolbar and the status bar at the bottom both say **Checking this large Guide...**:

![The status line and the status bar while a 5 MB Guide is first read, light](img/live-guide-large-checking.light.png)
![The same, dark](img/live-guide-large-checking.dark.png)

If Vern's background reader of a large Guide crashes, Vern starts it again once; if that fails too, the first line of the Guide gets a warning ("Vern could not read this large Guide") and the details go to the **Vern** output channel. Your next edit tries again. While the next read is on its way, the outline, folds and Run lenses stay where they were, moved with your edits.

### Scrolling a long Guide (#360)

An interlinear gloss card is plain DOM now: it has the same markup and look as the Guide preview (a test renders the preview's component beside it and compares them), but it is not a React root of its own, and a plain gloss is read straight from its fence without a full pass of the Guide parser. Scroll through the Guide and the cards come in faster; they look the same, light and dark, with their numbers:

Before (main):

![Numbered gloss cards, before, light](img/live-guide-cards-before.light.png)
![Before, dark](img/live-guide-cards-before.dark.png)

After:

![Numbered gloss cards, after, light](img/live-guide-cards-after.light.png)
![After, dark](img/live-guide-cards-after.dark.png)

Measured in headless Chromium (`packages/fwmd-live/harness/bench-card.mjs`, one gloss of five words, 400 builds, median): building one card took 1.8 ms and now takes 0.4 ms (2.3 ms and 0.8 ms with layout). Scrolling a 1,650-line Guide of glosses (`measure-large.mjs gloss:1650`, interleaved with the old build, three rounds on a loaded machine): the main thread spent 408, 941 and 429 ms in the old build and 375, 407 and 297 ms in the new one.

The live editor's page (CodeMirror, the parser and React, about 235 KB gzipped) is its own bundle, loaded only when you open a Guide in the live editor; the Guide preview page is about 80 KB gzipped and has none of it. A test builds the preview and the extension host and fails if either takes in the editor.

## Who this is for

- **Linguist:** at the keyboard with a Guide of 1,650 lines (270 KB) up to a few MB; the walkthrough works, and a long Guide no longer slows typing.
- **Writer, Translator:** do not use Guides; not affected.
- **Academic:** may export a Guide of several MB from a corpus; sees the note once on a jump to the end. Scrolling through a long Guide builds interlinear cards faster (#360, below).
- **Persona review, host side:** the Linguist and the Academic no longer see VS Code freeze for seconds after each pause in typing; only the first squiggles of a freshly opened 5 MB file arrive a few seconds late, and since #381 the status bar and the live page say "Checking this large Guide..." until they do, so an empty list is no longer mistaken for "no findings".
- **Persona review, #381 (Academic, Linguist):** opens a 5 MB export and wants to know whether Vern has found nothing or has not looked yet. The walkthrough works for both: the words are plain, the status is in the same two places a finding would be (page and status bar), and it goes by itself. A person who never looks at the status bar still sees the line under the toolbar. Gaps: the status gives no percentage or time left (the read is one step; no issue, it cannot be measured honestly); a later read after an edit shows no status, because the old outline and findings stay on screen, moved with the edits (by design, said above).
- **Persona review, #360 (Linguist):** scrolling a long Guide of glosses draws its cards sooner, with the same layout, fonts, numbers and screen-reader labels as before; nothing to learn or set. Table, query, claim and show cards are plain DOM too since #390 (below).

### Tables, query, claim and show cards (#390)

Every card of the live editor is plain DOM now, and the Guide preview and the live editor draw them from one description of the elements (`packages/ui/src/guide-elements.ts`: a gloss, a table, a definition card, a query result, a run of text). The preview turns the description into React elements and the live editor into DOM, so neither has a renderer of its own, and the live editor's page no longer carries React at all (the Guide preview page and the Search, Roots and analysis panels still do). A test renders the preview next to each card (tables, each fence kind, every state of a query result) and compares the markup; another builds the live editor's bundle and fails if React is in it; and an integration test scrolls the whole 1,650-line Guide in real VS Code and checks that every card it meets is the same element the preview draws and none has a React root.

What you see does not change: same layout, fonts, colours, keyboard and screen-reader labels. The pictures come from the CI `screens` artifact of this change (light and dark: a gloss card, a table, a query card with its live result, and a claim card).

![A table card, light](img/live-table-card.light.png)
![A table card, dark](img/live-table-card.dark.png)
![A query card with its live result, light](img/live-query-card.light.png)
![A query card with its live result, dark](img/live-query-card.dark.png)
![A claim card, light](img/live-claim-card.light.png)
![A claim card, dark](img/live-claim-card.dark.png)

Persona review, #390 (Linguist): the Guide she scrolls has tables of paradigms and query cards; the cards look and read as before, and a long Guide of them draws sooner (numbers in the pull request). Writer, Translator, Academic: no change they can see; the Academic's multi-MB export scrolls with fewer long tasks.
