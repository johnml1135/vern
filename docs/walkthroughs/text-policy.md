# Decide what counts as a word: Vern: Text Policy

For the Writer, Translator, Linguist or Academic whose text has web addresses, email addresses, #hashtags, @mentions or ALL-CAPS names in it, and who does not want Vern to mark them as misspelled. By the end you can see which of these PanGloss leaves alone, turn each on or off, edit the lists of word-joining characters, equivalent spellings and mixed-in languages, and see where each setting comes from. The pictures use the public Tamil sample grammar and its pinned PanGloss.

## Before you start

- Open the folder that holds your project files (File > Open Folder). Vern keeps the settings in that folder, in `.pangloss/text-policy.<language>.toml` (for the sample, `.pangloss/text-policy.ta.toml`).
- Pick a FieldWorks project (`Vern: Download Sample Grammar`, then pick the project).

## 1. Open the Text Policy

Open the Command Palette (`Ctrl+Shift+P`) and run **Vern: Text Policy (what counts as a word)**.

![The Text Policy list: one row per switch, each saying on or off and where the value comes from; the one just changed says this workspace's file](img/text-policy.light.png)
![The same in the dark theme](img/text-policy.dark.png)

If the project has more than one vernacular language, a short list comes first: pick the language whose policy you want to edit (the project's default language is marked). With one language there is no such step. The picker then edits `.pangloss/text-policy.<that language>.toml`.

**What you should see**

- The top line says which file is in force, for example `Text policy for ta: .pangloss/text-policy.ta.toml is in force`, or `no workspace file (PanGloss's defaults)`.
- One row per switch (Web addresses, Email addresses, #hashtags, @mentions, ALL-CAPS words and more). Each says `on` or `off` and `from PanGloss's default`, `from the language pack` or `from this workspace's file`.
- Below the switches, a **Lists** group: Word-joining characters, Equivalent spellings and Other languages mixed in. Each says what the list holds and where it comes from, and opens when you press Enter on it (step 3).
- Then rows you can read but not change here (language, Unicode form, capital letters). Change them in the file.

## 2. Turn a switch on or off

Select a row and press Enter. Vern writes only that one key to the file and makes the file if it does not exist yet. Your comments and other settings in a file you wrote by hand are kept.

**What you should see**

- The row now says `from this workspace's file`, and it has a small button to go back: it removes that key again (and the file, when nothing else is left in it).
- The words PanGloss marked are checked again with the new setting; you do not reload anything.
- The list is ready for your next choice at once, also while another project's grammar is still loading. That grammar gets the choice when it is up. If it then does not take a change, Vern says so and puts the file back to how it was before that change. Changes you made after it are undone too, and the message says how many. A file someone else changed meanwhile is left as it is.

**If it does not work**

- *"Fix .pangloss/text-policy.ta.toml, then try again."* The file is not a text policy Vern can rewrite safely (for example it is not valid TOML, or the switches are written in a form Vern does not edit). Nothing was written. Open the file from the last row of the list and fix it.
- *"Open the folder that holds your project files"*: Vern keeps the file in the first folder of the workspace, so open one.
- *"this PanGloss cannot show a text policy; update Vern"*: the PanGloss in use is older than v0.48.0.

A language other than the project's default is not the one PanGloss holds in this session. Its rows show only what the file itself sets (`on` or `off · set in this file`); a switch the file leaves out says `not set in this file`, and Vern does not work out a value for it: PanGloss decides that. Pressing Enter on such a row writes `true` for it, the same as for the default language. The top line says PanGloss applies the file once it has a session for that language. Your change stays in that file, also while a grammar is loaded: PanGloss turning the file down only because this session holds another language is not reported. This works without PanGloss running, and a file that cannot be read shows a warning row with the reason instead of switches.

## 3. Edit a list

Press Enter on **Word-joining characters**, **Equivalent spellings** or **Other languages mixed in**. The list opens in the same window:

- **Add** (the first row after *Back*): type the value in the box at the top and press Enter. For an equivalent spelling Vern asks four short questions, one after the other: a name for the rule, the spelling to replace, what to read it as, and a note for the next person (the note may be left empty).
- **Edit** (the pencil button on an equivalent spelling row): opens two short questions pre-populated with the current replacement (`to`) and note. For a rule from before, Vern writes `remove` plus `add` with the same `id` in one write; for a rule added in this file or in a full list, Vern updates the entry in place.
- **Reorder** (the up and down arrow buttons on **Other languages mixed in** rows): moves a language earlier or later in the order. Reordering replaces the language pack's list (using `replace` form, or keeping full-array form if the file already uses one); the line at the top and the button tooltips say so.
- Every value the list holds now is a row. Press Enter on one to take it out.
- A value this file removed from the list from before shows as a row too; press Enter on it to put it back. (For equivalent spellings that row is for reading only; put a rule back by editing the file.)
- **Use the list from before** drops this file's changes to the list.

Vern writes only what you changed, as an `add` and `remove` pair, so the language pack's own list still shows through. For example, adding `'` as a joiner writes:

```toml
[segmentation.joiners]
add = ["'"]
```

and an equivalent spelling with a note:

```toml
[normalization.equivalences]
add = [
  { id = "saltillo", from = "ʼ", to = "'", note = "epenthetic glottal" },
]
```

Taking out a value the file did not add (it comes from the language pack or PanGloss's default) writes `remove = ["..."]` instead. The window then shows what PanGloss holds after the change, with the list now saying `from this workspace's file`.

**If PanGloss refuses it**

Vern writes the value as you typed it and does not check it: what is allowed (how many values, what an equivalence must contain, whether an id is already taken) is PanGloss's to say. When PanGloss refuses the change, Vern shows PanGloss's own message, for example *"Vern: PanGloss did not take that change: ... The file is unchanged."*, and puts the file back as it was. It does that only for the file it just wrote, and only if the file still holds exactly what Vern wrote: if you or a `git pull` changed it meanwhile, Vern leaves it and says so. A refusal of another file (for example another language's) is shown too, once, and changes nothing. If PanGloss cannot be reached at that moment (it has stopped or is restarting), that is not a refusal: the file keeps your change. Adding a rule with an id that already exists is therefore refused by PanGloss, not replaced.

Vern does only the bookkeeping of its own delta: taking out a value this file added drops it from `add`, and adding a value this file removed drops it from `remove`. Two changes made quickly are written one after the other.

**Things to know**

- Comments you wrote inside a list's table stay under its header; they go only when the whole table goes (when you pick *Use the list from before*, or the last value is taken out).
- A list the file writes as a full array (`joiners = ["'"]`, `ordered = ["en", "ta"]`, `[[normalization.equivalences]]`, `equivalences = [...]`) or as a `replace` table is edited in place and keeps its form; emptying a full list writes `[]` so it still overrides the list from before, and *Use the list from before* removes the override. Forms Vern cannot rewrite safely (inline delta tables such as `joiners = { add = ["'"] }`, sub-tables such as `[[normalization.equivalences.add]]`, or entries that are not text) are shown with *written by hand in the file*; change those in the file.
- For a language other than the project's default, the list shows only what the file adds and removes (or its full list, when written as one). To remove a value of the list from before you type it; PanGloss does not check it until it has a session for that language.
- The order of **Other languages mixed in** is the order they are tried in. Use the up and down arrow buttons to change the order (replacing the pack's list), or edit the file.

## 4. Edit the file by hand, or share it

The file is plain text and meant to be shared with the team (commit it with your project). A change on disk (your editor, a `git pull`, deleting the file) is sent to PanGloss at once, with no reload. That includes a first pull that brings the `.pangloss` folder itself, and removing or replacing the folder. Use the last row, **Open .pangloss/text-policy.ta.toml**, to open it.

If PanGloss does not take what is on disk after a hand edit, a pull or an undo, Vern says so once, naming the file and giving PanGloss's own reason. For example, after saving `emails = "yes"`, where only `true` or `false` will do:

![A warning at the lower right that begins Vern: PanGloss did not take .pangloss/text-policy.ta.toml, with the rest of the line cut off](img/text-policy-refused.light.png)

![The same in the dark theme](img/text-policy-refused.dark.png)

The warning shows one line at first. Open the bell at the right end of the status bar to read all of it: PanGloss's reason names the key (`"non_word_rules.emails" must be a boolean`) and where it is in the file.

Vern leaves the file as you wrote it. Correct what the message names and save. The same text is not reported again until it has been out of the file. A file that is already wrong when the grammar starts (you reload the window, or a pull was made while VS Code was closed) is reported the same way once the grammar is up, and a restart of PanGloss does not report the same text again. Nothing is shown when PanGloss could not be asked (it has stopped or is restarting); the Vern output has that.

- A file whose `language` is not the project's language is refused by PanGloss; the others are still used. In the default language's file Vern warns about it. A file for another of the project's vernacular languages is waiting for a session of its own, so an edit to it on disk is only noted in the Vern output. If every file is refused, or you delete the last good one, Vern clears the policy PanGloss held, so a deleted file never stays in force.
- Only the first folder of the workspace is read, and never a file named for no language (`default`).
- A `[pack]` section in the file (a language pack to download) is shown but not downloaded.

## Numbers and other words with no letter

A number (`123`, `2026`) has no letter, so PanGloss's default policy says it is not a word: Vern draws nothing under it, does not count it as an unknown word, and the Words view lists it under **Not decided** with the reason *Words with no letter in them*. To have numbers checked like any other word, turn that row off in the list, or write:

```toml
[non_word_rules]
no_letter = false
```

![With no_letter = false a number is marked in a Tamil note and listed in Problems](img/text-policy-numbers.light.png)
![The same in the dark theme](img/text-policy-numbers.dark.png)

Problems says it `has a character Tamil does not use`. A word with no letter in it has a character, not a letter, to get wrong.

Morpheme Search is not affected: it never looks at a word with no letter.

## How the picture is made

The warning comes from the integration test "a text policy file PanGloss refuses after a hand edit is warned about once, and left as written (#660)".

`packages/vscode/test/integration/integration.test.ts` (test "Vern: Text Policy turns a switch on ...") runs the real pinned PanGloss on the public Tamil sample, opens the list, turns on **Email addresses**, asserts the file holds only that key and that the running PanGloss took it, takes the pictures, then deletes the file and asserts PanGloss gave the policy back. `packages/engine/test/live/tam-text-policy.test.ts` checks against a real PanGloss that a file for another language is refused and one for `ta` is taken, and that a joiner, an equivalence with a note and a mixed-in language written the way the list writes them are reported with source `workspace`. A second integration test ("... adds a word-joining character as a sparse delta ...") adds a joiner in the running editor and asserts the file holds only the `add` delta.

The numbers pictures come from the integration test "a number has no squiggle and is not an unknown word, until no_letter = false".

## Who this is for

### Writer

Writes a few hundred lines of Tamil, with the odd web link or `@name` pasted in. Opens the list, switches **Web addresses** and **@mentions** on, and the underlines on them go away. Years and verse numbers are never underlined. With two vernacular languages, picks the language first and edits its file without leaving the list; the change stays in that file and nothing says it was turned down. Works. Gap: for the language that is not the project's default, the list shows the file, not what PanGloss will use (PanGloss answers per language only in a later version, vern#536), so a switch the file does not set has no value shown. A hand edit that PanGloss refuses is said in a warning, and so is one already in the file when the grammar starts.

### Translator

A USFM book with references, footnote codes and names in capitals. Turns **ALL-CAPS words** on once and commits `.pangloss/text-policy.<language>.toml` so the whole team gets it. A pull that brings a file PanGloss refuses is said in a warning, and a first pull that brings the `.pangloss` folder is taken without a reload. Works. The language-pack baseline row says when a pack, not Vern, decided a value.

### Linguist

Reads the "from" column to know why a form was or was not marked. Adds `'` as a word-joining character, an equivalent spelling for the saltillo with a note (and edits its replacement or note in place with one write), and English as a language mixed in (reordering mixed-in languages with the arrow buttons, replacing the pack's list), edits hand-written full-array lists in place while keeping their form, and sees PanGloss's answer after each. Works. Gap: the characters PanGloss strips from the edge of a word (`strippable_edge_chars`) are not in the list, because the picker never showed them.

### Academic

Needs the same settings for every run of a count. Dates and page numbers are not among the unknown words, as before; the Words view now says why one is Not decided, and `no_letter = false` in the file has them checked. The file is plain text next to the corpus, so it can be kept with the results. Works. Gap: the answer does not yet record the policy in force in an exported report.
