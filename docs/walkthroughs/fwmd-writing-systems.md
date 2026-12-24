# Write Markdown in your project's writing systems

For someone who writes notes or lessons in Markdown, in the language of a FieldWorks project. At the end, the words you mark with a language show in the font and writing direction your project uses. The pictures use a copy of the public Tamil sample grammar.

## Before you start

- Install [FieldWorks Markdown](https://marketplace.visualstudio.com/items?itemName=johnml1135.fwmd) **0.5.0 or later**. Installing Vern installs it too; if you removed it, or have an older one, install or update it. It opens `*.fw.md` files in its Rich Text Editor. To open them as plain text instead, run **FieldWorks Markdown: Open as Plain Text**, or set `"workbench.editorAssociations": { "*.fw.md": "default" }`.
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

Use your project's writing-system id after `lang=`. What the project declares for `ta` is also used for `ta-Taml` and for `ta-IN`, but not for `ta-Latn` or `ta-fonipa`; a tag that does not match gets FieldWorks Markdown's own font without a word.

## 2. Choose your project

Run **Vern: Pick FieldWorks Project**.

To write in the languages of more than one project, list the other `.fwdata` files in the setting `vern.grammarProjects`. Their fonts and directions are added to the chosen project's; when two projects declare the same language, the chosen project's is used. Adding or removing a project there takes effect at once.

## 3. Look at the page

Run **Markdown: Open Preview**. Vern supplies the same fonts and directions to FieldWorks Markdown's Rich Text Editor.

> **Warning:** a block you edit in the Rich Text Editor is saved in one standard style, which changes lines in your file. Change one word in a paragraph wrapped over several lines, and the whole paragraph is saved as one line; in an edited block, list numbers run 1, 2, 3, indented code gets fences, reference-style links become direct links, and `_emphasis_` and table padding are written plainly. Blocks you do not edit are unchanged. Undo brings the earlier text back.
>
> Also: text joined to a code block loses its language, because code cannot hold one ([#79](https://github.com/johnml1135/Fieldworks-Markdown/issues/79)); large files are slow, with no warning ([#56](https://github.com/johnml1135/Fieldworks-Markdown/issues/56)); the character U+E000 is saved as `{` ([#173](https://github.com/johnml1135/Fieldworks-Markdown/issues/173)); and editing a line with an escaped `\{` before a `{...}` block can drop the backslash ([#174](https://github.com/johnml1135/Fieldworks-Markdown/issues/174)). Typing with Keyman or a Windows keyboard layout has not been tested by hand. Versions before 0.5.0 can delete or change content you did not edit.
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
- The font looks the same: the tag does not match your project's writing-system id, or the font your project names is not installed.
- Your file's own `writing-systems:` settings at the top always win over the project.
- The language name and the keyboard are not taken from the project.

## In the dark theme

![The same preview in the dark theme](img/fwmd-preview.dark.png)

## Who this is for

### Writer
You do nothing beyond choosing the project; a linguist may have listed others for you. If the font is missing, nothing tells you.

### Linguist
Right-to-left direction comes from the project, and each open project adds its own languages. Keyboards are not switched for you. When two projects declare one language, the chosen project's is used, then the first in the list; if they differ in font or direction, the **Vern** output log has a line naming both.

### Translator
This covers Markdown files only, not your USFM books.
