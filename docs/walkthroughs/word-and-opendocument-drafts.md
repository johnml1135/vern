# Search and count the words of a Word or LibreOffice draft

For a Writer or a Translator whose drafts are `.docx` (Word) or `.odt` (LibreOffice Writer) files. At the end the words of those drafts are in the Words view and the Word Report next to your text files, and Search finds their forms, with the paragraph where each one stands, and a draft opens as a read-only text view with spelling squiggles. Vern only reads these files: it never changes them. The pictures use the public Tamil sample grammar and a generated folder of 3,000 text files with a few drafts beside them.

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

Click a place in a draft. Vern opens the draft in the editor as a **read-only view**: the paragraphs of the file as text, one line to a paragraph, with the paragraph and the word of the place selected. A line number in the view is the paragraph number Search and Words show. The view is not your file: you cannot type in it, it cannot be saved, and Vern never writes a Word or LibreOffice file.


![A draft opened from a place: the paragraphs as text, the clicked word selected, the Open Draft in Word or LibreOffice button at the top right](img/draft-place-opened.light.png)

![The same view in the dark theme](img/draft-place-opened.dark.png)

**What you should see**

- A tab named like your file, with the paragraph text. The word you clicked is selected.
- To work on the draft itself, use **Vern: Open Draft in Word or LibreOffice** (the button at the top right of the view, or the right-click menu of the file in the Explorer). Your computer opens the file in the program it uses for it. Vern cannot tell that program which paragraph, so it opens at the top.

You can also open any draft yourself: right-click the `.docx` or `.odt` in the Explorer and choose **Vern: Show Draft as Text (read-only)**.

## 4. See the spelling of a draft

Open the view as in step 3. Spell check runs on it like on a text file: unknown words get a squiggle, the hover says what Vern found, and the findings are in the Problems panel under the draft's name. All of the draft is checked, a 4,000-paragraph chapter included.

![A Tamil draft as a read-only view: the misspelled word is underlined, the English paragraph is left alone](img/draft-view-spell.light.png)

![The same view in the dark theme](img/draft-view-spell.dark.png)

**What you should see**

- The status bar item says spell check is on for this view.
- The light bulb on a squiggle lists **Copy suggestion** entries instead of "Change to": the view cannot be changed. Choose one and the suggested word is on your clipboard; paste it in your draft in Word or LibreOffice.

![After choosing a Copy suggestion for the misspelled word, the status bar says which word was copied](img/draft-copy-suggestion.light.png)

![The same in the dark theme](img/draft-copy-suggestion.dark.png)

The status bar says what was copied for a few seconds. (VS Code's own Quick Fix menu does not open in a read-only view from the keyboard; use the light bulb or the Problems panel.)
- When you save the draft in Word, the view shows the saved text a moment later and the squiggles follow.

## 5. English inside a Tamil draft

Word and LibreOffice remember the language of each stretch of text. Vern reads it: an English paragraph, or English words inside a Tamil paragraph, are in English, so they are not marked as misspelled Tamil and the Words view lists them under **Other language**. The Tamil words around them are checked as before.

**What you should see**

- The English sentence in the picture above has no squiggle.
- Vern does not follow a language that contradicts the letters. Word's usual proofing language is English even for Tamil typed into the draft; Tamil text marked `en-US` is checked as your project's language, as if it had no language, and the status bar says so: "2 runs' language ignored: Tamil text marked en-US" (picture below). Setting the proofing language in Word (Review, Language, Set Proofing Language; LibreOffice: Tools, Language, For Selection) and saving removes the line.

![The status bar says two runs of Tamil marked en-US were not followed, and the Tamil is still checked](img/draft-language-ignored.light.png)

![The same in the dark theme](img/draft-language-ignored.dark.png)
- A draft with no language set anywhere is read as your project's language, as before.

## If it does not work

- **A draft is not read.** It is password protected, damaged (its text part is broken, so Vern does not read half of it), nested absurdly deep, not really a Word or OpenDocument file, or larger than Vern reads (a part that unpacks past 64 MB, or 80 MB in all; these limits are fixed, not settings). The file shows a warning from "vern extract" in the Problems panel saying why (for the first 50 such files of a run), and the Search and Words results list it among the files that could not be read and count it in the files covered. Save a copy without the password, or as `.docx`. A file over `vern.search.maxFileSizeMB` is left out and counted as over the size limit, like any file.
- **Old `.doc` and `.rtf` files** are not read. Save them as `.docx` or `.odt`.
- **The status bar says runs' language was ignored.** The file marks text with a language its letters are not written in (see step 5). Nothing is wrong with the check; set the proofing language in Word if you want the line gone.
- **A squiggle in the view cannot be fixed there.** The view is read-only. Use **Copy suggestion** and paste into Word, or open the file with **Vern: Open Draft in Word or LibreOffice**.
- **The view shows a message instead of the draft.** The draft is refused for the reasons above (it says which); nothing is checked.

## Persona review

- **Writer.** Mwajuma writes in Word, with drafts of 500 to 5,000 words. The walkthrough works for her now: the draft opens as text with squiggles, the unknown words are in Problems with their paragraph, a place in the Words view opens the paragraph, and the fixes are copied to paste into Word. She still corrects in Word, not in Vern; the view says it is read-only and the title bar button opens Word. A refused (damaged or password protected) draft shows the reason in the view and in Problems. Gap: the Copy suggestion step is a copy and paste, not a one-click fix ([#405](https://github.com/johnml1135/vern/issues/405) chose read-only on purpose).
- **Translator.** A book is usually in Paratext or USFM, not Word. A consultant's draft or a back-translation in Word is read with the rest of the folder: one pass covers all of it, and a place now opens at its paragraph ([#408](https://github.com/johnml1135/vern/issues/408)). Gap: Open in Word or LibreOffice cannot jump to the paragraph, so the paragraph number in the view is what to search for there.
- **Linguist.** A corpus of Word and LibreOffice text (a teacher's vignette, a field story) is searched like any file. A draft mixing languages is read by the run's language ([#407](https://github.com/johnml1135/vern/issues/407)), as a `lang=` span of a Guide is; text marked with the wrong proofing language in the file is the file's claim, and Vern follows it.
- **Academic.** The paragraph number is the same on every machine (it is the order of the paragraphs in the file, not the page), so a count cited from the Word Report can be found again, and the view has the same numbers as lines. The integration suite checks a 4,000-paragraph draft checked in full in the view, and that no draft is changed by any of it.
