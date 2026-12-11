# Personas

Four people vern is built for. They sit beside Motif's illustrative scenarios ([pitch](https://github.com/sillsdev/motif/blob/main/docs/pitch/pitch.md), "A translator in Paratext" and "A person who is not a specialist"); Motif's purpose lenses (Scripture, academic, general audience) are in its [ADR 0001, D6](https://github.com/sillsdev/motif/blob/main/docs/adr/0001-people-work-through-five-things-diagnostics-are-behind-a-switch.md). Use these to ask, for every workflow, "who is at the keyboard, and how big is their data?" The review that applied them is tracked in issue #218.

Terms follow [GLOSSARY.md](../GLOSSARY.md). Sizes are the owner's real projects, not the MIT witness: the tam grammar has about 2,900 entries, and the owner's corpus has thousands of files, tens of thousands of distinct wordforms and one-word-per-line lists of 56,000 lines.

## The Linguist

**Vignette.** Ana consults on a language she does not speak. She opens the FieldWorks project in VS Code beside Motif, hovers an unparsed word in a text, sees two parses, and searches the corpus for every word that uses a suspect suffix. She adds a stem for a name, and hands the roots file to Motif.

- **Goals.** See what the grammar does on real text; find the words that exercise a morpheme; propose new stems without touching the project.
- **Data.** A FieldWorks project with 3,000 to 30,000 entries and a Grammar Guide; a corpus folder of 1,000 to 10,000 files; 20,000 to 100,000 distinct wordforms.
- **Skills.** Morphology terms, stem classes, glosses, regular expressions. Lacks time: she will not read a manual.
- **Workflows.** Open a project, hover and the analysis panel, morpheme Search, Words view, Root Finder, Add stem, Guide view.
- **It works when** a search covers the whole corpus and says how many words it did and did not look at, a "no parse" is a real no, and anything she adds can be handed to Motif.

## The Writer

**Vignette.** Mwajuma writes stories and school texts in her mother tongue in a text editor. She has never opened FieldWorks; a linguist gave her a project folder. She wants a squiggle when she mistypes a word, and a fix she can click.

- **Goals.** Spell-check a draft; accept a correction or say "this word is fine"; trust that a quiet page means correct.
- **Data.** One draft of 500 to 5,000 words, a growing folder of drafts, and sometimes a 50,000-word list pasted in to check.
- **Skills.** Fluent in the language and its writing; competent with a word processor. Lacks morphology terms ("stem", "class", "gloss", "parse"), regular expressions, FieldWorks, JSON and settings files.
- **Workflows.** Spell check in the editor, quick fixes (Fix to, Ignore, Add to the word list), the language status bar.
- **It works when** every word the grammar cannot read is marked, nothing is marked twice, nothing needs a setting, and a skipped file says so on the file.

## The Translator

**Vignette.** Reuse Motif's [translator in Paratext](https://github.com/sillsdev/motif/blob/main/docs/pitch/pitch.md): she finishes a draft of Mark 4, three words are flagged (two typos, one new word), and a back-translation helps the consultant. In vern, the draft is a USFM project folder open in VS Code.

- **Goals.** Check a chapter or a book before a consultant check; see which words are new; keep names consistent.
- **Data.** A Paratext project folder: 27 to 66 book files, 30,000 to 150,000 tokens, 5,000 to 15,000 distinct words, with English markers, footnotes and references mixed in.
- **Skills.** Strong on the text and the source languages; some linguistics. Lacks FieldWorks and grammar-building.
- **Workflows.** Open a project (often a grammar from a linguist), spell check across a folder, Words view per book, Word Report for a consultant, Add stem for names.
- **It works when** one pass covers the whole book, names and new words are separable from typos, and the report can be sent to a consultant as it is.

## The Academic

**Vignette.** Dr Rao studies verb morphology in a corpus of 8,000 files. She cites forms, counts them, and has to explain to a reviewer exactly what produced the numbers. She reads the grammar as a measuring instrument.

- **Goals.** Count the words and tokens of a morpheme, a root or a category; list the forms with places; rerun a result next year and get the same one.
- **Data.** A corpus of 1,000 to 10,000 files and 50,000 to 500,000 distinct wordforms; a grammar she did not write.
- **Skills.** Linguistics, statistics, scripting. Lacks patience with a count that silently stops; does not trust a number without its denominator.
- **Workflows.** morpheme Search, Words view, Word Report, Guide queries, the sample grammar download to reproduce.
- **It works when** every number comes with what it covers (files, words, grammar and engine version, settings), nothing is truncated without saying so, and results leave vern as a file.
