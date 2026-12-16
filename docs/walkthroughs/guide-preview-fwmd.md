# The Guide preview, drawn by the FWMD plugin

For a Writer or a Linguist who reads a Grammar Guide (`*.fw.md`) in the preview beside the editor. The preview now draws your text with the plugin the FWMD standard itself ships (markdown-it-fwmd), so a gloss, a language span or a right-to-left paragraph looks the same in the preview as it does anywhere else that follows the standard. The pictures use the generated Guide of real size (60 sections, 180 glosses) on public Tamil words from the sample grammar, not a real project.

## Before you start

- A Guide open as a file (`*.fw.md`) with `fwmd: 1`, `vernacular:` and `analysis:` in its front matter, and a `writing-systems:` block if you want a font or a direction for a language.
- Nothing to install: the plugin is part of Vern.

## 1. Open the preview

Open the Guide and run **Vern: Open Guide Preview** (the preview icon in the editor title).

The first picture is the preview before this change, the second after it.

![Before: the Guide preview as it was, light theme](img/fwmd-preview-gloss-before.light.png)

![After: an example numbered (1) with its words in columns, a bar under each word the engine agrees with](img/fwmd-preview-gloss-after.light.png)

**What you should see**

- Headings, paragraphs, lists and tables as in any Markdown preview.
- Each example is a small table: the words across the top, their morphemes and glosses under them, your free translation last. The example has a number, `(1)`, counted over the whole Guide, and a link written `[(1)](#ex-id)` shows the same number.
- A word marked `[x]{lang=ar}` is drawn in that language's font, and right to left when the language is. A `::: {lang=ar dir=rtl}` block is drawn right to left as a whole, and an explicit `dir` beats what the front matter says.
- The definition cards of `motif-query`, `motif-claim` and `motif-show` blocks, and the FieldWorks text a link names, are the same as before.

**If it does not work**

- A gloss whose lines do not line up (different numbers of morphemes) is shown as the text you wrote, in a dashed box, with no number. The editor's Problems list says which line.
- Text you wrote as raw HTML (`<b>x</b>`) is shown as text, never drawn.
- A language the Guide's front matter does not declare is drawn with the default font. Declare it under `writing-systems:` to give it a font or a direction.

## 2. Run the checks

Press **Run checks** at the top of the preview.

**What you should see**

- A thin coloured bar under each word of a gloss: green where the engine's analysis agrees, amber where it differs or found none, a dashed outline where the word was not checked.
- A note under the example (not part of your Guide, marked "read only") saying how many words agree and which differ. For an example group or a list item the note follows the whole group.

**If it does not work**

- "No project is open", "the engine is not started" and "no project has the example's language" are said in that note instead of a verdict. Open a FieldWorks project or start the engine with Run checks.

## Right-to-left text

A word marked `[x]{lang=ar}` is drawn right to left in the language's font. In an Arabic example, the letters of each word run right to left inside its cell, but the columns follow the order you wrote them, left to right, as the FWMD standard specifies (its `l2-gloss-rtl` case); the engine's note for the example sits under it.

![Right-to-left: an Arabic word in a paragraph and an Arabic example, light theme](img/fwmd-preview-rtl.light.png)

![The same, dark theme](img/fwmd-preview-rtl.dark.png)

## In the dark theme

![Before, dark theme](img/fwmd-preview-gloss-before.dark.png)

![After, dark theme](img/fwmd-preview-gloss-after.dark.png)

## Who this is for

### Linguist
Keeps the Guide in the FWMD format with glosses and several scripts. Data size: hundreds of examples. The steps work: the numbers and the right-to-left rules now come from the standard's own plugin, and the standard's fixtures run in Vern's tests, so a Guide that renders here renders the same elsewhere. Gap: the engine's per-example note moved below an example group instead of under each gloss (a small change; no issue needed).

### Writer
Reads the preview while writing. Data size: a Guide of a few hundred lines. The steps work and look as before; the only visible change is the bar under each word after Run checks.

### Translator
Not touched: the preview is not part of their work.

### Academic
Reads a finished Guide. The language and direction of each span are now exactly what the standard says; the gap is that a language the Guide does not declare gets the default font, and the open FieldWorks project's fonts are applied in the live editor but not yet in the preview (it needs the host to hand them over; filed with the PR).
