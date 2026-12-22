# Pick a gloss or a morpheme from your dictionary

For someone writing interlinear text in FieldWorks Markdown's Rich Text Editor. At the end, a morpheme's form and gloss (and word class, if the example has that line) come from an entry of your own FieldWorks dictionary, and the file records which sense it was. The pictures use the public Tamil sample grammar.

## Before you start

- You need FieldWorks Markdown **0.3.0 or later**. The Rich Text Editor of 0.2.0 can lose content.
- Choose your project with **Vern: Pick FieldWorks Project**, and open your file in the Rich Text Editor. Until a project is chosen, the pick buttons do nothing.
- Say which languages your lines are in, on the line (`\mb-ta`, `\ge-en`) or once at the top of the file.

## 1. Open the list

Click a morpheme or its gloss in an example, then the small **▾** beside it (**Pick morpheme** or **Pick gloss**).

![The list of dictionary entries, சென் "go" first](img/fwmd-pickers-gloss.light.png)

**What you should see**

- A list that opens at once, titled with the project it reads, for example **Pick a gloss from tam**. While the grammar is still loading it says so, and the list fills when it is ready.
- The morpheme you clicked already typed in the box, without its joining `-` or `=`.
- Each entry with its form, gloss and word class. Type to look for another, by form or by gloss. PanGloss decides which entries match and in what order; a spelling close to yours is offered as **Did you mean ...?**.
- At most 50 entries; the last line says how many there are when there are more.

**If it does not work**

- **No open project has the language "..."**: the line's language is not one of your project's. Correct the tag, or add the other project to the `vern.grammarProjects` setting.
- **No FieldWorks project is chosen**: the project was closed. Pick it again.
- **The grammar could not be loaded** or **The dictionary could not be searched**: the line says why.
- You waited more than two minutes before choosing: FieldWorks Markdown no longer takes the answer. Click **▾** again.

## 2. Choose an entry

Press **Enter** or click the entry. **Esc** closes the list and changes nothing.

![The example with the picked morpheme and gloss](img/fwmd-pickers-picked.light.png)

**What you should see**

- The morpheme is now the form the list showed and the gloss is the entry's gloss. The `-` or `=` that joined the morpheme to its word stays.
- In **Source**, a `\sn` line under the example holds the picked sense's identifier. A `*` there is a morpheme with no sense.

**Look before you go on**

- The morpheme becomes the form the list shows, even when you wrote another form of the same entry: `செல்` becomes `சென்`. That is not always the headword you know from FieldWorks. Undo gives your line back; typing over a morpheme removes its sense.
- A gloss of several words is written with its spaces taken out. Put periods between the words yourself, which removes the sense; this is a gap, listed below.
- The gloss is in the language PanGloss reads glosses in, whichever language the line says.
- An entry with no sense, such as a word you added as a root in Vern, can be picked; it records no sense.

## In the dark theme

![The list, dark](img/fwmd-pickers-gloss.dark.png)

![The result, dark](img/fwmd-pickers-picked.dark.png)

## Who this is for

### Linguist

Ana glosses examples from a project with 3,000 to 30,000 entries. She can reach any entry by form or gloss without opening FieldWorks, and the sense goes with it. The gaps:

- Picking a gloss also replaces the morpheme she wrote with the form the list shows, where FieldWorks would keep the form used in the word.
- That form can be another of the entry's forms than its headword (`சென்` for the headword `செல்`), and the list does not show the headword.
- FieldWorks Markdown squeezes the spaces out of a gloss of several words, so `some people` is written `somepeople`.
- The gloss cannot be asked for in the line's analysis language.
- With two open projects that share an analysis language, **Pick gloss** reads the chosen project, even on a line of the other language. The title says which.
- The sense already recorded is not highlighted: FieldWorks Markdown does not say which it is.
- There is no picker for a link to a dictionary entry.

### Writer

Mwajuma does not write glosses, so these lists are rarely in her way, and nothing changes in her text unless she picks. Gaps for her: before a project is chosen the **▾** button does nothing and says nothing, and the message about a language names a setting.
