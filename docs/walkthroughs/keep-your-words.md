# Keep the words you accepted in version 0.4.0

For someone who updates from Vern 0.4.0 and had accepted or ignored words. Version 0.4.0 kept them in `.pangloss/words.<language>.txt` and `.pangloss/ignore.<language>.txt`. Version 0.5.0 does not read those files, so the words are marked again until you move them. The pictures use the public Tamil sample grammar and made-up words.

## Before you start

- Update to 0.5.0 and open the same folder as before.
- Choose your project with **Vern: Pick FieldWorks Project**, if it is not already chosen.

## 1. Read the message

Vern says once that it no longer uses your old lists, and names them.

![The message naming words.ta.txt, with the button Show how to keep them](img/keep-your-words-notice.png)

**What you should see**

- The folder and the names of your old files. The files are still there.
- **Show how to keep them** opens the release notes at the breaking changes.

![The release notes, open at Breaking changes](img/keep-your-words-steps.png)

**If it does not work**

- The message is shown once. To read the steps again, open the extension's **Changelog** tab, or follow this page.

## 2. Let Vern make the new file

On a marked word that is in your old `words` file, open Quick Fix (Ctrl+.) and choose **This word is fine**. Vern creates `.pangloss/word-lists.<language>.toml` in the first folder of your workspace.

## 3. Add your other words

Open the new file. Add the other words from your old `words` file inside the brackets of `accepted`, and the words from your old `ignore` file inside the brackets of `ignored`. Put each word in double quotes with a comma after it:

```toml
format = "pangloss-word-lists/v2"
language = "ta"
accepted = [
  "the word Vern put there",
  "another word",
]
ignored = [
  "a word from the ignore file",
]
```

Save the file.

**What you should see**

- The words you added are no longer marked.

**If it does not work**

- Do not copy lines that start with `#`, or a word that is already in the other list. Write a double quote in a word as `\"` and a backslash as `\\`. An entry cannot hold a space.
- When PanGloss does not take the file, Vern shows its reason and a button that opens the file. Words in it may be marked until the file is corrected.

![A warning with PanGloss's reason for not taking the word list, and the button Open File](img/keep-your-words-refused.png)

- The warning comes once while the file stays refused, also when autosave saves it at each pause while you type. The status bar keeps a warning mark until PanGloss takes the file; point at it to read PanGloss's latest reason and click **Open File** there, also after the warning is gone. Clicking the mark itself still picks a project. A roots file PanGloss refuses has the same link. It warns again when you save the file yourself while it has unsaved changes.
- A grammar that was already loaded keeps using the list it took before, so those words stay unmarked and the Words view keeps them. A grammar loaded after that has no earlier list. Vern stops a grammar that is not used for a while (10 minutes by default, the setting `vern.engine.idleMinutes`), and its next start has no earlier list either.

**From the keyboard:** open the Command Palette (`Ctrl+Shift+P`) and run **Vern: Open Refused File**. It is offered only while a file is refused. With more than one refused file, it asks which.

![The Command Palette offering Vern: Open Refused File](img/keep-your-words-palette.png)

With two open grammars for one language, the warning and the hover say which of them refused the file, as in `.pangloss/word-lists.ta.toml for tam`.

![A list with an entry half typed, and the warning mark beside Vern in the status bar](img/keep-your-words-status.png)

![The Vern status item's hover, with PanGloss's reason and an Open File link for the refused word list](img/keep-your-words-tooltip.png)

## Who this is for

### Writer

Mwajuma accepted a few dozen names and new words in 0.4.0. After the update they are marked again, and the message tells her why and that her files are still there. Step 2 is two clicks. Step 3 asks her to type quotes and commas into a settings-like file, which she finds hard: with a long list she would ask the linguist. Vern does not move the words for her, because it makes no conversions.

### Linguist

Ana keeps the folder in version control. The new file is plain text, one word per line, so she can fill it with her editor's multiple cursors and commit it for the whole team. The warning with PanGloss's reason tells her which entry is wrong.

### Gaps

- A warning about a refused list gives PanGloss's reason but does not move the cursor to the wrong line ([#587](https://github.com/johnml1135/vern/issues/587)); PanGloss does not yet give the line and column ([PanGloss#1586](https://github.com/sillsdev/PanGloss/issues/1586)).
- When both grammars of a language refuse a file, the hover names the one whose reason it shows, the latest. Two projects whose files have the same name are not told apart ([#606](https://github.com/johnml1135/vern/issues/606)).
- A file opens at its first line, from the palette as from the link.
- There is no way to add many words at once without editing the file by hand ([#588](https://github.com/johnml1135/vern/issues/588)).
