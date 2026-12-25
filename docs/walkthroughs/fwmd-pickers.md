# Pick a gloss or a morpheme from your dictionary

For someone writing interlinear text in FieldWorks Markdown's Rich Text Editor. At the end, a gloss (and word class, if the example has that line), or a morpheme with its gloss, comes from an entry of your own FieldWorks dictionary, and the file records which sense it was. The pictures use the public Tamil sample grammar.

## Before you start

- You need FieldWorks Markdown **0.5.1 or later**, which installing Vern brings with it. Read [what editing there changes in your file](fwmd-writing-systems.md#3-look-at-the-page).
- Choose your project with **Vern: Pick FieldWorks Project**, and open your file in the Rich Text Editor. Until a project is chosen, the pick buttons do nothing or are not shown.
- Say which languages your lines are in, on the line (`\mb-ta`, `\ge-en`) or once at the top of the file.

## 1. Open the list

Click a morpheme or its gloss in an example, then the small **▾** beside it (**Pick morpheme** or **Pick gloss**). The Category cell, when the example has that line, has the same button as the gloss.

![The list of dictionary entries, செல் "go" first](img/fwmd-pickers-gloss.light.png)

**What you should see**

- A list that opens at once, titled with the project it reads, for example **Pick a gloss from tam**. While the grammar is still loading it says so, and the list fills when it is ready.
- The morpheme you clicked already typed in the box, without its joining `-` or `=`.
- When the file already records a sense for that morpheme, the list opens on its row. If that sense falls outside the first 50 matches, Vern fetches it by identifier and places it at the top of the list without reordering the other rows. **Enter** keeps it.
- Each entry shows its headword (citation form or lexeme form, with its homograph number when above zero), gloss, and word class. When the matched form differs from the headword (such as an allomorph or an affixed form), it is shown in brackets. On **Pick gloss**, Vern asks PanGloss for the gloss in the line's analysis language; if a sense falls back to a different writing system, that tag is shown in square brackets beside the gloss. Type to look for another, by form or by gloss. PanGloss decides which entries match and in what order; a spelling close to yours is offered as **Did you mean ...?**.
- At most 50 search matches; the last line says how many there are when there are more.

**If it does not work**

- **No open project has the language "..."**: the example's language (that of its `\mb` line, or else its `\tx` line), which says whose dictionary to read, is not one of your projects'. Correct the tag, or select the **+** button on that line (**Enter** does the same) to add the FieldWorks project that has the language ([add a second project](add-a-second-project.md)), then click **▾** again. The project you had stays.

![The message that no open project has the language, offering to add a project](img/fwmd-pickers-no-language.light.png)

![The same, dark](img/fwmd-pickers-no-language.dark.png)

- **No FieldWorks project is chosen**: the project was closed. Pick it again.
- **The grammar could not be loaded** or **The dictionary could not be searched**: the line says why.
- You changed the morpheme while the list was open: the pick is not written. Click **▾** again.

When a sense is already recorded, the list opens on it:

![The list opened on the recorded sense, its second row](img/fwmd-pickers-recorded.light.png)

![The same, dark](img/fwmd-pickers-recorded.dark.png)

## 2. Choose an entry

Press **Enter** or click the entry. **Esc** closes the list and changes nothing.

![The example with the picked gloss beside the morpheme as it was written](img/fwmd-pickers-picked.light.png)

**What you should see**

- After **Pick gloss**, the gloss is the entry's gloss and your morpheme stays as you wrote it.
- After **Pick morpheme**, the morpheme is written as the entry's lexeme form. The `-` or `=` that joined it to its word stays (and an affix marker from PanGloss is kept when the cell had none).
- In **Source**, a `\sn` line under the example holds the picked sense's identifier. A `*` there is a morpheme with no sense.

**Look before you go on**

- A gloss of several words is written with periods between them, so `some people` is written `some.people`, and `mother-in-law` is written `mother.in.law`.
- **Pick morpheme** writes the entry's lexeme form when PanGloss supplies one (for example `செல்` instead of the allomorph `சென்`), keeping the line's joining `-` or `=` (and preserving PanGloss's affix marker when picking into an unhyphenated cell).
- If the sense has no gloss, **Pick morpheme** writes the form and records no sense, because the gloss on your line may belong to another one.
- **Pick gloss** asks for the gloss in the line's analysis language and writes that language's gloss when available; when PanGloss falls back to another language, the tag appears in square brackets in the list.
- If **Pick gloss** chooses a sense whose entry differs from PanGloss's exact match for the written morpheme, Vern still writes the pick and `\sn`, and shows a non-blocking information hint.
- An entry with no sense, such as a word you added as a root in Vern, can be picked; it records no sense.

## In the dark theme

![The list, dark](img/fwmd-pickers-gloss.dark.png)

![The result, dark](img/fwmd-pickers-picked.dark.png)

## Who this is for

### Linguist

Ana glosses examples from a project with 3,000 to 30,000 entries. She can reach any entry by form or gloss without opening FieldWorks, and the sense goes with it. The gaps:

- **Pick morpheme** does not send a gloss language, because FieldWorks Markdown's picker request only gives the morpheme line's vernacular language for that cell.
- With two open projects that share the example's vernacular language, the chosen one is read. The title says which.
- There is no picker for a link to a dictionary entry.
- From the message about a language she can pick another project, which replaces the chosen one; keeping both still takes the `vern.grammarProjects` setting ([#607](https://github.com/johnml1135/vern/issues/607)).

### Writer

Mwajuma does not write glosses, so these lists are rarely in her way, and nothing changes in her text unless she picks. If she clicks **▾** on an example in a language she has no open project for, the **+** button adds one and keeps hers. Gaps for her: before a project is chosen the **▾** button does nothing and says nothing, and picking a project from the message about a language makes it the chosen project, which a Writer may not expect ([#607](https://github.com/johnml1135/vern/issues/607)).
