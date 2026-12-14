# Spell check a Tamil file

You write in Tamil in a plain text file and want Vern to underline the words that are not Tamil words, so you can fix them. By the end you have seen a mistake underlined, read why, and chosen what to do about it.

The pictures use the public Tamil sample grammar (`tam-v0.1.0` from motif-sample-grammars) and a three-line passage made of its own words plus one misspelling, `stories/story.txt` in the integration test workspace. No private data is in them.

## Before you start

- Open the folder with your text in VS Code.
- Open a Tamil project: `Vern: Download Sample Grammar…` (it saves the sample outside FieldWorks) and then `Vern: Pick FieldWorks Project`. Vern only reads the project.
- Spell check is on by default. If a text file is never checked, `vern.spell.enabled` is off.

## 1. Open your file

Open the text file. After a moment the status bar on the right says **Spell: on**. While Vern is still working it says "Spell: checking N of about M words"; long files are checked in the background and the lines you can see come first.

![The story open in the editor, the misspelled word underlined, the Problems list naming it](img/spell-tamil-problems.light.png)

**What you should see**

- A wavy underline under each word the grammar does not recognise. In the passage only `தட்டச` on line 2 is underlined; `சென்றான்`, `செல்வாள்` and the other words are quiet.
- The Problems list (the number beside the problem icon in the status bar) says `"தட்டச" is not recognized by the grammar`, with the line and column.
- Nothing is underlined twice, and nothing is underlined in text the grammar was not asked about.

**If it does not work**

- The status bar says **Spell: off** and a reason: no project open, the document type is not read, no grammar for the language, or this PanGloss cannot check spelling. Click it to see what to do.
- A skipped file says so on the file itself, not only in a log.

## 2. Read why a word is marked

Hover over the underlined word.

![The hover over the word: "is not recognized by the grammar", "unparsed" and the way to the quick fixes](img/spell-tamil-hover.png)

**What you should see**

- The same sentence as the Problems list, and under it `தட்டச · unparsed`, which means the grammar found no way to build the word from the stems and endings it knows.
- Three links: View Problem, **Quick Fix…** and **Fix**.

"Not recognized" is not "wrong Tamil": a word the grammar does not know yet, such as a new name, looks the same. The next step is where you decide.

## 3. Choose what to do

Press `Ctrl+.` (or click **Quick Fix…**) with the cursor on the word.

![The Quick Fix menu: five suggested words, Other…, Ignore word, Add to the word list, Edit added words, Show the analysis](img/spell-tamil-quickfix.png)

**What you should see**

- **Change to …**: up to five close words the grammar does accept. Pick one and the word is replaced.
- **Ignore word** and **Add … to the word list** keep the word in the file but stop the underline; they write `.pangloss/ignore.ta.txt` or `.pangloss/words.ta.txt` in your folder, one word per line, which you can edit or share. The grammar itself does not change.
- **Other…** adds the word as a new stem with a class and a gloss, for a linguist to hand on; **Show the analysis** opens the panel for the word.

**If it does not work**

- No "Change to" lines: PanGloss found no close word, or the engine is too old to suggest. Ignore or add the word instead.

## In the dark theme

![The same view in the dark theme](img/spell-tamil-problems.dark.png)

## A very long list

Open a 56,000-line word list. Vern checks every word, and the status bar at the bottom says the true total, for example "Spell: 44,734 words not recognised". VS Code draws only so many squiggles per file, so Vern gives it the 900 nearest to what you are looking at and moves them as you scroll: the words on screen are always marked, and the Problems panel shows the same window (the status tooltip says so).

![The last line of the 56,000-line list, its word marked, hover open and the total in the status bar](img/spell-56k-last-line.light.png)

![The same in the dark theme](img/spell-56k-last-line.dark.png)

The little circles in the Tamil are the picture machine's font, not your text. The "1K" next to the problems icon at the bottom counts only the window VS Code was given (at most 900 words around where you look), not the 44,734 in the status item.

To walk through all of them, not only the ones near you, run **Vern: Next Misspelling** (or click the status item) and **Vern: Previous Misspelling**. They go past the window, wrap at the ends, and the view follows the cursor.

**If it does not work**

- No squiggle appears on the last line right away after a jump: wait a moment; the window follows the view within a fraction of a second.
- The status says "Spell: on" with no number: every finding is already marked.

## Who this is for

Run on the real sample: the whole check of a 56,000-line word list with about 9,000 distinct words takes about 11 seconds on a CI-class machine, and the last line's misspelling is marked (the integration suite asserts both).

### Writer

Mwajuma-style: one draft, 500 to 5,000 words, sometimes a pasted 50,000-word list. The three steps above work for her, and in the long list the squiggles are where she looks and the status item gives her the count she asked for, with Next Misspelling to go through them, without a setting or a morphology term; the only word she has to learn is "recognized". Gap: the menu offers **Other…** and **Show the analysis**, which use words ("stem", "class", "gloss", "analysis") she does not know. Filed as an issue (see the PR).

### Translator

A book is 27 to 66 files. The steps are per file; the walkthrough does not yet say how to see every misspelling in the folder at once (the Words view and the Word Report do). Gap noted in the PR.

### Linguist

Uses the same menu to find what the grammar misses. The hover's "unparsed" and **Show the analysis** are what she wants; she needs the Words view for scale. Works.

### Academic

Not touched: spell check gives no counts, and the walkthrough says nothing about what it covers beyond "Spell: on" meaning every word was checked. Counts with their denominators are in the Words view and the Word Report.
