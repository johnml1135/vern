# See a stem you added in the analysis of a word

For anyone who has added a stem in Vern (**Add Root**, the Root finder or a spelling fix) and wants to see it in the words built on it. The pictures use the public Tamil sample with a made-up noun stem, ஞொகி.

## Before you start

- A FieldWorks project is picked and the folder with your added words is open.

## 1. Open the analysis of a word built on your stem

Put the cursor in the word and run **Vern: Show Analysis**. Click your stem in the **Morphemes** row.

![The Analysis panel: the word, its rows, and a card for the added stem with its gloss, word class, file and an edit button (light theme)](img/added-stem-card.light.png)

**What you should see**

- The rows show your stem and your gloss.
- A card marked **Added stem**, with the stem, its gloss, its word class and the file that holds it.
- **Edit the words added (for linguists)** opens that file, which is in JSON. When you save it while PanGloss is running, the word is analyzed again and the card follows. PanGloss stops after a while with nothing to do; the panel then changes when you next open the word.
- A list of selected words that was analyzed before the change says so above the list. Select the words again to refresh it.

**If it does not work**

- If the stem was removed, the word is analyzed again without it, and the card goes. Until then the card says the stem is no longer among the words added.
- If the file of added words has a mistake in it, the card says the file cannot be read. Open it with the same button and fix it.

## 2. A stem that replaces a FieldWorks entry

The file of added words can say a stem is used instead of an entry of the dictionary. Vern's own forms do not write this; someone edits the file, or another program does.

![The same panel for a stem that replaces the entry மரம்: every row shows the stem, and the card names the entry it replaces (light theme)](img/added-stem-override.light.png)

**What you should see**

- **Lex. Entries** shows your stem, not the dictionary's headword.
- The card says which FieldWorks entry the stem is used instead of.

## In the dark theme

![The card of an added stem, dark theme](img/added-stem-card.dark.png)
![A stem that replaces a FieldWorks entry, dark theme](img/added-stem-override.dark.png)

## Who this is for

### Linguist
Ana adds a name as a stem and checks a word built on it: she sees her stem and gloss, its class, and the file she will hand to Motif. A stem that replaces an entry names that entry.

### Writer
Mwajuma adds a word through a spelling fix and later clicks it in a parsed word. The card tells her it is one she added. The edit button says it is for linguists, because the file is JSON ([#714](https://github.com/johnml1135/vern/issues/714)).

### Translator
She adds names as stems and sees them in the words built on them, with the word class, so a wrong class shows. The hover does not mark them ([#715](https://github.com/johnml1135/vern/issues/715)).

### Academic
The card names the file a stem came from, so a reader of an analysis can tell added stems from the grammar's own entries.
