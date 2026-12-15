# Search and count the words of a Word or LibreOffice draft

For a Writer or a Translator whose drafts are `.docx` (Word) or `.odt` (LibreOffice Writer) files. At the end the words of those drafts are in the Words view and the Word Report next to your text files, and Search finds their forms, with the paragraph where each one stands. Vern only reads these files: it never changes them. The pictures use the public Tamil sample grammar and a generated folder of 3,000 text files with a few drafts beside them.

## Before you start

- Open the folder with your drafts in VS Code and pick the project (**Vern: Pick FieldWorks Project**).
- Nothing to turn on. `.docx` and `.odt` are read like `.txt` and `.md`.

## 1. Find the draft's words in the Words view

Open **Words** in the Vern side bar. The words of every draft are counted with the words of the text files, and each word's places list the draft by its file name.

![The Words view: the word செல்வாள் opened into its places, among them draft.docx:4, paragraph 4 of a Word draft](img/words-office-drafts.light.png)

**What you should see**

- The draft's words are in the same groups (Unknown, Accepted, Other language, Ignored) as the words of your text files, with the same counts.
- A word's place shows the file and the **paragraph number**. A "line" of a Word or LibreOffice file is a paragraph, counted from 1 in the order of the document. An empty paragraph counts, so the third paragraph in your draft is line 3 even if the second is blank. A line that wraps on the page is still one paragraph. Table cells and list items count as paragraphs.
- Vern reads the body text: headings, paragraphs, tables, lists and text boxes. It does not read footnotes, headers and footers, comments, hidden text, or text deleted in a tracked change.

![The same view in the dark theme](img/words-office-drafts.dark.png)

## 2. Search for a root

**Vern: Search Morphemes** (the Search view) covers the drafts with the rest of the folder. A hit in a draft shows the file and the paragraph number, like `stories/draft.docx:3`.

**What you should see**

- The forms of the root you searched for, in the drafts and the text files together, with the files counted in the line under the results.

## 3. Open a place

Click a place in a draft. A Word or LibreOffice file does not open in the editor, so Vern opens it in the program your computer uses for it and says which paragraph the place is (`The place is paragraph 3`). Vern does not move your cursor in that program.

## If it does not work

- **A draft is not read.** It is password protected, damaged (its text part is broken, so Vern does not read half of it), nested absurdly deep, not really a Word or OpenDocument file, or larger than Vern reads (a part that unpacks past 64 MB, or 80 MB in all; these limits are fixed, not settings). The file shows a warning from "vern extract" in the Problems panel saying why (for the first 50 such files of a run), and the Search and Words results list it among the files that could not be read and count it in the files covered. Save a copy without the password, or as `.docx`. A file over `vern.search.maxFileSizeMB` is left out and counted as over the size limit, like any file.
- **Old `.doc` and `.rtf` files** are not read. Save them as `.docx` or `.odt`.
- **The English words in a Tamil draft are counted as unknown words of your language.** Vern does not read the language of a run in a draft yet ([issue](https://github.com/johnml1135/vern/issues/407)); the project's language is assumed for all of it.
- **No squiggles in the draft.** Spell check, hover and the analysis panel work on text documents in the editor, and these are not. Use the Words view's Unknown group, or save the draft as `.txt` ([issue](https://github.com/johnml1135/vern/issues/405)).

## Persona review

- **Writer.** Mwajuma writes in Word, with drafts of 500 to 5,000 words. The Unknown group lists her typos with their paragraph numbers, so the walkthrough works for finding them. It does not work for squiggles in the draft, a refused (damaged or password protected) file is named with its reason in Problems and the results. Issue [#405](https://github.com/johnml1135/vern/issues/405).
- **Translator.** A book is usually in Paratext or USFM, not Word. A consultant's draft or a back-translation in Word is read with the rest of the folder: one pass covers all of it. Opening a place does not jump to the paragraph ([#408](https://github.com/johnml1135/vern/issues/408)).
- **Linguist.** A corpus of Word and LibreOffice text (a teacher's vignette, a field story) is searched like any file. A draft mixing languages needs the run language ([#407](https://github.com/johnml1135/vern/issues/407)).
- **Academic.** The paragraph number is the same on every machine (it is the order of the paragraphs in the file, not the page), so a count cited from the Word Report can be found again. The generated fixture of the integration suite holds a 4,000-paragraph draft read in a few hundred milliseconds.
