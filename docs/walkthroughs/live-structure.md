# Lists, pictures and styled paragraphs in the live Guide editor

For: the Writer and the Translator who read and edit a Grammar Guide (`*.fw.md`) in the live editor, and the Linguist who builds it. Issue #263 (slice 2); [the live editor](live-guide-editor.md) comes first. The pictures use the sample Guide of the public tam sample, with a short section added at its end.

## What you get

- A list item starts with a bullet, not a dash. The file still has `- `; the editor only draws it.
- A picture (`![alt text](pictures/hut.png)`) is drawn as the image, from a file next to the Guide or inside the workspace (the file's real location, after `..` and links are followed, must be inside the workspace folder). The alt text is read out by a screen reader and shows as a tooltip. A picture is never fetched from the web: an address that starts with `http:`, `https:`, `file:` or `data:` stays as text.
- A paragraph style (a `::: {custom-style=Quote}` fence) shows only its paragraph. The two fence lines are hidden, and show again, dimmed, on the line the caret is on, like every other piece of markup.

- The style's name (`Quote`) shows as a small label above the paragraph, in the description colour. It is part of the page, not of the file, and a screen reader reads it as "Style: Quote".
- **Insert picture…** (Ctrl+K Ctrl+Shift+P, Cmd on a Mac; also in the Command Palette as **Vern: Insert a picture from a file (live editor)**) opens a file picker in the Guide's folder that lists only picture files, then asks for the alt text (it starts as the file name without its extension). It writes `![alt](relative/path)` at the caret. A file outside the workspace, or a link that leads out of it, is refused with a note, because the Guide could not draw it; a path with spaces is written as `![alt](<my pictures/hut on hill.png>)`. The file is never copied or moved.

![Insert picture… added the hut after the first paragraph; a file outside the workspace was refused with a note, light theme](img/live-insert-picture.light.png)
![The same in the dark theme](img/live-insert-picture.dark.png)

The pictures show the page after **Insert picture…** wrote `![A hut on a hill](<pictures/hut on hill.png>)` and a second pick of a file outside the workspace was refused: "Picture not shown: outside the workspace." sits beside the buttons and the text is unchanged.

Nothing here changes the file. Typing in a list works as it does in the text editor: Enter on an item starts the next `- ` item.

## Before you start

- The Guide is open in the live editor (**Reopen Editor With... > Vern: Live Guide editor (preview)**).
- A picture's file is in the Guide's folder or in a folder of the workspace. Write its path as it is from the Guide's folder (`pictures/hut.png`); a path that starts with `/` is read from the Guide's folder and then from each workspace folder.

## 1. Read a page with lists, a picture and a styled paragraph

Open the Guide and scroll to the section. Leave the caret on a plain line.

![The list with bullets, the picture, and the styled paragraph with no fence lines, light theme](img/live-structure.light.png)
![The same page in the dark theme](img/live-structure.dark.png)

**What you should see**

- Each `-` and `*` item starts with a bullet. Numbered items keep their number.
- The hut picture, at its own size (never wider than the page).
- A picture whose file is not there shows a dashed note, "Picture not found: pictures/gone.png (Missing picture)", and the file name to fix.
- A picture whose real file lies outside the workspace folder (a `../` that leaves it, or a link that points out) shows "Picture not shown: outside the workspace." and is not read.
- A picture with a web address stays as the text you wrote.
- The styled paragraph has no `:::` lines above or below it.

## 2. Edit a list

Click the end of an item and press Enter. A new `- ` item starts. Type its words. Click on a line that has a marker, a picture or a fence and the markup shows, dimmed, so you can change it.

![Typing a third item; the caret's line shows its dash](img/live-structure-reveal.light.png)
![The same in the dark theme](img/live-structure-reveal.dark.png)

**What you should see**

- The line the caret is on shows its dash, dimmed (`- Third item typed here`); the other items keep their bullets, and the new one gets its bullet once the caret leaves.
- The file saved is plain Guide text. The test opens it again and writes it back unchanged.

**If it does not work**

- The picture says "Picture not shown: outside the workspace": move the file into the workspace folder.
- The picture says "Picture not found": check the path, and that the file is inside the Guide's folder or the workspace. VS Code only lets the editor read those folders.
- A picture is drawn as its text: its address starts with a scheme (`https:`, `file:`, `data:`) or `//`. Only local files are drawn.
- A styled paragraph's fences stay on screen: they show on the caret's line; move off it. Language fences (`::: {lang=ar dir=rtl}`) stay dimmed on purpose.

## What was checked

An integration test opens the 1,650-line sample Guide with this section added, scrolls the whole page while counting long tasks, checks the bullets, the picture's size, the missing and web pictures and the hidden fences, checks that the file is unchanged by drawing, and types in a list and checks the saved text is canonical.

## Persona review

- **Writer** (a short note, a few lists and pictures, no markup knowledge): the page reads as a document. Gap: a new picture is still added by typing `![alt](path)`; an "Insert picture" button would make it markup-free (filed as an issue).
- **Translator** (a long Guide, mostly reading and editing glosses and lists): bullets and styled paragraphs read cleanly; the long-task check on the 1,650-line Guide keeps scrolling smooth.
- **Linguist** (builds the Guide, cares about the exact text): the dimmed markup on the caret's line and the unchanged file show what is written. Gap: nothing shows a styled paragraph's name once its fence is hidden (filed as an issue).
- **Academic** (reads Guides from others): local pictures only, so a Guide with web pictures shows addresses, not images, and nothing is fetched.
