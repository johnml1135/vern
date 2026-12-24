# Search for a morpheme and make a Word Report

Who this is for: someone with a FieldWorks grammar and a folder of texts who wants the words that use a suffix, a root or a gloss, a count they can cite, and a report they can send on. The pictures come from the public tam sample grammar (`vern-sample.pin.json`) and a generated corpus of 27,048 words in 281 files (`packages/vscode/test/suite/search-walkthrough.test.ts` makes them under a virtual display; the integration suite runs the same two searches in CI on its own corpus).

## 1. Search for a suffix

Open the Vern sidebar, click **Search**, and type what you are looking for: a gloss such as `3SG.M.RAT`, a category such as `root.class:Verb`, or pick an entry from the list as you type. Press **Search**.

Vern does the search in two steps. It reads every file and rules words out quickly. Then it parses each word it could not rule out, the most frequent first. While that goes on the page says how far it is and lists the words found so far:

![Search while it parses: "Parsing the words the screen could not rule out: 1382 of 10778", 97 confirmed words already listed](img/search-report-search-parsing.png)

What you should see:

- A line "Parsing the words the screen could not rule out: N of M. Cancel now keeps what is parsed."
- "Partial result so far. **Searched 27,048 of 27,048 words in 281 of 281 files.**" and the counts of each answer, in words and in tokens.
- The first 500 words, with a note that every word is listed when the search ends. The counts above are exact all along.
- **Cancel** stops the parsing and keeps what is done. The words not parsed stay *Maybe* with the reason "not parsed: the search was stopped first". Search again to parse them.

Each word is settled by a quick parse that only asks whether the word uses what you searched for. The morph line you see on a row (the headword and gloss of each part) is traced when the row is on screen: the first rows when the search ends, and each batch **Show more** reveals. A row you have not scrolled to costs nothing. While the search runs, the first 40 rows get their morph line as they appear; the others get theirs when it finishes. **Copy as TSV** and **Save as CSV** trace every hit first, and the notification shows a percentage and a **Cancel** button. If you cancel, the hits already traced keep their morph line, and Vern asks whether to export the file anyway, with an empty analysis column for the rest. A cell that starts with `=`, `+`, `-` or `@` is saved with a leading apostrophe, so a spreadsheet shows it as text and does not run it as a formula.

The search while it runs, with the morph lines of the first rows already in place (light theme):

![Search running, light: the first rows with their morph lines while the rest are still parsed](img/search-running-morph-lines.light.png)
![Search running, dark](img/search-running-morph-lines.dark.png)

A picked suffix is marked on whole syllables: in என்பான் the mark covers பான், and no dotted circle appears inside the word. In a narrow sidebar, each row keeps the found word readable up to most of the row and cuts the analysis first; hovering shows both in full ([#586](https://github.com/johnml1135/vern/issues/586)).

The results list, before this change (left) and after it (right), then in the dark theme. The rows are the same:

![Search results, before: the root செல், 7 confirmed words with their morph lines](img/search-results-before-light.png)
![Search results, after: the same rows](img/search-results-after-light.png)
![Search results, after, dark theme](img/search-results-after-dark.png)

A common suffix means thousands of words to parse (here 10,778 survivors, 956 of them real). On the sample that takes a couple of minutes; a root such as `செல்` (80 survivors) takes seconds after the files are read.

The suffix search's result rows (light theme):

![Suffix search rows, light: the matching words with their morph lines](img/search-suffix-rows.light.png)
![Suffix search rows, dark](img/search-suffix-rows.dark.png)

Search works on the project that is open. When you pick another project or close it, the results and the entries you chose go, and the text you typed stays; press **Search** to run it in the new project. Reloading a grammar also drops the results. Picking the project that is already open changes nothing while its files are unchanged.

## 2. Read the headline

When it finishes:

![Search done: Searched 27,048 of 27,048 words in 281 of 281 files, 956 confirmed (956 tokens)](img/search-report-search-done.png)

- The first sentence says what was covered. If a limit cut anything it starts with **Partial:** and a note below names the setting to raise (`vern.search.maxFiles`, `maxFileSizeMB`, `maxWordforms`).
- Each answer is counted in words and in tokens (occurrences). The tokens are the number to cite.
- **Maybe** and **Undecided** words carry a reason in plain words, for example "the parse did not finish".

## 3. Copy or save the hits

**Copy as TSV** puts every listed hit on the clipboard; **Save as CSV** writes a file. The first line says what the search covered, then one row per word: form, answer, tokens, files, analysis, tokens per file, reason.

![The saved hits opened in an editor: a coverage line, a header row, then 956 rows](img/search-report-export-tsv.png)

If the search was partial or stopped, the first line says so (`# Partial: searched ... ; stopped after parsing 312 of 700 words`), so a saved file never reads as complete.

## 4. Make a Word Report

Run **Vern: Word Report** (the button in the Words title bar, or right-click a folder in the Explorer), pick a scope, and optionally a morpheme. It opens a Markdown document:

![The Word Report: coverage headline, Provenance with grammar id, config and PanGloss version, then the totals](img/search-report-word-report.png)

- The headline says what it covered. For a folder or file scope the words total says "of up to N" when the workspace's wordform limit (`vern.words.maxWordforms`, 20,000) cut words that may belong to other folders.
- **Provenance** names the grammar (id and config hash), PanGloss's version, the limits in force and the ignored, accepted and Added stem counts, so the report can be reproduced.
- The Markdown lists the first 200 unknown words. A notification offers **Save counts as TSV**: every word with its status, tokens and files, and, in three columns added at the end, PanGloss's reason, bucket id and rule id (`Vern: Save Word Report Counts as TSV` does it later). The file starts with a byte-order mark so Excel reads the Tamil correctly.

## Added stems

Which searches find words built on stems you added in Vern (**Add Root**, the Root finder, or a spelling fix):

| You search for | Words on Added stems |
| --- | --- |
| A prefix or suffix, or its gloss | Found: their inflected forms are listed |
| The stem itself, picked from the list (`entry:`) | Found: every word built on it |
| A word class (`root.class:Verb`) | Not looked at |
| A meaning a stem has, typed as a gloss | Not looked at |

![Search results for an Added stem: the stem and its two inflected forms, confirmed (light theme)](img/search-added-stems.light.png)
![The same, dark theme](img/search-added-stems.dark.png)

- While a project has Added stems, Search can rule no word out before parsing it, so it parses every word and takes longer: an affix search of the public Tamil sample's 2,842 distinct words took about five times as long ([#706](https://github.com/johnml1135/vern/issues/706)). The page counts the words as it parses them, and you can cancel.
- A search by word class or meaning still lists the words on FieldWorks stems, and says under the counts, on the first line of an export and in the Word Report that Added stems were not looked at. Their words are counted under **No**. To find them, pick the stem from the list ([#707](https://github.com/johnml1135/vern/issues/707)). A search that mixes the two kinds says it too.

![A search by word class in a project with an Added stem: the note under the counts (light theme)](img/search-added-stems-class.light.png)
![The same, dark theme](img/search-added-stems-class.dark.png)

At the foot of the list, **No** does not say the grammar ruled all those words out: "PanGloss's grammar rules these words out, or they are built on stems you added, which this search did not look at. They are not listed".

![The foot of the same search: No (930) and the sentence that some of those words may be built on Added stems (light theme)](img/search-added-stems-class-no.light.png)
![The same, dark theme](img/search-added-stems-class-no.dark.png)

## When something goes wrong

- **No project open:** Search says "pick a FieldWorks project first".
- **The grammar refuses the query** (a stale entry, or a saved query naming a stem you have since removed): the page says "The grammar did not accept this query" and names the ids to check. Nothing is parsed.
- **A parse fails or does not finish:** the word stays Maybe with "the parse failed (deadline)" or "the parse did not finish"; it is never counted as No.
- **Cancel before the parsing starts:** the search is cancelled and no results are kept.

## Personas

**Linguist (Ana, a corpus of 1,000 to 10,000 files).** She types a gloss and watches words arrive while it runs, which is what makes a five-minute search bearable; she can cancel once she has seen enough. The headline tells her at once whether the whole corpus was read. Gaps: the 500-word cap on the live list means she cannot scroll everything until it ends; the Words view's own 20,000-word cap still hides the rarest words of a big corpus (it says so).

**Academic (Dr Rao, 50,000 to 500,000 distinct words).** This is the person the change is for: every count comes with its denominator ("27,048 of 27,048 words in 281 of 281 files"), words and tokens are separate numbers, and the export carries a first line saying what it covered and a reason per row. The report's Provenance gives the grammar id, config hash and engine version. Gaps: the streamed search keeps the first 500,000 distinct words in file order, not the most frequent, when it hits `vern.search.maxWordforms` (the headline says Partial, but she cannot choose the order); a search is not reproducible across PanGloss versions beyond the version recorded in the report.

**Translator (a Paratext project, 5,000 to 15,000 distinct words).** The Word Report is the page she sends to a consultant: coverage first, provenance, a per-file table, and the counts of every word as a TSV that opens in Excel. Gaps: she has to read "Partial" and "of up to" correctly, which needs a plain-words explanation in the report; the morpheme section of the report parses every word it could not rule out with only the "Checking words" notification, which can sit for minutes.

**Switching projects ([#644](https://github.com/johnml1135/vern/issues/644)).** Ana compares two related languages in one workspace: after she picks the other project, nothing on the page is from the first, so she cannot cite a count under the wrong name. Her typed query waits for her to press **Search**. Gap: there is no way to see the two projects' results side by side.

**Added stems ([#592](https://github.com/johnml1135/vern/issues/592)).** Ana adds a name as a stem and then searches for a suffix: the words built on that name are in the list with the rest, so she can cite the count. When she searches by word class or meaning instead, a line under the counts says the name's words were not looked at. The **No** section says so too, so she does not report that the grammar rejects them. The Academic's export has them as rows. The Translator, who adds stems for names, finds them in the Word Report's morpheme section. Gaps: on a large corpus the Academic waits much longer once a stem exists ([#706](https://github.com/johnml1135/vern/issues/706)); a search by word class or meaning leaves Added stems out ([#707](https://github.com/johnml1135/vern/issues/707)).
