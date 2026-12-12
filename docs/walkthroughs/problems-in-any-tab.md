# A Guide open in a custom editor tab still gets its checks

Part of epic #237. Terms follow [GLOSSARY.md](../../GLOSSARY.md); the people are in [personas.md](../personas.md).

Vern checks the document you are looking at: it underlines words the grammar does not accept (spell check) and lists
problems in your Grammar Guide (the Guide checks, in the Problems panel). Until now it counted a document as "looked at"
only while a plain text editor showed it. Now any editor tab that shows the document counts: a text editor, a diff, or a
custom editor tab that holds the Guide.

No custom editor for Guides ships in this build, so a user cannot do step 1 yet. The pictures use a small stand-in editor
that the test suite registers (it only prints "stand-in live Guide editor"), so the tab is a real custom editor and no text
editor shows the file. The first real one is the live Guide editor (#259); it brings its own walkthrough. Everything else
in the pictures is the real extension, the pinned PanGloss and the MIT conformance witness grammar (public data). The
tests are in `packages/vscode/test/suite/shown.test.ts`; the real-sized one runs on the public tam sample and its
1,647-line Guide.

## Steps

1. Open a Grammar Guide working copy (`*.fw.md`) in a custom editor tab. The file now has an editor tab but no text editor.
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

Before, the Guide's own checks were missing for a document with no text editor (the spell note was already there; the
lightbulb instead of the info icon in the left picture is only the selected row's quick-fix hint, not a different
severity). The dark theme reads the same:

![The same Problems panel in the dark theme](img/problems-after-dark.png)

4. Close the tab. The notes and the warnings go from the Problems panel.

## When nothing shows

- **The tab is behind another tab.** A document in a tab you cannot see is not shown, as before with text editors. Its
  Guide-check Problems are cleared and come back when you bring the tab forward. Spell notes stay while the file is open.
- **No project is open.** Spell checking waits for a project; the interlinear warnings do not need one.
- **The file is not a working copy.** `vern-guide:` views are read only and are not checked.
- **The language lens.** It still works out each document's languages, but only a text editor can be painted on, so a
  custom editor tab shows no lens underline. Painting there is the editor's job.

## Persona notes

**The Writer** is not touched by this change. Mwajuma writes drafts in a plain text editor, where nothing changes; the
people who open a Grammar Guide are Guide authors, the Linguist below. If a Writer ever opens a Guide in a custom editor,
she gets the same underlines and the same Problems wording ("not recognized by the grammar") as in the text editor.

**The Linguist** (Ana, a Guide of about 1,650 lines, 2,900 entries). She will edit the Guide in a custom editor and expects
the same alignment warnings she gets in the text editor. The integration tests use the public tam Guide (1,647 lines) with
the tam sample grammar: a Guide in a custom-only tab gets the same spell findings, planted words at its end included, as the
same text in a text editor. A generated 1,650-line Guide (110 sections) gets all 22 planted misaligned examples reported on
their word lines within the time budget, and a 103-section Guide with 25 planted misspellings gets exactly 25 squiggles.
The walkthrough works for her once an editor exists. Gap: clicking a Problems row still opens the file in a text editor,
not in the custom editor (#268).
