# Click a problem, land on its line in the live Guide editor

For: the Linguist, who keeps a Grammar Guide as a `*.fw.md` file and reads it in the live editor. Epic #237; issues #273 and #268.
Terms follow [GLOSSARY.md](../../GLOSSARY.md); the people are in [personas.md](../personas.md).

## Steps

1. Open the Guide in the live editor (**Reopen Editor With… > Vern: Live Guide editor (preview)**, see
   [the live editor](live-guide-editor.md)).
2. Open the Problems panel (**View, Problems**) and wait for the Guide's checks to list their findings.
3. Click a row, or search with **Find in Files** and click a hit in that Guide.

What you should see: the live editor tab stays the tab you are in, the caret is on the line the row names (that line shows
its markup, as any line with the caret does), and the page has scrolled so the line is in view. No second tab opens.

## When it does something else

- **You already have the file open as text, beside the live editor.** The click goes to that text editor, as before.
- **You opened the text editor on purpose** (**Vern: Reopen Guide as text**, **Open With… > Text Editor**). It stays open for you.
- **The click names the very start of the file** (line 1, column 1). VS Code then looks like a plain open, so a text
  editor opens as it did before. This is rare: a row on the first character of a Guide.
- **The Guide is not open in the live editor.** Nothing changes; the text editor takes the click as it always has.

## Why it works this way

VS Code gives a custom editor no way to be told "put the caret here". For a click it opens a text editor, and Vern closes
that text editor at once and hands its caret to the live page. The live editor therefore stays opt-in for now: if it were
the default for `*.fw.md`, a click would reuse the live tab and Vern would never learn which line was meant (decision L29,
issue #265).

## Persona notes

**The Linguist** (Ana, a Guide of about 1,650 lines and 2,900 entries) is at the keyboard, with the Guide's findings in
the Problems panel. The walkthrough works for her: the integration test uses a 1,650-line Guide built from the public test
Guides, asks VS Code to open it at a line near the end exactly as the Problems panel does, and checks that the live editor
holds the caret on that line, that line is on screen, and no text editor is left open.
**The Writer, the Translator, the Academic** do not open a Grammar Guide in the live editor, so are not touched.
Gap: the first-character case above; the clean fix is a selection for custom editors in VS Code itself.
