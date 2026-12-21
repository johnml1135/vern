# Write Markdown in your project's writing systems

For someone who writes notes or lessons in Markdown, in the language of a FieldWorks project. At the end, the words you mark with a language show in the font and writing direction your project uses. The pictures use a copy of the public Tamil sample grammar.

## Before you start

- Install [FieldWorks Markdown](https://github.com/johnml1135/Fieldworks-Markdown/releases/tag/v0.2.0) beside Vern. Vern does not install it for you.
- Install your project's fonts on this computer. Vern passes on their names, not the fonts.

## 1. Mark the language of your words

Make a new, throwaway Markdown file and write the words in square brackets with their language, for example `[அவன் சென்றான்]{lang=ta}`.

## 2. Choose your project

Run **Vern: Pick Project**.

## 3. Look at the page

Open the Markdown preview. Vern supplies the same fonts and directions to FieldWorks Markdown's Rich Text Editor, but do not edit your files there yet.

> **Warning:** FieldWorks Markdown 0.2.0 has a bug in its Rich Text Editor. When you edit a paragraph, it silently deletes a language set on bold, italic, a link, a heading or that paragraph ([Fieldworks-Markdown#49](https://github.com/johnml1135/Fieldworks-Markdown/issues/49)). Edit in the ordinary text editor until a release with the fix is out. To check how this works, use a throwaway file.

![The Markdown preview: the Tamil words in Noto Sans Tamil, the English words asking for Charis](img/fwmd-preview.light.png)

**What you should see**

- Your words in the font and direction your project declares. With the sample, Tamil is in Noto Sans Tamil. English asks for Charis, which the computer in the picture does not have, so "he went" shows in its fallback font.
- When you change the project's writing systems in FieldWorks, Vern's status bar says the project changed. Click it, and the page follows.
- After **Vern: Close Project** the page goes back to FieldWorks Markdown's own choices.

**If it does not work**

- Nothing changes: check that FieldWorks Markdown is installed and enabled. The **Vern** output channel says once why it was not supplied.
- The font looks the same: the font your project names is probably not installed.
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
