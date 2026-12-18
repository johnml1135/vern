# What the language item says, and telling Vern a word is fine

For a Writer with a draft in the project's language. At the end you know how much of your draft the grammar knows, and you have told Vern which words are fine. Pictures use the public Tamil sample grammar and its generated test folder.

## Before you start

- Open your folder and a project (**Vern: Pick FieldWorks Project**; the Tamil sample works). Spell check is on by default.

## 1. Read the language item

Open the file. The item at the bottom left (the globe) is first `ta · not checked yet` (no percentage: nothing was checked): that is only the language your text declares. When **Spell: on** appears it changes.

![One word of the story is unknown: the item says how many words were known](img/language-status-one-unknown.light.png)

![A 56,000-line list, most words not known: the item says 20% of words known, never 100%](img/language-status-half-known.light.png)

![The same in the dark theme](img/language-status-half-known.dark.png)

**What you should see**

- `ta · 87% of words known` means 87 of every 100 checked words were known. 100% means every checked word was. Point at the item for the counts ("N words checked: K known, M not known").
- With several languages in the file the item lists each one's share of the known words and then the known share.
- `(assumed) ta · 0% of words known`: nothing was known, so Vern assumes the language the file declares.
- The percentage counts word occurrences. Words you marked fine, and words with no letter in the language's script (English, numbers, code), are not counted. A word wholly in another script is not checked at all, even one that looks like one of yours (a Cyrillic look-alike of a Latin word, Latin transliteration in a Tamil file); only a word that mixes scripts is flagged, until PanGloss can tell a whole-word look-alike from another language ([#448](https://github.com/johnml1135/vern/issues/448)).

**If it does not work:** `not checked yet` stays when the file is not read; with spell check off it says `spell check is off`; click **Spell** on the status bar for the reason.

## 2. Say a word is fine

Press `Ctrl+.` on an underlined word.

![Before: Ignore, Add to the word list and the add entries, with no clue which says "this word is fine"](img/spell-tamil-quickfix-before.light.png)

![After: one "This word is fine" entry, the entries that change the grammar marked for linguists](img/spell-tamil-quickfix.light.png)

![The same in the dark theme](img/spell-tamil-quickfix.dark.png)

**What you should see**

- **This word is fine: stop marking "…"** keeps the word in the accepted words of `.pangloss/word-lists.<language>.toml` in your folder. The underline goes and the known share rises.
- Entries marked **(for linguists)**, including adding the word to the grammar, sit below it. You can skip them.
- File opened without a folder: the entry says "(needs a folder open)"; choosing it explains that Vern keeps the words in a folder, with **Open Folder**. Nothing is kept until you do.

## Persona review

- **Writer** (draft of 500 to 5,000 words, sometimes a 56,000-word list): the item no longer flatters a mostly-unknown draft, and one entry says what she wants. Works for her; the only new word is "known".
- **Translator** (a book): reads the known share per open file; the Words view lists every file's unknown words. Works.
- **Linguist:** the add-word entries stay, marked for her. Works.
- **Academic:** the percentage is rounded down and counts only checked words; the tooltip gives the denominator. Gap: no per-folder known share (filed as an issue).
