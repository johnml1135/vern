# Fonts, direction and the standard's checks in the live Guide editor

For: the Writer and the Translator who read and edit a Grammar Guide (`*.fw.md`) in the live editor, and the Linguist who builds it. Issue #319 (part of); [the live editor](live-guide-editor.md) comes first. The pictures use a short public Guide with Tamil and Arabic text.

## What you get

- Every word in a language is drawn in that language's font and direction, whether or not the Guide's front matter says so. A Tamil word gets a Tamil font, an Arabic word a right-to-left Arabic font. The rules are the FWMD standard's own (the same code the Guide preview uses), so the editor and the preview agree. If the front matter or the open FieldWorks project names a font or direction, that wins, one property at a time.
- A `::: {lang=ar dir=rtl}` block draws its lines right to left in the Arabic font. The caret on a gloss shows its source with every tier's text in that tier's language (`\tx-ta` in Tamil, `\ft-en` in English).
- Problems and the editor's squiggles also show what the standard's own checker finds that Vern's checks do not: a `keyboard:` that is not `keyman:<id>` or `system:<layout>` (warning), and a `guid=` that is not a GUID (error). A finding Vern already reports is never listed twice.

![The caret on the gloss: its source, each tier in its own language, light theme](img/live-writing-systems.light.png)
![The same in the dark theme](img/live-writing-systems.dark.png)

The pictures show the Arabic paragraph right to left, the Tamil word in a Tamil font, and the gloss source on the caret's line.

![The caret on the paragraph: the markup shows and a red squiggle sits under `not-a-guid`, light theme](img/live-writing-systems-check.light.png)
![The same in the dark theme](img/live-writing-systems-check.dark.png)

## Before you start

- The Guide is open in the live editor (**Reopen Editor With... > Vern: Live Guide editor (preview)**).
- Nothing to install for the checks. For a font to show, the computer needs that font; if it has none the editor falls back to its own font and the text is still right.

## 1. Read text in three scripts

Open the Guide. The Tamil word, the Arabic word and the Arabic paragraph each look right with no setup.

**What you should see**

- Tamil letters in a Tamil font, left to right. Arabic letters in an Arabic font, right to left, the paragraph aligned to the right.
- If a tag is private (`x-...`) or has no known script, no font is forced and no direction is set.

## 2. See the standard's checks

Open the Problems panel (Ctrl+Shift+M).

**What you should see**

- `keyboard of ta is not keyman:<id> or system:<layout>: tamil99` on the front matter line, and `guid= is not a GUID: not-a-guid` on its line, source `markdown-it-fwmd`.
- The same bad GUID underlined in the editor. Change `tamil99` to `keyman:tamil99`: that warning goes within a second or so.
- Closing the editor takes these findings out of Problems.

**If it does not work**

- No findings at all in a very large Guide: the check runs 2.5 seconds after you stop typing, off the main thread, so typing never waits for it.
- A finding is missing that you expected from the standard: Vern's own checks already report it (a bad language tag, an undeclared language, a misaligned gloss and the rest); it is shown once, from Vern.

## Persona review

- **Writer** (types Tamil or Arabic prose in a Guide, small files): works. Correct font and direction with no front matter to write. The findings use the standard's wording; the keyboard warning is plain enough, but "keyman" is a word a Writer may not know. Gap: an issue to ask the standard for a plainer keyboard message.
- **Translator** (reads a Guide, a few hundred lines): works. Reads Arabic right to left in the live editor as in the preview.
- **Linguist** (builds the Guide, thousands of lines, many writing systems): works. Front matter overrides the default font per property; a Guide of 1,650 lines and the 5 MB test keep their typing bounds because the check runs on a worker thread.
- **Academic**: not touched.

Keyboard switching is not built; see the proposal in the PR.
