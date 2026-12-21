# See why a word is where it is, and change the rule

For a Translator, a Writer or a Linguist who looks at the Words view and asks "why is this word not simply Unknown, or Accepted?". At the end you know which letters or which rule put a word in its place, and you have told Vern the word is fine, ignored it, added it as a root, or changed the text-policy rule that caught it. The pictures use the public Tamil sample grammar and the generated test folder.

PanGloss decides where each word goes. Vern shows its answer in plain words and does not work it out again.

## Before you start

- Open the folder with your texts, pick the project, and open **Words** (the Vern icon in the side bar). See [Every unrecognized word of a folder](folder-unknown-words.md).

## 1. Open a word to see why

The groups are the same as before (**Unknown**, **Accepted**, **Other language**, **Ignored**, and **Not decided** when a word is in it). Some words carry a short reason after their name, for example `another script`, `letters the grammar lacks` or `damaged text`. Open a word: the first lines say why, and the files follow.

![A word of another script opened in the Words view: the first lines give the reason (another script) and which script its letters are in](img/words-buckets.light.png)

**What you should see**

- The first line: `Reason: <the reason>`.
- Then the facts PanGloss gave, in words: `Letters h, t, p are in the Latin script` (one line per script); `Letters the grammar does not have: "x" (letter 3)`; `letter 2 is a ligature character from an old encoding: U+FB01`; `Look-alike letters: "а" (letter 2, Cyrillic) for "a" (Latin)` with `With those swapped the word is "tay"`; `Close to: kati (1 edit)`.
- Letters are counted from 1.
- For a word a text-policy rule caught, a line `Rule: Web addresses` with the rule's name as **Vern: Text Policy** shows it.

![The same in the dark theme](img/words-buckets.dark.png)

The editor's Quick Fix menu stays as it was: it offers the word, the form and what it means, and gives no reasons.

## 2. Decide

Point at a word in **Unknown** or **Not decided**:

- **This word is fine** adds it to the accepted words (the same choice as in the editor).
- **Ignore Word** puts it on the ignored words.
- **Add Root** asks only for the part of speech, then saves the word as a root in `.pangloss/`, the same as **Vern: Add Root**. It works on words of the project you picked; for another project's word Vern tells you to pick that project first.

For a word a policy rule caught, **Edit Policy Rule** (the law-scales icon on the word or on its `Rule:` line) opens **Vern: Text Policy** with that rule's switch highlighted. Press Enter to flip it, or Escape to leave. Turning a rule off makes the words it caught go through the grammar again (the same recheck as after any Text Policy change, [Decide what counts as a word](text-policy.md)).

**If it does not work**

- No reason lines: Vern has not finished checking. Wait for the line under the title to stop saying "Checking words...".
- **Edit Policy Rule** is missing: the word was not decided by a text-policy rule (letters, script and near-miss reasons are not switches).
- **Add Root**: no workspace folder is open to keep the root in. Vern says so.

## Who this is for

### Translator

At the keyboard: names and loan words in a book. A word marked `another script` or `not a word (a policy rule)` is not accused of being a typo, and she sees which rule did it. She can turn a rule off in the same place. The first line now says `Reason:` and no tool name.

### Writer

At the keyboard: a few drafts. `damaged text` and `look-alike letters` tell her a pasted letter is wrong, with the letter named. She wants the fixed spelling as a click, not a line of text (gap 2).

### Linguist

At the keyboard: checking what the grammar and policy do. The bucket and the letters are what she needs. The raw rule id is not shown for script and near-miss reasons (it adds nothing to the bucket); she may want it for filing an issue (gap 3).

### Academic

At the keyboard: counting. The reasons are shown per word. There is no count per bucket in the view or the report yet (gap 4).

### Persona gaps

1. The reason words (`letters that do not fit the grammar`, `not a word (a policy rule)`) are still short and technical for a Writer; plainer wording needs her review.
2. A wrong-script word has no one-click "use the fixed spelling" in the Words view (the editor Quick Fix has it).
3. No way to copy a word's reason lines (for an issue or a consultant).
4. No count of words per bucket (PanGloss's `summary` has it) and no filter by bucket.
5. **Add Root** asks for the class once per word; adding many roots is slow, and there is no gloss field here.
