# See which letter does not belong, and fix a look-alike in one click

For the Writer, Translator or Linguist who types in a language that has its own alphabet and sometimes gets a letter from another one: a Latin `x` after Tamil letters, or a Cyrillic `а` that looks like the Latin `a` in a Swahili word. By the end you can see which letter PanGloss means, and for a look-alike you can fix the word with one click. The pictures use the public Tamil sample grammar and its pinned PanGloss.

## Before you start

- A folder with the Tamil sample grammar picked (`Vern: Download Sample Grammar`, then pick the project), or any project of yours, and a text file in that language open.

## 1. Type a word with a letter the language does not use

Write a Tamil word and put a Latin `x` after it (the test file has `சென்றான்` first, then two words that each end in a letter that is not Tamil, and the English word `hello`).

![The two words are underlined and the letter that does not belong is outlined inside each word](img/wrong-script-letters.light.png)
![The same in the dark theme](img/wrong-script-letters.dark.png)

**What you should see**

- The two words with the stray letter are underlined, as an unrecognized word is.
- The stray letter is also outlined inside the word, so you can see which one it is. A letter of two UTF-16 units (some Latin letters sit beyond the first Unicode plane) is outlined whole.
- The Problems panel says: `"…x" has a letter Tamil does not use: x (Latin).` The letter and its script are what PanGloss told Vern; Vern does not guess them.
- `hello` is not underlined. A word wholly in another script is taken to be another language and is not checked (see below).

## 2. Fix a look-alike

When the letter is a look-alike of one the language uses (a Cyrillic `а` in a Swahili word) and the repaired word is one the grammar accepts, PanGloss says so and the word gets a finding of its own:

> `"kitаbu": Cyrillic а in a Latin word.`

Press `Ctrl+.`: the first entry is the fix, `Change to "kitabu" (Cyrillic а to Latin a)`. One click writes the repaired word. If a file has many, **Fix all wrong-script letters** (the Source Action) repairs them together.

**What you should see:** the word changes, the underline and the outline go away.

When the repaired word is not one the grammar accepts (the letter fixed but the word is still wrong), there is no one-click fix: the word keeps its ordinary finding and the stray letters are outlined. The suggestions that PanGloss finds are searched from the repaired word, and the first one, if the repaired word is accepted, is the look-alike fix.

## If it does not work

- **No outline, only the underline.** PanGloss named no letter: the word has a letter in the language's own script that the language does not use, or a mark the grammar does not take. PanGloss only lists letters from another script.
- **A word in another language is not underlined.** A word wholly in a script the language does not use (English in a Tamil file, a Cyrillic word in a Latin file) is not sent to PanGloss and is not flagged. That keeps other-language text quiet. A whole-word Cyrillic look-alike of a Latin word is therefore not flagged either, until PanGloss can tell "another language" from "a look-alike" ([#448](https://github.com/johnml1135/vern/issues/448)).
- **A very long word has no suggestions.** PanGloss refuses a word of over 64 characters for suggestions and says so once in a warning; the checks of the rest go on (see [suggest-refused.md](suggest-refused.md)).

## How the picture is made

`packages/vscode/test/integration/integration.test.ts` (test "letters outside the alphabet are named by PanGloss ...") runs the real pinned PanGloss on the public Tamil sample, asserts the two findings and the ranges of their letters, and takes the pictures. The Tamil sample has no look-alike letters of another script, so the one-click fix is covered by unit tests (`spell-checker.test.ts`, `spell-controller.test.ts`, `spellcheck.test.ts`) fed with replies in the v0.42.0 shape and was checked by hand on a Latin-script grammar, not pictured.

## Persona review

- **Writer** (a few hundred lines of Tamil): sees the stray letter outlined and named, and a one-click fix when the letter is a look-alike. Works. Gap: the Tamil sample has no look-alikes, so the Writer's picture of the one-click fix needs a Latin-script sample ([#198](https://github.com/johnml1135/vern/issues/198)).
- **Translator** (USFM, 30,000 to 150,000 tokens): a Cyrillic `а` typed into a Latin-script book is the common case; **Fix all** repairs a file at once. Works on the unit-tested path.
- **Linguist** (corpus of 1,000 to 10,000 files): reads the same Problems text; the outline helps with mixed-script field notes. Works.
- **Academic**: not touched.
