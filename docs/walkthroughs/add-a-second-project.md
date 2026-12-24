# Work in two languages: add a second FieldWorks project

For someone who writes in two languages and has a FieldWorks project for each. At the end Vern checks each language with its own project's grammar, and you have not edited any settings file. The pictures use two copies of the public Tamil sample; the second one also declares a made-up language, `qaa-x-two`, to stand for your second language.

## Before you start

- Choose your main project with **Vern: Pick FieldWorks Project**.
- Open your folder. Vern adds to the list of projects in force: the folder's list if it has one, else your own list if it has entries, else a new list in the folder's settings (your own settings with no folder open). A project added to your own list is used in every window, and the message says so. Removing it takes it from the same list.

## 1. See that a language has no grammar

Open a file in your second language. The status bar says **Spell: off: no grammar for ...**, and nothing in that language is checked. If the file also has text in your first language, it says **some text skipped** instead.

![The status bar saying there is no grammar for the second language](img/add-project-no-grammar.light.png)

## 2. Add the second project

Click that status bar message, or run **Vern: Add Another FieldWorks Project**. You can also click the project name on the status bar, or run **Vern: Pick FieldWorks Project**, and choose **Add another project…**, the last row. Picking any other project there replaces your main one.

![The last row of the project list adds another project](img/add-project-pick-row.light.png)

You get the same list as **Vern: Pick FieldWorks Project**, without the projects that are already open. It can also browse for a project or open a backup.

![The list of projects to add](img/add-project-list.light.png)

Pick the project. Vern only reads it.

**What you should see**

- A message that the project was added. It names the project's languages, and says which of them your main project already checks; the added project is not used for those. For a project of one region's form of a language your main project has, it also says where text marked only with the language goes.

![The message names the languages](img/add-project-message.light.png)

The message shows one line until you open it with its arrow. Here it goes on to say: *Your main project, tam, already checks Tamil, so second is not used for Tamil.*

- Your second language is now checked. Your main project is still your main project.
- The **Words** view and the **Root finder**, if you have them open, follow. The Words view reads your folder again and lists those words under their own project instead of **No grammar for the span's language**. The Root finder offers the added language. It keeps its run and rows; a row whose words are now checked by the added project leaves the list, and a note says so. Ticks and a half-typed **Edit** belong to one project: choose another language and they are dropped, with a note saying what was cleared, so they never turn up on another project's row with the same stem.
- **Search**, if it has results, keeps them and says **These results do not include second, added since this search.** Press **Search again** to include it; Vern does not search by itself.

![The second language checked, with the misspelled word marked](img/add-project-checked.light.png)

![Search results with the line saying they do not include the added project](img/search-added-project.light.png)

**If it does not work**

- **Vern: cannot open grammar project ...**: Vern could not read the file. A project you were just adding is not kept in your list. One that was in the list already stays there and is shown in the **Add** list, so you can try it again. Check the file in FieldWorks first.
- **... is already open**: that project is your main one, or it is added and open.
- No project chosen yet, or you ran **Close FieldWorks Project**: **Add** works like **Pick FieldWorks Project**. After a close, the projects you added before come back with the one you pick.
- Both projects have the same language: your main project answers for it.
- A language with no ISO code has a tag such as `qaa-x-abc` in FieldWorks. The part after `x` names the language: a project with `qaa-x-def` is another language, and Vern does not use it for `qaa-x-abc`. Text marked only `qaa`, `mis` or `und` does not go to such a project either: the status bar says there is no grammar for it, or **some text skipped**. Write the full code of the language there, as FieldWorks shows it (`qaa-x-abc`).

In FieldWorks Markdown's pickers, the line **No open project has the language "..."** now adds a project too: press **Enter** on it, then click **▾** again.

## 3. Remove a project you added

Run **Vern: Remove a FieldWorks Project** and pick it. The command is offered only when you have added a project. Your main project is not in the list; to let that one go, use **Vern: Close FieldWorks Project**.

![The list of added projects to remove](img/remove-project-list.light.png)

**What you should see**

- That language has no grammar again, and its marks go. The Root finder no longer offers it; if it was showing that project, its candidate roots go and a note says so. If the project was open for your last search, Search clears its results and says why, with **Search again**. It clears them all, not only that project's hits, because its totals cannot be split by project ([#651](https://github.com/johnml1135/vern/issues/651)). The project's files are not changed.

## In the dark theme

![No grammar for the second language, dark](img/add-project-no-grammar.dark.png)
![The last row of the project list, dark](img/add-project-pick-row.dark.png)
![The list of projects to add, dark](img/add-project-list.dark.png)
![The added message, dark](img/add-project-message.dark.png)
![The second language checked, dark](img/add-project-checked.dark.png)
![Search results with the added project's line, dark](img/search-added-project.dark.png)
![The list of added projects, dark](img/remove-project-list.dark.png)

## Who this is for

### Writer

Mwajuma can follow the status bar message to the list without knowing what a setting is, and the project list she clicks ends with **Add another project…**.

### Translator

A back-translation in a second language is checked as soon as its project is added. A refused word list names the projects that refused it, two with one name by their folders ([Keep the words you accepted](keep-your-words.md)).

### Linguist

Ana can keep two grammars open without editing JSON, and the message says which languages the added one brought and which her main project already checks. Her rows and rejected roots in the Root finder survive adding or removing another project. Picking another main project or reloading a changed one still drops them without a note ([#652](https://github.com/johnml1135/vern/issues/652)), and removing a project clears a long search's results even for the projects she kept ([#651](https://github.com/johnml1135/vern/issues/651)). The Words view asks only one grammar about each word ([#536](https://github.com/johnml1135/vern/issues/536)).
