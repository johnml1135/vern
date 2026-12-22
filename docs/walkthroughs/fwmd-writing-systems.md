# Write Markdown in your project's writing systems

For someone who writes notes or lessons in Markdown, in the language of a FieldWorks project. At the end, the words you mark with a language show in the font and writing direction your project uses. The pictures use a copy of the public Tamil sample grammar.

## Before you start

- Install [FieldWorks Markdown](https://github.com/johnml1135/Fieldworks-Markdown/releases/tag/v0.2.0) beside Vern, for its preview only. Vern does not install it for you. **Open your files as plain text** (run **FieldWorks Markdown: Open as Plain Text**, or set `"workbench.editorAssociations": { "*.fw.md": "default" }`): version 0.2.0 opens `*.fw.md` files in its Rich Text Editor, which can lose content (see the warning under step 3).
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

## 3. Look at the page

Run **Markdown: Open Preview**. Vern supplies the same fonts and directions to FieldWorks Markdown's Rich Text Editor, but do not edit your files there yet.

> **Warning:** do not edit in FieldWorks Markdown 0.2.0's Rich Text Editor: it can lose content. It can delete a language set on bold, italic, a link or a heading ([Fieldworks-Markdown#49](https://github.com/johnml1135/Fieldworks-Markdown/issues/49)), undo can rewrite the file and delete text ([#54](https://github.com/johnml1135/Fieldworks-Markdown/issues/54)), and editing can delete link definitions, table cells and task boxes ([#55](https://github.com/johnml1135/Fieldworks-Markdown/issues/55)). #49 is fixed on FieldWorks Markdown's main branch, not yet in a version you can install. This holds until a release with all three fixed is out.
>
> Files named `*.fw.md` open in that editor by default. To leave it, run **FieldWorks Markdown: Open as Plain Text**. To have them always open as text, add `"workbench.editorAssociations": { "*.fw.md": "default" }` to your settings.

![The Markdown preview: the Tamil words in Noto Sans Tamil, the English words asking for Charis](img/fwmd-preview.light.png)

**What you should see**

- Your words in the font and direction your project declares. With the sample, Tamil is in Noto Sans Tamil. English asks for Charis, which the computer in the picture does not have, so "he went" shows in its fallback font.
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
You do nothing beyond choosing the project. If the font is missing, nothing tells you.

### Linguist
Right-to-left direction comes from the project. Keyboards are not switched for you.

### Translator
This covers Markdown files only, not your USFM books.
