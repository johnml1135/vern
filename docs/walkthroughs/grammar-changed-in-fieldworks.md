# Pick up a grammar change you made in FieldWorks

You fix the grammar in FieldWorks while Vern has the project open, and you want Vern to use the new grammar without closing the window. By the end you have seen Vern say the project changed, clicked once, and seen a word read the new way everywhere.

The pictures use a copy of the public Tamil sample grammar (`tam-v0.1.0` from motif-sample-grammars) in which the gloss of the root `செல்` was changed from "go" to "travel", the way a save in FieldWorks would change it. No private data is in them.

## Before you start

- Open a Tamil project: `Vern: Pick FieldWorks Project`. Vern only reads the project; it works on its own copy.
- Nothing needs to be switched on.

## 1. Work in FieldWorks, then save

FieldWorks writes the project when you save, when you close it, and now and then by itself. Vern sees a change only after FieldWorks has written it, so save in FieldWorks if you are waiting.

![The status bar before any change: Vern, the project and its state](img/grammar-changed-before.light.png)

## 2. Vern says the project changed

A few seconds after the save, a new item appears at the left of the status bar: **tam: changed in FieldWorks, click to reload**. Nothing else happens. Vern is still using the older grammar, and it will keep doing so until you click.

![The status bar with the warning: tam: changed in FieldWorks, click to reload](img/grammar-changed-after.light.png)

**What you should see**

- The item shows the project's name, in plain words. Point at it: the tooltip says when Vern saw the change and what a reload does.
- No pop-up, and no reload by itself. A large project takes seconds to load, and FieldWorks may still be writing.

**If it does not show**

- Vern watches the project's folder and also looks every few seconds while the window has focus. Click into the Vern window after saving.
- It does not watch the sample grammar or a backup you opened: those cannot change.

## 3. Click it

Click the item, or run **Vern: Reload Project**.

**What you should see**

- If FieldWorks is still writing, the item changes to **tam: FieldWorks is still saving, click to try again**, and nothing is loaded. Click again after FieldWorks finishes.
- Otherwise Vern makes a new copy of the project, builds the grammar again, and the item goes away. The message that follows reminds you that Vern read the project as last saved.

![After the reload: the status bar is back to normal and the word reads the new way](img/grammar-changed-reloaded.light.png)

Reloading does three things, and does them all:

1. Builds the grammar again from the saved project. Nothing PanGloss or Vern kept for the old file is reused.
2. Checks everything again: the words in every open document, the Words list, Search, the analysis panel, the Root finder and the Guide's checks.
3. Throws away every answer of the old grammar, so no answer from before the reload is shown after it.

## When the project is one of your extra grammar projects

Projects you list in the `vern.grammarProjects` setting (a second language's project, for example) are watched the same way as the open one. Say the Swahili project is listed and you fix it in FieldWorks.

- The item names the project that changed, not the open one: **tamb: changed in FieldWorks, click to reload**. If two projects changed it lists both, for example **swh, ind: changed in FieldWorks, click to reload**.
- Nothing about the open project changes, and the extra keeps answering from the older grammar until you click.
- One click reloads every project that changed. Each waits for FieldWorks to finish writing its own files, so a project that is still being saved is left alone and named in a message ("not reloaded: swh (FieldWorks is still saving it, click again later)") while the others reload. A project that cannot be reloaded is named the same way, and the others are not skipped.
- After the reload every answer that came from that project is new: its words in Search, the spell check, the analysis panel, the Words list and the Guide's checks. The open project's answers are the ones they were.

![The status bar naming the extra project that changed](img/grammar-changed-extra.light.png)

![After one click: the extra project is reloaded and the item is gone](img/grammar-changed-extra-reloaded.light.png)

## In the dark theme

![The change warning in the dark theme](img/grammar-changed-after.dark.png)

The pictures show only the status bar, cropped from the integration test's screens. After the reload the grammar was loaded again (the load time beside the project name changed).

## Personas

**The Linguist** (a project of 3,000 or more entries, a corpus of thousands of files): this is her loop, edit the grammar in FieldWorks, save, click, look at the same word again. It works for her when the word reads the new way in the hover, the analysis panel and Search after one click, which the integration test checks on the full tam sample. She would like the reload to be quicker on a very large project; the load time is PanGloss's.

**The Writer** (one draft, no FieldWorks): she normally never sees this item, because the project does not change under her. If a linguist updates the project folder she was given, the item reads in plain words and she can ignore it: her spell check keeps working with the grammar she has, and a click is all it takes to catch up. Nothing in the item says "fwdata" or any code word.

**The Translator** (two projects, a language of wider communication beside the local language): she lists the second project in `vern.grammarProjects` so words in that language are checked too. Before this change a linguist's fix to that second project was invisible to her until she restarted; now the status bar names it, in the language's own project name, and one click brings it up to date. The walkthrough works for her: nothing in it asks for a setting beyond the list she already has.
