# A Guide shown in any tab still gets its checks

Part of epic #237 (the live Guide editor). Terms follow [GLOSSARY.md](../../GLOSSARY.md); the people are in [personas.md](../personas.md).

Vern checks the document you are looking at: it underlines words the grammar does not accept (spell check) and lists
problems in your Grammar Guide (the Guide checks, in the Problems panel). Until now it counted a document as "looked at"
only while a plain text editor showed it. A Guide opened in the live Guide editor, which is not a text editor, got nothing.
Now any editor tab that shows the document counts: a text editor, a diff, or the live Guide editor.

The live Guide editor itself is built in #259 and is not in this build yet. The pictures below use a small stand-in
editor (it only prints "stand-in live Guide editor") registered under the live editor's name, so the tab is a real custom
editor and no text editor shows the file. Everything else in the pictures is the real extension, the pinned PanGloss and the
MIT conformance witness grammar (public data). The test that took them is `packages/vscode/test/suite/shown.test.ts`.

## Steps

1. Open a Grammar Guide working copy (`*.fw.md`) in the live Guide editor: **Reopen Editor With…**, then the live Guide
   editor. The file now has an editor tab but no text editor.
2. Open the Problems panel (**View, Problems**).
3. Wait a moment. Vern reads the whole file in the background, since no scroll position tells it where to start.

What you should see:

- A warning for each interlinear example whose lines do not pair up ("The word line has 2 token(s), the morphemes line 2
  and the gloss line 1"), from `vern (Motif rule)`.
- A note for each word the grammar does not recognise ("tada" is not recognized by the grammar), from `Vern spell`.
- Where a project is open, a warning when a morpheme in an example matches no lexical entry (No lexical entry has a form matching "taga"), from the live check against the grammar.

| Before | After |
|---|---|
| ![Problems with only the spell note](img/problems-before-light.png) | ![Problems with the interlinear warning, the lexicon warning and the spell note](img/problems-after-light.png) |

Before, the Guide's own checks were missing for a document with no text editor (the spell note was already there). The
dark theme reads the same:

![The same Problems panel in the dark theme](img/problems-after-dark.png)

4. Close the tab. The notes and the warnings go from the Problems panel.

## When nothing shows

- **The tab is behind another tab.** A document in a tab you cannot see is not shown, as before with text editors. Its
  Guide-check Problems are cleared and come back when you bring the tab forward. Spell notes stay while the file is open.
- **No project is open.** Spell checking waits for a project; the interlinear warnings do not need one.
- **The file is not a working copy.** `vern-guide:` views are read only and are not checked.
- **The language lens.** It still works out each document's languages, but only a text editor can be painted on, so the
  live editor shows no lens underline. That is the live editor's job.

## Persona notes

**The Writer** (Mwajuma, one draft of 500 to 5,000 words, no morphology terms). She would open a Guide in the live editor
because it looks like a page, not like markup. The walkthrough works for her: she opens the page, and the underlines she
expects come as she types. What she does not get from this change is a squiggle on the live page itself; that is the live
editor's job (#259). The Problems list says "not recognized by the grammar", not "not a parse", which is her word. No gap
found for this change.

**The Linguist** (Ana, a Guide of about 1,650 lines, 2,900 entries). She edits the Guide in the live editor and expects
the same alignment warnings she gets in the text editor. The integration test uses a generated Guide of the tam Guide's
length (110 sections, 1,650 lines): all 22 planted misaligned examples are reported, each on its word line, within the
time budget, and a 103-section Guide with 25 planted misspellings gets exactly 25 squiggles, none elsewhere. The
walkthrough works for her. Gap: clicking a Problems row still opens the file in a text editor, not in the live editor
(#268).
