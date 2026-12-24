# Find a morpheme by form, gloss, feature, or slot

For a Linguist looking up an affix by gloss, a Translator who half-remembers a root, or an Academic filtering by slot. By the end you can find any morpheme in your grammar from the Search box—even with a typo—check its senses and features, and pick the exact sense to search across your files. The pictures use the public Tamil sample grammar (`vern-sample.pin.json`).

## Before you start

- A FieldWorks project is open (**Vern: Pick FieldWorks Project** or **Vern: Download sample grammar**).
- The **Search** view is open in the Vern sidebar.

## 1. Type a form, gloss, or feature

Click into the Search box and type part of what you remember—a vernacular form (or allomorph), a gloss (such as `past` or `3SG`), or a feature label (such as `vform:inf`). Use the **Match Case** (`Aa`) and **Whole Word** toggles inside the box when needed, or narrow the list using the **Kind**, **Category**, and **Slot** filters below it.

![Find a Morpheme dropdown in the light theme showing "Did you mean INF?", Kind/Category/Slot filters, and small-caps features](img/find-a-morpheme.light.png)

**What you should see**

- Each row is **one sense**: the morpheme form in fern green (with any distinct citation form beside it), its gloss, badges for kind, category, and slot, allomorphs, and inflectional features in **small caps** (with a dotted underline when an abbreviation is outside PanGloss's standard Leipzig list).
- Hover a feature abbreviation to see its full name, or enable `vern.morphemes.showFullFeatureNames` to show full names inline.
- Hover or arrow to a row to preview the full entry card with that sense highlighted.
- If nothing matches literally and PanGloss finds a close spelling (weighted by your active keyboard), a clickable **Did you mean ...?** row appears at the top of the list.
- Each filter dropdown (**Kind**, **Category**, **Slot**) shows only the values present in the current matches with their counts; picking a filter works even when the box is empty.

**If it does not work**

- **"No lexicon is loaded"**: open a FieldWorks project first.
- **No matches or suggestion**: clear one of the Kind/Category/Slot filters or turn off **Match Case** / **Whole Word**.

## 2. Pick a sense and search your files

Press **Enter** on a highlighted row (or click it) to add that sense as a chip, then press **Search** (or **Enter** in the box). Vern searches your workspace and groups results by file.

- Picking an affix narrows the search to that affix sense's MSA.
- Picking a root narrows the search to that specific sense.
- The list offers stems you added in Vern too; picking one lists every word built on it. Typing a word class or a meaning and pressing **Search** does not look at those stems yet, and the results say so ([#707](https://github.com/johnml1135/vern/issues/707)).
- In a narrow sidebar, each result row keeps the found word readable up to most of the row and cuts the analysis first; file count badges stay unclipped. Hovering a row shows both the full word and the full analysis ([#586](https://github.com/johnml1135/vern/issues/586)).

## In the dark theme

![Find a Morpheme dropdown in the dark theme](img/find-a-morpheme.dark.png)

## Who this is for

### Linguist

Ana looks up an affix by partial gloss (`past`) or feature (`vform:inf`), inspects its allomorphs and small-caps features (hovering unfamiliar abbreviations for their full form and checking the entry card), and picks the exact sense so her corpus search does not mix homophonous senses. Works on `tam`-sized grammars in ~20 ms per keystroke. Gap: when `matchedField` is `allomorph` or `feature`, PanGloss sends spans without naming the array index, so Vern chooses the best-fitting item on the client; non-standard feature abbreviations without a grammar-defined full form only show that they are non-standard.

### Translator

She half-remembers a Tamil root or suffix and mistypes a letter (such as `கிறாண்` instead of `கிற` or `நடந்த்` instead of `நடத்து`). PanGloss weights nearby edits using her active keyboard and offers **Did you mean ...?** at the top so one click runs the intended lookup without knowing FieldWorks GUIDs or regex syntax. Works. Gap: v1 searches without transliteration or script conversion (Latin queries do not match Tamil forms).

### Academic

Dr Rao opens the **Slot** (or **Category** / **Kind**) filter with an empty box or a broad query, sees every slot present with exact counts (`medial-tense`, `terminal-PNG`, etc.), and picks one morpheme sense at a time so corpus counts measure one sense cleanly. Works. Gap: choosing multiple filter values at once (multi-select OR within Slot) is not in v1.

### Writer

Writers who only spell-check a draft do not need morpheme filters; the Search box still accepts plain text or picked chips without exposing GUIDs.
