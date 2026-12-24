# Tell apart two projects with the same name

For someone who has two FieldWorks projects open whose files have the same name, such as a project and an older copy of it. The pictures use two copies of the public Tamil sample, `tam.fwdata` in the folders `tam` and `tam-old`; the older one also declares a made-up language, `qaa-x-two`, so that one selection has words of both.

## Before you start

- Choose one project with **Vern: Pick FieldWorks Project** and add the other with **Vern: Add Another FieldWorks Project** ([add a second project](add-a-second-project.md)).

## 1. Select words of both

Select the text and run **Vern: Show Word Analysis**.

![The word list and the status bar naming each project by its folder](img/same-name-projects.light.png)

**What you should see**

- Each word of the list says which project read it: **tam (tam)** or **tam (tam-old)**. The word in brackets is the folder that holds the project file.
- The status bar, and the lines that appear when you point at it, name the projects the same way. So do Search, the Root finder, Words, Vern's messages, the Word Report and the pickers of FieldWorks Markdown, and views already open follow when you add or remove a project.
- A project you have removed keeps the name it had in what was already made, such as the word list.
- If PanGloss refuses a project's roots, or a project's files change in FieldWorks, the status bar says which one with the same name.
- If the two folders have the same name too, the whole folder path is shown instead. A Word Report is made to be shared, so it numbers them, as in **tam (tam) 1** and **tam (tam) 2**, and holds no path.
- A backup you opened (`.fwbackup`) is named by the backup's file name, as in **Tamil (Tamil 2026-01-05 1030)**. Two backups with the same file name are numbered.
- When the names differ, nothing is added.

**If it does not work**

- A project you picked earlier may stay on the status bar while its grammar is still loaded. It keeps its own folder in brackets.
- A warning shown while Vern is still opening your projects, before the second is open, may say only the file name.

## In the dark theme

![The same, dark](img/same-name-projects.dark.png)

## Who this is for

### Writer

Mwajuma sees which folder each grammar came from without knowing what Vern copies or where. Whether a folder name means anything to her depends on what the person who gave her the project called it.

### Translator

With an older copy of a project beside the current one, a word list shows which copy read each word.

### Linguist

Ana can compare two states of one grammar and see which answered, in the list, in Search, in Words and in the Root finder.

### Academic

Dr Rao's Word Report names each by its folder, so a table can be traced to the copy it came from. The folder name is in the report: she should look at it before sharing if folders are named after people.
