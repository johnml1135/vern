# See why a word is where it is, and change the rule

For a Translator, a Writer or a Linguist who looks at the Words view and asks "why is this word not simply Unknown, or Accepted?". At the end you know which letters or which rule put a word in its place, and you have told Vern the word is fine, ignored it, added it as a root, or changed the text-policy rule that caught it. The pictures use the public Tamil sample grammar and the generated test folder.

PanGloss decides where each word goes. Vern shows its answer in plain words and does not work it out again.

## Before you start

- Open the folder with your texts, pick the project, and open **Words** (the Vern icon in the side bar). See [Every unrecognized word of a folder](folder-unknown-words.md).

## 1. Open a word to see why

The groups are the same as before (**Unknown**, **Accepted**, **Other language**, **Ignored**, and **Not decided** when a word is in it). Some words carry a short reason after their name, for example `another script`, `characters the grammar lacks` or `damaged text`. Open a word: the first lines say why, and the files follow.

![A word of another script opened in the Words view: the first lines give the reason (another script) and which script its letters are in](img/words-buckets.light.png)

**What you should see**

- The first line: `Reason: <the reason>`.
- Then the facts PanGloss gave, in words: `Letters h, t, p are in the Latin script` (one line per script); `Letters the grammar does not have: "x" (letter 3)`; `letter 2 is a ligature character from an old encoding: U+FB01`; `Look-alike letters: "а" (letter 2, Cyrillic) for "a" (Latin)` with `With those swapped the word is "tay"`; `Close to: kati (1 edit)`.
- Letters are counted from 1.
- For a word a text-policy rule caught, a line `Rule: Web addresses` with the rule's name as **Vern: Text Policy** shows it.

![The same in the dark theme](img/words-buckets.dark.png)

The editor's Quick Fix menu stays as it was: it offers the word, the form and what it means, and gives no reasons.

## 2. Copy the reason and evidence

Point at a word (or at one of its reason lines) and press the copy icon, or right-click and choose **Copy Reason and Evidence**. The clipboard gets plain text you can paste into an issue, a report or a message to a consultant:

```
Word: ahead
Found: 3 times in 2 files
Reason: another script
Bucket: other-script
Letters a, h, e, d are in the Latin script
```

`Bucket:` and `Rule id:` (when there is one) are PanGloss's own ids, so a grammar fix can quote them. The other lines are the ones the tree shows.

## 3. Count by reason and show one

Point at a group (**Unknown**, **Other language**...) to see its words and tokens per reason in the tooltip, for example `Another script: 12 words, 40 tokens; Characters the grammar lacks: 3 words, 5 tokens`. The list-filter button in the view's title bar (**Vern: Filter Words by Reason**) lists every reason with its word and token counts; choose one and the view shows only those words, and the line under the title names the reason. Groups with no word of that reason are hidden while the filter is on. Choose **Every reason**, or press **Clear Words Filter**, to see all again. While PanGloss is still checking, the picker says its counts are so far. It works together with the text filter.

![The reason picker in the light theme: one line per reason with its word and token counts](img/words-bucket-picker.light.png)

![The reason picker in the dark theme: one line per reason with its word and token counts](img/words-bucket-picker.dark.png)

![The Words view narrowed to one reason, light theme: only that reason's words, the line under the title naming it, and the Copy Words of This Reason button in the title bar](img/words-bucket-filter.light.png)

![The Words view narrowed to one reason, dark theme](img/words-bucket-filter.dark.png)

**If it does not work**

- The picker lists only reasons that have words after the text filter and the language choice.
- A reason is shown in the words of the row (`another script`), the same words as after the word's name in the tree, with a capital.

### Copy the words of one reason

While a reason filter is on, a second button appears in the title bar (**Vern: Copy Words of This Reason**, the clipboard icon). It copies every word the view shows, one line per word, tab-separated so a spreadsheet takes the columns: the word, the reason, PanGloss's bucket id, the rule id (empty when there is none) and the tokens.

```
ahead	Another script	other-script		3
```

A word that starts with `=`, `+`, `-` or `@` gets a leading apostrophe, as in the TSV, so a spreadsheet does not run it as a formula. The list is exactly the shown words: the text filter and the language choice apply, and the order is the tree's (most tokens first). Without a reason filter the command says to choose a reason first.

## Share or sort by reason: the word report

**Vern: Word Report** now has a `## Reasons` table (reason, words, tokens; PanGloss's reasons, biggest first) and a Reason column in its top-words table. A line under the Reasons table says how many words have no reason yet (not checked, or no verdict). When a report covers more than one language, the total table is followed by one `### <Language>` table per language (with that language's own words-without-a-reason line when it has any; a language with no words is skipped, and a single-language report does not repeat the table). **Save Word Report Counts as TSV** has the columns `language, word, status, tokens, files, reason, bucket, rule id` (the last three are new, added at the end so a sheet that reads the first five columns keeps working), so a linguist can sort or filter a whole project by reason in a spreadsheet. The report reads PanGloss's verdicts as the Words view holds them; it does not bucket anything itself.

## 4. Decide

Point at a word in **Unknown** or **Not decided**:

- **This word is fine** adds it to the accepted words (the same choice as in the editor).
- **Ignore Word** puts it on the ignored words.
- **Add Root** asks only for the part of speech, then saves the word as a root in `.pangloss/` and asks PanGloss to take it, the same as **Vern: Add Root**. The message says what PanGloss answered. Adding a stem you already added for that class changes nothing. It works on words of the project you picked; for another project's word Vern tells you to pick that project first.

### Decide on many words at once

After a new text comes in there may be dozens of names, loan words, or roots of the same class. In **Unknown** (or **Not decided**), click the first word, then Shift-click the last (or Ctrl-click words one by one), right-click any of them and choose **This word is fine**, **Ignore Word** or **Add Root**.

For **This word is fine** and **Ignore Word**, Vern lists the words, all ticked, and its title says how many it will update. Untick any that do not belong and press Enter. Escape writes nothing. Words from different projects are shown with their project name and written once per language list (`.pangloss/word-lists.<language>.toml`). One message says how many words were updated, and the view rechecks them once per language list.

![The list of selected words to ignore, all ticked, with the count in the title](img/words-decide-checklist.light.png)

![The same in the dark theme](img/words-decide-checklist.dark.png)

For **Add Root**, select several words:

![Four words selected in the Unknown group](img/words-add-roots-select.light.png)

![The same in the dark theme](img/words-add-roots-select.dark.png)

First choose the part of speech, once for all of them. It is the same list as for one word.

![The class list](img/words-add-roots-class.light.png)

![The class list in the dark theme](img/words-add-roots-class.dark.png)

Then Vern lists the words, all ticked, and its title says how many it will add and to which class. Untick any that do not belong and press Enter. Escape adds nothing.

![The list of words to add, all ticked, the title giving the count and the class](img/words-add-roots-confirm.light.png)

![The same in the dark theme](img/words-add-roots-confirm.dark.png)

**What you should see**

- One message when it is done: how many words were added and to which class. A word PanGloss cannot use is named with PanGloss's reason. When the message is long, the whole of it is in **Output > Vern Roots**.
- The added words leave **Unknown** once the view has checked the words again. It checks once, after the last word.

![The message after adding, and the words gone from Unknown](img/words-add-roots-done.light.png)

![The same in the dark theme](img/words-add-roots-done.dark.png)

**If it does not work**

- "Saved, but PanGloss cannot use ...": the word is in the roots file and adds nothing to the grammar. The reason says why. If it is about the word, change or remove it in `.pangloss/roots.<language>.json`. The file can be committed for the team: a change on disk (your editor, a `git pull`, a `.pangloss` folder that arrives or is replaced) is sent to each running grammar at once, and removing the file or the folder takes its roots back. A file Vern cannot read changes nothing until it is fixed.
- "Saved, but PanGloss could not be asked ...": PanGloss stopped or took too long. Keep the root: PanGloss reads the roots file at its next start.
- "Not added: ...": the roots file could not be written, for the reason given.
- "nothing was added": PanGloss could not be started. Nothing was written.
- Selected rows that are not in **Unknown** or **Not decided** are left out, and the list's title says how many (with only one such word selected, the class list or message says it). For **Add Root**, words of a project other than the one you picked are also left out.
- **This word is fine**, **Ignore Word** and **Add Root** work on all the selected rows. **Copy**, the wrong-script fix and **Edit Policy Rule** act on the one row you clicked.

For a word a policy rule caught, **Edit Policy Rule** (the law-scales icon on the word or on its `Rule:` line) opens **Vern: Text Policy** with that rule's switch highlighted. Press Enter to flip it, or Escape to leave. Turning a rule off makes the words it caught go through the grammar again (the same recheck as after any Text Policy change, [Decide what counts as a word](text-policy.md)).

### Fix a look-alike word in every file

When PanGloss's answer for a word carries a fix (the letters it swapped and the word that results), the row also has **Fix Look-alike Letters in All Files** (the replace-all icon on the word, or right-click). Vern shows one line per place, ticked: the file with line and column, and the line. The title names the swap as PanGloss gave it, for example `Replace "tay" with "tay": а (Cyrillic, U+0430) → a (Latin, U+0061)`. Untick a place to keep it, press Enter to change the rest. Vern then replaces the word with the word in PanGloss's fix (the one the row's `With those swapped the word is ...` line shows), in one edit. Vern does not save: every changed file is left with unsaved changes, as after a rename in VS Code, and a message says how many places in how many files changed. **Undo** in a file reverts it there. Save the files and the Words view reads them again, and the word moves.

- Only the places the view lists are offered. A word keeps at most 100 places; if it has more, the preview says how many are not listed. Run the action again after saving.
- A place is left alone, and counted in the message, when its file has unsaved edits (also when you typed while the preview was open), when the text there is no longer that word, or when the file is FieldWorks data (Vern never writes to a FieldWorks project).
- A word PanGloss gave no fix for has no action. Vern does not guess a replacement.

![The preview: the title names the swapped letter and both scripts, and each ticked line gives the file, line and column](img/words-fix-script-preview.light.png)

![The same in the dark theme](img/words-fix-script-preview.dark.png)

![After Enter: both files are changed and left unsaved, shown by the dot on each tab](img/words-fix-script-done.light.png)

![The same in the dark theme](img/words-fix-script-done.dark.png)

**If it does not work**

- No reason lines: Vern has not finished checking. Wait for the line under the title to stop saying "Checking words...".
- **Fix Look-alike Letters in All Files** is missing: PanGloss gave no fix for the word (the row's reason lines say which letters it found, if any).
- **Edit Policy Rule** is missing: the word was not decided by a text-policy rule (letters, script and near-miss reasons are not switches).
- **Add Root**: no workspace folder is open to keep the root in. Vern says so.

## Who this is for

### Translator

At the keyboard: names and loan words in a book. A word marked `another script` or `not a word (a policy rule)` is not accused of being a typo, and she sees which rule did it. She can turn a rule off in the same place. The first line now says `Reason:` and no tool name.

### Writer

At the keyboard: a few drafts. `damaged text` and `look-alike letters` tell her a pasted letter is wrong, with the letter named. The row now has the fixed spelling as one action over all files, with a preview of the places she can untick (vern#538). Adding roots is not her job; the list and Escape keep a stray multi-selection from writing anything.

### Linguist

At the keyboard: checking what the grammar and policy do. The bucket and the letters are what she needs. With a new corpus she selects the new nouns and adds them in one step (gap 5), and selects a batch of names or loan words to mark them fine or ignore them together (gap 12); she would like to give glosses when adding roots. On a project with two vernaculars, the word report now gives one Reasons table per language under the total (vern#555). The raw rule id is not shown for script and near-miss reasons (it adds nothing to the bucket); Copy now puts the raw rule id and bucket id on the clipboard for filing an issue.

### Academic

At the keyboard: counting and citing. She copies a word's reason and evidence, sees words and tokens per reason in the picker and tooltip, and gets a Reason column and per-reason totals in the word report and its TSV (vern#544). She copies a whole reason's list from the title bar (vern#545).

### Persona gaps

1. The reason words (`characters that do not fit the grammar`, `not a word (a policy rule)`) are still short and technical for a Writer; plainer wording needs her review.
2. ~~A wrong-script word has no one-click fix in the Words view~~ Done (vern#538). Still open: the preview lists places one per line, not grouped by file, and has no "change the first N" or "this file only"; a word with more than 100 places needs the action run twice; a person must save each file herself, so the Words view stays unchanged until she does.
3. ~~Copy a word's reason~~ Done (vern#539): the copy action.
4. ~~Counts per bucket and a filter~~ Done (vern#540).
5. ~~**Add Root** asks for the class once per word~~ Done (vern#541): select several words. There is still no gloss field here.
6. The counts under a group are in its tooltip and the picker, not a visible row. A visible count row wants a design decision. (Tokens per reason: done, vern#544.)
7. ~~The word report and its TSV have no reason column or per-reason count~~ Done (vern#544).
8. ~~Copy is one word at a time~~ Done (vern#545): Copy Words of This Reason.
9. The copied list has no header row and no word list of the files; a consultant who wants places must use the word report. The list is tab-separated only; there is no "copy as Markdown" or file save.
10. ~~The word report's Markdown lists reasons over all languages together; a per-language reason table is not there (the TSV has the language column).~~ Done (vern#555): multi-language word reports keep the total `## Reasons` table and add one `### <Language>` table per language (a single-language report is unchanged).
11. The copy button appears only with a reason filter on; a linguist who has not found the filter will not find it. Gap 6's count row would also help here.
12. ~~**This word is fine** and **Ignore Word** act on one row even when several are selected~~ Done (vern#570): select several words and untick any to leave out.
13. Adding many words cannot be cancelled once the list is confirmed.
14. If another project is picked while words are being added, the remaining words are not added and the reason given is wrong.
15. There is no way in the Words view to take a batch back; the roots file is edited by hand.
