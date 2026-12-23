# Pick a gloss or a morpheme from your dictionary

For someone writing interlinear text in FieldWorks Markdown's Rich Text Editor. At the end, a gloss (and word class, if the example has that line), or a morpheme with its gloss, comes from an entry of your own FieldWorks dictionary, and the file records which sense it was. The pictures use the public Tamil sample grammar.

## Before you start

- You need FieldWorks Markdown **0.3.0 or later**; use 0.5.0 or later, which installing Vern brings with it, and read [what editing there changes in your file](fwmd-writing-systems.md#3-look-at-the-page).
- Opening on the recorded sense, and reading the project of the example's language on a gloss pick, need **0.4.0 or later**. With 0.3.0, the line you clicked decides the project.
- Choose your project with **Vern: Pick FieldWorks Project**, and open your file in the Rich Text Editor. Until a project is chosen, the pick buttons do nothing or are not shown.
- Say which languages your lines are in, on the line (`\mb-ta`, `\ge-en`) or once at the top of the file.

## 1. Open the list

Click a morpheme or its gloss in an example, then the small **▾** beside it (**Pick morpheme** or **Pick gloss**). The Category cell, when the example has that line, has the same button as the gloss.

![The list of dictionary entries, சென் "go" first](img/fwmd-pickers-gloss.light.png)

**What you should see**

- A list that opens at once, titled with the project it reads, for example **Pick a gloss from tam**. While the grammar is still loading it says so, and the list fills when it is ready.
- The morpheme you clicked already typed in the box, without its joining `-` or `=`.
- When the file already records a sense for that morpheme, the list opens on its row, if the row is among those shown. **Enter** keeps it.
- Each entry with its form, gloss and word class. When the entry's headword differs from the form and the project records it as a citation form, it is shown in brackets. Type to look for another, by form or by gloss. PanGloss decides which entries match and in what order; a spelling close to yours is offered as **Did you mean ...?**.
- At most 50 entries; the last line says how many there are when there are more.

**If it does not work**

- **No open project has the language "..."**: the example's language (that of its `\mb` line, or else its `\tx` line), which says whose dictionary to read, is not one of your projects'. Correct the tag, or select the **+** button on that line (**Enter** does the same) to add the FieldWorks project that has the language ([add a second project](add-a-second-project.md)), then click **▾** again. The project you had stays.

![The message that no open project has the language, offering to add a project](img/fwmd-pickers-no-language.light.png)

![The same, dark](img/fwmd-pickers-no-language.dark.png)

- **No FieldWorks project is chosen**: the project was closed. Pick it again.
- **The grammar could not be loaded** or **The dictionary could not be searched**: the line says why.
- You changed the morpheme while the list was open, or, with FieldWorks Markdown 0.3.0, waited more than two minutes: the pick is not written. Click **▾** again.

When a sense is already recorded, the list opens on it:

![The list opened on the recorded sense, its second row](img/fwmd-pickers-recorded.light.png)

![The same, dark](img/fwmd-pickers-recorded.dark.png)

## 2. Choose an entry

Press **Enter** or click the entry. **Esc** closes the list and changes nothing.

![The example with the picked gloss beside the morpheme as it was written](img/fwmd-pickers-picked.light.png)

**What you should see**

- After **Pick gloss**, the gloss is the entry's gloss and your morpheme stays as you wrote it.
- After **Pick morpheme**, the morpheme is also written as the form the list showed. The `-` or `=` that joined it to its word stays.
- In **Source**, a `\sn` line under the example holds the picked sense's identifier. A `*` there is a morpheme with no sense.

**Look before you go on**

- A gloss of several words is written with periods between them, so `some people` is written `some.people`, and `mother-in-law` is written `mother.in.law`.
- **Pick morpheme** writes the form the list shows, even when you wrote another form of the same entry, and that form may not be the headword.
- If the sense has no gloss, **Pick morpheme** writes the form and records no sense, because the gloss on your line may belong to another one.
- The gloss is in the language PanGloss reads glosses in, whichever language the line says.
- An entry with no sense, such as a word you added as a root in Vern, can be picked; it records no sense.

## In the dark theme

![The list, dark](img/fwmd-pickers-gloss.dark.png)

![The result, dark](img/fwmd-pickers-picked.dark.png)

## Who this is for

### Linguist

Ana glosses examples from a project with 3,000 to 30,000 entries. She can reach any entry by form or gloss without opening FieldWorks, and the sense goes with it. The gaps:

- **Pick morpheme** writes the form the list shows, which can differ from the form she wrote ([#642](https://github.com/johnml1135/vern/issues/642)).
- An entry with no citation form shows no headword, only the form the list gives it ([#642](https://github.com/johnml1135/vern/issues/642)).
- A recorded sense that is not among the 50 rows shown is not highlighted ([#643](https://github.com/johnml1135/vern/issues/643)).
- The gloss is not asked for in the line's analysis language ([#641](https://github.com/johnml1135/vern/issues/641)).
- With two open projects that share the example's vernacular language, the chosen one is read. The title says which.
- With FieldWorks Markdown 0.3.0, a pick made after two minutes is dropped without saying so.
- There is no picker for a link to a dictionary entry.
- From the message about a language she can pick another project, which replaces the chosen one; keeping both still takes the `vern.grammarProjects` setting ([#607](https://github.com/johnml1135/vern/issues/607)).

### Writer

Mwajuma does not write glosses, so these lists are rarely in her way, and nothing changes in her text unless she picks. If she clicks **▾** on an example in a language she has no open project for, the **+** button adds one and keeps hers. Gaps for her: before a project is chosen the **▾** button does nothing and says nothing, and picking a project from the message about a language makes it the chosen project, which a Writer may not expect ([#607](https://github.com/johnml1135/vern/issues/607)).
