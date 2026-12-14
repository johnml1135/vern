# Come back to the sample grammar, and search for the right thing

For a writer who has no FieldWorks project yet and is trying Vern on the public Tamil sample grammar (`tam`, pinned in `vern-sample.pin.json`). At the end you can open the sample again after the download message has gone, and you know what to type in Search. The pictures use the public sample only.

## Before you start

- You ran **Vern: Download sample grammar** once and chose **Extension storage** (or a folder of your own).
- You did not click **Use this grammar now**, or you did and closed Vern later.

## 1. Open the sample again

Run **Vern: Pick FieldWorks Project**.

![The list of projects: tam, marked "sample grammar", above the rows "Browse for a project…" and "Open a FieldWorks backup…" (the picture is from before those rows)](img/pick-project-sample.png)

**What you should see**

- Your own FieldWorks projects first (the picture was taken on a machine with none), then the sample as **tam** with the words "sample grammar" beside it.
- The rows **Browse for a project…** and **Open a FieldWorks backup…** are last (see [open-project-or-backup](open-project-or-backup.md)).

Pick **tam**. Vern opens the sample grammar read only.

**If it does not work**

- The sample is not in the list: you have not downloaded it yet, or you deleted its folder. Run **Vern: Download sample grammar** again.
- You sent the download to a folder of your choice: it is listed too, as long as the folder is still there.

## 2. Search and get no answer

In the Vern side bar, Search takes word parts, not the words of your text. If you type a whole word from your text, for example `நான்`, and press Enter, nothing matches.

![Search after typing a plain word: "Nothing in the project matches", then what can be typed](img/search-nothing-matches.png)

**What you should see**

- The line "Nothing in the project matches".
- Under it, "Search looks for word parts, not the words in your text", and three things you can type, with examples taken from the open grammar:
  - a word part: start typing it and pick it from the list, such as `-கள்`;
  - a meaning, such as `PL`;
  - a category, such as `root.class:n`.
- Separate several with `|` to find any of them.

**If it does not work**

- No grammar is open, so there are no examples: the page shows a general one (`root.class:Verb`). Pick a project first (step 1).

## Who this is for

### Writer

Wrote a text in Tamil and has no FieldWorks project. She downloads the sample to try Vern. Before this change she lost the sample as soon as the message went away; now it is one row away in the list she already knows. She types a word from her own text into Search and expects a text search; the answer now says what Search is for and gives three things to type. Gap: Search still does not find a whole word of her text; that is a different feature (Word Report and the Words view do list the words).

### Linguist

Knows glosses and categories already, so the hint costs her one glance. The sample row is useful when she wants a known-good grammar next to her own project. No gap found.
