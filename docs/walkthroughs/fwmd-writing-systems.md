# Write Markdown in your project's writing systems

For someone who writes notes or lessons in Markdown, in the language of a FieldWorks project. At the end, the words you mark with a language show in the font and writing direction your project uses. The pictures use a copy of the public Tamil sample grammar.

## Before you start

- Install [FieldWorks Markdown](https://marketplace.visualstudio.com/items?itemName=johnml1135.fwmd) **0.3.0 or later** beside Vern. Vern does not install it for you. It opens `*.fw.md` files in its Rich Text Editor. To open them as plain text instead, run **FieldWorks Markdown: Open as Plain Text**, or set `"workbench.editorAssociations": { "*.fw.md": "default" }`.
- Install your project's fonts on this computer. Vern passes on their names, not the fonts.

## 1. Mark the language of your words

Make a new, throwaway Markdown file, for example `note.md`. It must start with the `fwmd: 1` lines below, which tell FieldWorks Markdown to read it. Under them, write your words in square brackets with their language:

```markdown
---
fwmd: 1
---

# A note in two writing systems

[அவன் சென்றான்]{lang=ta} means [he went]{lang=en}.
```

The tag after `lang=` must be your project's writing-system id exactly: `ta` does not match `ta-Taml` or `ta-IN`, and a tag that does not match gets FieldWorks Markdown's own font without a word.

## 2. Choose your project

Run **Vern: Pick FieldWorks Project**.

To write in the languages of more than one project, list the other `.fwdata` files in the setting `vern.grammarProjects`. Their fonts and directions are added to the chosen project's; when two projects declare the same language, the chosen project's is used. Adding or removing a project there takes effect at once.

## 3. Look at the page

Run **Markdown: Open Preview**. Vern supplies the same fonts and directions to FieldWorks Markdown's Rich Text Editor.

> **Warning:** do not edit in the Rich Text Editor of FieldWorks Markdown 0.2.0: it can delete languages, link definitions and table cells, and undo can delete text ([Fieldworks-Markdown#49](https://github.com/johnml1135/Fieldworks-Markdown/issues/49), [#54](https://github.com/johnml1135/Fieldworks-Markdown/issues/54), [#55](https://github.com/johnml1135/Fieldworks-Markdown/issues/55)). Version 0.3.0 fixes the first two and most of the third. What is left in 0.3.0: a few edits save something other than what you see ([#67](https://github.com/johnml1135/Fieldworks-Markdown/issues/67)); dragging, copying or joining text, or making it bold, can lose its language ([#79](https://github.com/johnml1135/Fieldworks-Markdown/issues/79)); and a block may be rewritten in the standard form, which can change or drop how you wrote it (#55); a warning usually quotes the change, and one Undo restores the text.
>
> Files named `*.fw.md` open in that editor by default. To leave it, run **FieldWorks Markdown: Open as Plain Text**. To have them always open as text, add `"workbench.editorAssociations": { "*.fw.md": "default" }` to your settings.

![The Markdown preview: the Tamil words in Noto Sans Tamil, the English words asking for Charis](img/fwmd-preview.light.png)

**What you should see**

- Your words in the font and direction your project declares, or another open project for a language only it has. With the sample, Tamil is in Noto Sans Tamil. English asks for Charis, which the computer in the picture does not have, so "he went" shows in its fallback font.
- When you change the project's writing systems in FieldWorks, Vern's status bar says the project changed. Click it, and the page follows.
- After **Vern: Close FieldWorks Project** the page goes back to FieldWorks Markdown's own choices.

**If it does not work**

- The preview shows the brackets and `{lang=ta}` as text: the file does not start with the `fwmd: 1` lines.
- Nothing changes: check that FieldWorks Markdown is installed and enabled. The **Vern** output channel says once why it was not supplied.
- The font looks the same: the tag is not your project's writing-system id, or the font your project names is not installed.
- Your file's own `writing-systems:` settings at the top always win over the project.
- The language name and the keyboard are not taken from the project.

## In the dark theme

![The same preview in the dark theme](img/fwmd-preview.dark.png)

## Who this is for

### Writer
You do nothing beyond choosing the project; a linguist may have listed others for you. If the font is missing, nothing tells you.

### Linguist
Right-to-left direction comes from the project, and each open project adds its own languages. Keyboards are not switched for you. Gap: nothing shows which project a language's font came from, and when two of the other projects declare one language, the first in the list is used ([#608](https://github.com/johnml1135/vern/issues/608)).

### Translator
This covers Markdown files only, not your USFM books.
