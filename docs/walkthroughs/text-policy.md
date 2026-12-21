# Decide what counts as a word: Vern: Text Policy

For the Writer, Translator, Linguist or Academic whose text has web addresses, email addresses, #hashtags, @mentions or ALL-CAPS names in it, and who does not want Vern to mark them as misspelled. By the end you can see which of these PanGloss leaves alone, turn each on or off, and see where each setting comes from. The pictures use the public Tamil sample grammar and its pinned PanGloss.

## Before you start

- Open the folder that holds your project files (File > Open Folder). Vern keeps the settings in that folder, in `.pangloss/text-policy.<language>.toml` (for the sample, `.pangloss/text-policy.ta.toml`).
- Pick a FieldWorks project (`Vern: Download Sample Grammar`, then pick the project).

## 1. Open the Text Policy

Open the Command Palette (`Ctrl+Shift+P`) and run **Vern: Text Policy (what counts as a word)**.

![The Text Policy list: one row per switch, each saying on or off and where the value comes from; the one just changed says this workspace's file](img/text-policy.light.png)
![The same in the dark theme](img/text-policy.dark.png)

**What you should see**

- The top line says which file is in force, for example `Text policy for ta: .pangloss/text-policy.ta.toml is in force`, or `no workspace file (PanGloss's defaults)`.
- One row per switch (Web addresses, Email addresses, #hashtags, @mentions, ALL-CAPS words and more). Each says `on` or `off` and `from PanGloss's default`, `from the language pack` or `from this workspace's file`.
- Below the switches, rows you can read but not change here (language, Unicode form, capital letters, word-joining characters). Change them in the file.

## 2. Turn a switch on or off

Select a row and press Enter. Vern writes only that one key to the file and makes the file if it does not exist yet. Your comments and other settings in a file you wrote by hand are kept.

**What you should see**

- The row now says `from this workspace's file`, and it has a small button to go back: it removes that key again (and the file, when nothing else is left in it).
- The words PanGloss marked are checked again with the new setting; you do not reload anything.

**If it does not work**

- *"Fix .pangloss/text-policy.ta.toml, then try again."* The file is not a text policy Vern can rewrite safely (for example it is not valid TOML, or the switches are written in a form Vern does not edit). Nothing was written. Open the file from the last row of the list and fix it.
- *"Open the folder that holds your project files"*: Vern keeps the file in the first folder of the workspace, so open one.
- *"this PanGloss cannot show a text policy; update Vern"*: the PanGloss in use is older than v0.48.0.

## 3. Edit the file by hand, or share it

The file is plain text and meant to be shared with the team (commit it with your project). A change on disk (your editor, a `git pull`, deleting the file) is sent to PanGloss at once, with no reload. Use the last row, **Open .pangloss/text-policy.ta.toml**, to open it.

- A file whose `language` is not the project's language is refused by PanGloss with a message in the Vern output; the others are still used. If every file is refused, or you delete the last good one, Vern clears the policy PanGloss held, so a deleted file never stays in force.
- Only the first folder of the workspace is read, and never a file named for no language (`default`).
- A `[pack]` section in the file (a language pack to download) is shown but not downloaded yet: Vern has a safe downloader (HTTPS, a pinned `sha256`, only `github.com/sillsdev/` without asking), and nothing calls it in this version.

## How the picture is made

`packages/vscode/test/integration/integration.test.ts` (test "Vern: Text Policy turns a switch on ...") runs the real pinned PanGloss on the public Tamil sample, opens the list, turns on **Email addresses**, asserts the file holds only that key and that the running PanGloss took it, takes the pictures, then deletes the file and asserts PanGloss gave the policy back. `packages/engine/test/live/tam-text-policy.test.ts` checks against a real PanGloss that a file for another language is refused and one for `ta` is taken.

## Who this is for

### Writer

Writes a few hundred lines of Tamil, with the odd web link or `@name` pasted in. Opens the list, switches **Web addresses** and **@mentions** on, and the underlines on them go away. Works. Gap: the picker edits the file of the project's default language only, so a Writer with two vernacular languages edits the other by hand.

### Translator

A USFM book with references, footnote codes and names in capitals. Turns **ALL-CAPS words** on once and commits `.pangloss/text-policy.<language>.toml` so the whole team gets it. Works. The language-pack baseline row says when a pack, not Vern, decided a value.

### Linguist

Reads the "from" column to know why a form was or was not marked, and edits the file for the settings the list only shows (joiners, equivalent spellings, other languages mixed in). Works. Gap: those rows are read-only in the list.

### Academic

Needs the same settings for every run of a count. The file is plain text next to the corpus, so it can be kept with the results. Works. Gap: the answer does not yet record the policy in force in an exported report.
