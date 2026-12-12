# Open a Guide that Motif exported

Someone has handed you a Grammar Guide as a single file: Motif's `guide show --format fw-md` wrote it, and it is saved as `something.fw.md`. This walks through opening it in Vern and what you should see at each step. (PR #257; issues #243 to #246.)

The pictures use the small public fixture `packages/fwmd/test/guides/export-small.fw.md` (three sections, one query, two examples, one of them with a gloss that is too short) and the public Guide test project. No private data is in them.

## Before you start

- Open the folder that holds the file in VS Code, and pick the FieldWorks project the Guide is about (`Vern: Pick FieldWorks Project`). Vern only reads the project.
- The file name must end in `.fw.md`. That is the only name Vern knows; a `.fwmd` file opens as plain text.

## 1. Open the file

Open `guide-export.fw.md`.

**Before this change** (left): a red squiggle on line 3 and one error in the Problems list, "A record file is not read as a document." Nothing else worked.

![Before: a red record-file error in the editor and the Problems list](img/open-a-guide-before-light-editor.png)

**Now:**

![After: no error; the Problems list names the example whose gloss is too short](img/open-a-guide-after-light-editor.png)

What you should see:

- The status bar says **FieldWorks Markdown** on the right and a language share on the left (for the fixture, `en 93% · qaa 7%`: the `{.v}` words count as the project's language).
- No red error. The Problems list shows what Vern found in the Guide itself:
  - `"ba-khan-hun" has 3 morpheme(s) but "PL-house" has 2 gloss(es)`, on the line of the export that holds the morphemes, not a line of some converted copy.
  - "No lexical entry has a form matching ..." for morphemes the project does not know.
  - One line for the `motif-query` block. If no engine is loaded it says why it did not run ("this PanGloss does not list screen ...", or "the project's engine is not loaded"). Vern never starts an engine just for a Guide.
- A faint hint on line 1, "A Guide export written by Motif: Vern reads and checks it, but Format Document leaves it alone. Start a working copy to edit a section."

If you press **Format Document** nothing changes. That is deliberate: the file is what Motif wrote, and Vern would only be rewriting it.

## 2. Open the preview

Click the preview button at the top right of the editor, or run `Vern: Open Guide Preview to the Side`.

**Before:** the query block is missing from "Words that use the prefix", with no word about why. (Old exports wrapped it in an empty `custom-style` div, and Vern dropped what was inside.)

![Before: the section "Words that use the prefix" is empty](img/open-a-guide-before-light-preview.png)

**Now:**

![After: the query card, its live result line, and both examples with their checks](img/open-a-guide-after-light-preview.png)

What you should see:

- Each section as a heading, in order, with its text.
- The query card, with a "Live result" line under it: counts when an engine is loaded, or the reason it did not run.
- Both examples as aligned columns, each with an "Engine check" line. The one with the short gloss shows the same finding as in the Problems list.
- Scrolling the editor scrolls the preview, and clicking a block in the preview jumps to its lines in the export.

### In the dark theme

![After, dark theme](img/open-a-guide-after-dark-preview.png)

### If something could not be read

Above the preview you get one line: "N problems in this file. Text the reader could not keep may be missing below or shown as plain text. First: ... (line L)." The editor marks each one (a warning for text the export has but Vern does not show, such as text between fields or a field that is not title, description or discussion; an error for broken markup). Nothing is dropped without a note.

## 3. Words in your language inside the Guide

Write `[மரம்]{.v}` (or in the fixture, `[bamoso]{.v}`) in any `.fw.md` file, with or without a `vernacular:` line at the top. The word is then:

- checked by spell check and shown on hover, in the project's vernacular (when the file names a vernacular, that wins);
- counted in the language bar and in the Words view.

When the file names none, Vern picks the language in this order: the folder's `languageMap` in `pangloss.config`, then its `languages` list (only the languages the open project covers, so `["en", "ta"]` is Tamil for a Tamil project), then the project's default vernacular. Plain English text in the same file is left alone.

## If it does not work

| You see | Why | What to do |
|---|---|---|
| Plain text, no Guide features | The name does not end in `.fw.md` | Rename it `something.fw.md` |
| The red "record file" error again | You are on an older Vern | Update Vern |
| No Problems for the query | No engine is loaded for the project | Hover a word first, then edit the Guide a little |
| `qaa` text with the wrong font | The project has no font for that writing system | Set `vern.vernacular.font` or give the writing system a font in FieldWorks |

## Persona review

**The Linguist** (Ana: a Guide of about 30 sections, 1,600 lines, handed over as one export). The walkthrough works for her: she opens the file Motif gave her and sees the Guide, its 12 queries and its examples without making a working copy first, with problems on the lines she can find in the file. The real tam export (1,647 lines) reads with no findings and 12 query cards where it showed none. Left for her to find out: whether the Problems list is too noisy when every query says "not run" (#249); how to run the checks from the Guide without hovering a word first (#250); the outline for 158 headings (#251). All three are filed.

**The Writer** (Mwajuma: writes in the language, never opens FieldWorks). She does not get an export. She meets this change in the other half: a `.fw.md` draft with `[word]{.v}` marks and no front matter now gets squiggles and hover as the project's language, and the language bar counts the words. The walkthrough's step 3 is hers; it is short and has no jargon, but the phrase "front matter" is not hers: it is worded as "a `vernacular:` line at the top". No setting is needed. Gap: nothing tells her which language a `{.v}` word was read as; the language bar shows the share only (to file if she asks).

Not touched: the Translator and the Academic (they do not open Guides).
