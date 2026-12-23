# Build a word from a root and affixes

For a Linguist checking a paradigm cell or an Academic demonstrating a derivation in class. By the end you can pick a root, stack inflectional affixes guided by your grammar's templates, inspect the generated surface and its morpheme spans, see whether the word appears in your workspace, and copy or search for the result. The pictures use the public Tamil sample grammar (`vern-sample.pin.json`).

## Before you start

- A FieldWorks project is open (**Vern: Pick FieldWorks Project** or **Vern: Download sample grammar**).
- Open the **Build a Word** view in the Vern sidebar (or run **Vern: Build a Word** from the Command Palette).
- The view works on the project that is open. When you pick another project, close it or reload it, the view starts again with no root or affix chosen. Picking the project that is already open while its files are unchanged, or reloading a project you added, leaves your word as it is.

## 1. Pick a root

Type in the **1. Root** box to find a root by form, gloss, or feature (using the same morpheme picker as Search). Press **Enter** or click a row to choose that root.

**What you should see**

- A root chip appears under **2. Morphemes** with the root's part-of-speech badge (for example `v`).
- Opening **+ Add affix** shows the grammar's inflectional templates for that category, with predicted next slots ranked first (`required` / `optional`, `prefix` / `suffix`) plus a search box to filter affixes by form, gloss, or feature (`FP1`, `PST`, `3SG.M`).

**If it does not work**

- **Added stem without MSA**: stems added in `.pangloss/roots.*.json` have no FieldWorks morphosyntactic analysis yet, so Build a Word notes that and asks for an entry from the FieldWorks project.

## 2. Add and order affixes, then inspect the generated word

Click affixes in the template slots (or pick from the affix search box) to add them as colour-coded chips. Drag chips to reorder them—or focus a chip and press **Alt+Left** / **Alt+Right**—or click `×` to remove one. Vern regenerates live on every change.

![Build a Word in the light theme showing root செல் plus PST and 3SG.M.RAT chips, fern-green சென்றான் with attested badge, colour-coded morpheme spans, and Copy/Search actions](img/build-a-word.light.png)

**What you should see**

- The generated word appears large in fern green (`சென்றான்`), with colour-coded spans (`சென்`, `ற`, `ான்`) matching each chip. When multiple allomorphs or seeds produce surfaces, each surface lists the allomorphs that produced it.
- If your workspace words are already loaded, an **attested** badge appears when the generated word occurs in your texts.
- Use **Copy word** to copy the surface to the clipboard, or **Search for this word** to open Vern's Search view for that morpheme combination.

**If it does not work**

- **`no surface: check the slot order`**: if the selected affixes cannot combine (for example, a required slot is still unfilled or the chips are in the wrong order), Vern states why in plain words, marks failing options in the picker with `no surface: check the slot order`, and provides an expandable **Which rule blocked it** trace showing the seeds and rule steps tried.
- **Unattributed or lost span**: if a phonological rule merges or deletes a boundary so PanGloss cannot soundly assign a segment span (`spans: null`), Vern shows the reason and rule name under the surface instead of guessing.

## In the dark theme

![Build a Word in the dark theme](img/build-a-word.dark.png)

## Who this is for

### Linguist

Ana checks whether a verb root takes a particular past-tense and person/number combination (`செல்` + `PST` + `3SG.M` -> `சென்றான்`), verifies which root allomorph (`சென்`) and suffix spans PanGloss produced, and checks the **attested** badge against her open corpus before clicking **Search for this word** to inspect real occurrences. When a slot order fails, **Which rule blocked it** shows the seeds and rules attempted without leaving VS Code. Works on `tam`-sized grammars interactively. Gap: v1 covers inflectional templates only (no derivational or compounding chains, and Added stems without FieldWorks MSAs cannot be used as roots yet).

### Academic

Dr Rao opens **Build a Word** in front of a morphology class, picks a root, adds affixes slot by slot from the grammar's predicted templates, reorders chips live to demonstrate slot-order failures (`no surface: check the slot order`), and expands **Which rule blocked it** to walk through rule strata and allomorph choices. Works cleanly in both light and dark themes. Gap: v1 shows one generated surface set at a time rather than a full multi-cell paradigm table.

### Writer

Out of scope: Writers drafting or spell-checking stories do not synthesize words from morphological templates or FieldWorks MSAs.
