# Every unrecognized word of a folder

For a Translator or a Writer who has a whole book (27 to 66 files) or a folder of drafts and wants one list of every word the grammar does not recognize, with where each one is. At the end you have gone through the list, fixed the typos in the files, and told Vern which words are fine. The pictures use the public Tamil sample grammar and a generated folder of 3,000 files.

Spell check marks the file you have open. This list covers every file in the folder, open or not.

## Before you start

- Open the folder with your texts in VS Code and pick the project (**Vern: Pick FieldWorks Project**). The Tamil sample works if you have none.
- Open the Vern icon in the side bar and open **Words**. Vern reads every file in the folder the first time. A folder of 3,000 files takes about a minute.

## 1. Find the Unknown group

Under your language you will see the groups **Unknown**, **Accepted**, **Other language** and **Ignored**. **Unknown** is open already.

![The Words view: the Unknown group lists each word with how many times it occurs and in how many files](img/folder-unknown-words.light.png)

**What you should see**

- **Unknown** says how many words and how many occurrences it holds.
- Each word shows its count and its files: `3 in 2 files`. The most frequent words come first. Typos are usually the words with 1 or 2 occurrences; names and new words are the ones that come back.
- The line under the list says how many words and files Vern read. If it says "raise vern.words.maxWordforms" or "raise vern.search.maxFiles", the folder was bigger than the limits, and the list is not complete.

## One book at a time

The Unknown group is one list for the whole folder. To see the unrecognized words of one book, right-click the book's folder in the Explorer and choose **Vern: Word Report**. It lists that folder's unknown words, with their first places, and its counts file (**Save counts as TSV**) has every word of the folder with its tokens and files, so a book's words can be sorted and filtered in a spreadsheet. If your book is in one folder with the others, move or copy its files into their own folder first. Vern does not group the Words list by file: a Translator who needs it files an issue with the folder layout they have.

**If it does not work**

- Files you add, change, rename or delete outside VS Code (a terminal, a file manager, `git checkout`) show up in the list about a second after the last change, with no refresh. While the Words view is hidden, nothing is read; it reads again when you open it. A folder that appears with folders inside it (copied in, or made in one step) is read when it appears. Files added later to a folder inside a new folder may not show up: click Refresh.
- "Not read yet": click **Refresh** (the circling arrow) at the top of the view.
- A file is missing: it is bigger than `vern.search.maxFileSizeMB`, or it is not a text file Vern reads. **Vern: Word Report** lists the files it skipped.
- Words that are not your language are in **Other language**, not in Unknown.

## How much of the folder the grammar knows

The line under the title of the Words view says how many of your words the grammar knows: `92% known`. The title has no text beside it, because its four buttons fill the side bar at its usual width.

![The message line under the Words title names the known share of the folder](img/words-known-share.light.png)

**What you should see**

- The line leads with the share, then the language when you picked one, then the filter when one is set: `92% known · Tamil · /^ta/ (ignore case). Searched 3,000 of 3,000 words in 3,000 of 3,000 files.` Each is said once, and the lead is short enough to read at the side bar's usual width.
- The percent counts occurrences (tokens), not distinct words, and is rounded down, so `100%` means every word.
- It is the Accepted words over the Accepted and Unknown ones, for all languages of the folder. Words in another script (they stay under **Other language**) and words you told Vern to ignore are not counted either way. A filter in the box does not change it.
- The same rules as the language item in the status bar for the open file, so a file and its folder can be compared.

![The same line in the dark theme](img/words-known-share.dark.png)

**If it does not work**

- No percent while Vern reads or checks the words. It appears when the list is complete.
- "spell check is off": setting `vern.spell.enabled` is off, so no word is checked. Turn it on to see the share.
- "Partial: 92% known, 40,000 of 52,000 words": the folder had more distinct words than `vern.words.maxWordforms` allows, so the share is only of the words Vern checked. Raise the setting, as the line under the list says.

## 2. See where a word is

Click the arrow beside a word. It opens into one line per file, the file with most occurrences first: the file name and the line of the first occurrence (`corpus/012/text-0245.txt:1`), and how many times the word is in that file.

Click a line: the file opens with the word selected.

**What you should see**

- The word, highlighted, in its file.
- For a word that occurs many times, Vern remembers the line of the first 100 occurrences. A file beyond those opens at its top; the file's count is still exact.

## 3. Decide what to do with a word

Point at a word in the list. Buttons appear (a word opens into its reason and its files too; see [See why a word is where it is](words-buckets.md)):

- **This word is fine** for a word that is correct (a name, a new word). It goes into the accepted words of `.pangloss/word-lists.<language>.toml` in your folder.
- **Ignore Word** for a word you do not want listed (a code, a foreign name). It goes into the ignored words of `.pangloss/word-lists.<language>.toml`.

Both are the same choices as in the spell check's quick fix menu, and the word leaves the Unknown group at once. You can also select several unknown words (Shift-click or Ctrl-click) and run **This word is fine** or **Ignore Word** on all of them at once, with a list to untick any to leave out. A typo is fixed in the file instead: click its line, correct the word, save. The list updates for the files you saved.

![The same list in the dark theme](img/folder-unknown-words.dark.png)

**If it does not work**

- Nothing changes after Add or Ignore: the folder has no `.pangloss` folder you can write to. Vern says so in the Output panel (Vern).

## Who this is for

### Translator

At the keyboard: finishing a book before the consultant check, 27 to 66 files, 30,000 to 150,000 tokens, 5,000 to 15,000 distinct words. The steps work: one list for the whole folder, counts to tell a typo (1 or 2 occurrences, one file) from a new name (many), and a click to the place, and the share of known words on the line under the title to see how far the book is from clean. That line also carries the language and the filter, so nothing is cut off at the side bar's usual width ([#378](https://github.com/johnml1135/vern/issues/378)). To ask "which unrecognized words are in Mark?", put each book in its own folder and use the Word Report for that folder (the next section); the list here is one list for the whole folder, on purpose ([#311](https://github.com/johnml1135/vern/issues/311)).

### Writer

At the keyboard: a folder of drafts, 500 to 5,000 words each. The steps work, in plain words ("Unknown", "files", "This word is fine"); she does not need to know what a "grammar" is. A word she decides is fine stops being listed in the editor too.

### Academic

At the keyboard: a corpus of 3,000 or more files, tens of thousands of distinct words. The line under the title gives the share of the whole folder at a glance, counted in tokens and rounded down, and says plainly when a cap made it partial (N of M words). It does not give a share per book or per file: the Word Report of a folder does that ([#311](https://github.com/johnml1135/vern/issues/311)).

### Linguist

Not changed: counts and the report are as before.
