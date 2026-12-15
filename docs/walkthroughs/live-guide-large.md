# A very large Guide in the live editor

For: the Linguist who keeps a long Grammar Guide (thousands of lines, or a file of several megabytes) and opens it in the live editor.
Status: Preview. Issue #264. See [Writing in the live Guide editor](live-guide-editor.md) first.
Files used: the Guides in `packages/fwmd/test/guides/`, repeated as records until the file is about 5 MB (public text only).

## What you get

The live editor draws its preview (hidden markup, vernacular fonts, cards, interlinear and table blocks) only for the lines on screen and a margin around them. A keystroke costs the same in a 5 MB file as in a small one. Lines far from the screen are not drawn until you scroll to them.

## Steps

### 1. Open the big file

Open the file, then **Reopen Editor With... > Vern: Live Guide editor (preview)**. The first screen appears at once.

### 2. Type

Click a line and type. The page answers as it does in a small file, and the line you are on shows its markup.

### 3. Jump to the end

Press **Ctrl+End**. The editor reads the file in short slices so the page never freezes. While it is still reading, a note under the text says **Still reading this large document: the preview is partial, and parts below show their source until it finishes.** Lines the reading has not reached show their markup as plain text. The note goes away by itself and the page fills in.

![The partial-preview note under a large Guide, light](img/live-guide-large-note-light.png)
![The same, dark](img/live-guide-large-note-dark.png)

**If it does not look right:** the text is never lost or changed by the note; it is only the preview. If the note stays for minutes, the file is very large; use the text editor for that file and tell us the size.

## Who this is for

- **Linguist:** at the keyboard with a Guide of 1,650 lines (270 KB) up to a few MB; the walkthrough works, and a long Guide no longer slows typing.
- **Writer, Translator:** do not use Guides; not affected.
- **Academic:** may export a Guide of several MB from a corpus; sees the note once on a jump to the end. Gap filed as a follow-up: widget scroll cost and loading the editor on demand.
