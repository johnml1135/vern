# Working in a Guide: outline, folding, Run checks

For a Linguist with a Grammar Guide open as a file (a working copy, `*.fw.md`). The pictures use a made-up Guide of real size (about 1,600 lines, 14 parts, 16 sections, 12 queries) from `packages/vscode/test/suite/guide-fixture.ts` and the public MIT test grammar, not a real project. Vern reads the project and never writes to it.

## 1. Find your way around

Open the Guide. The **Outline** in the Explorer side bar lists the parts, the sections (`GDR-3 Section 3`), the headings under them and each `motif-query` block. The path above the text (the breadcrumbs) shows where the cursor is: part, section, heading. `Ctrl+Shift+O` (Go to Symbol) jumps to any of them by typing a few letters, for example `GDR-12`.

![The Outline lists the part, its headings and a query; the breadcrumbs name the section and heading under the cursor](img/working-in-a-guide-outline.png)

What you should see: one top-level entry per part, sections inside their part, and the heading you are in highlighted. 

## 2. Fold what you are not reading

Fold with the arrows in the margin, or `Ctrl+K Ctrl+2` to fold everything inside each part down to its heading lines. A part, a section, a heading, a `:::` block, a code fence and the front matter each fold.

![Every heading folded to one line, so the Guide reads as a table of contents](img/working-in-a-guide-folds.png)

## 3. Run the checks

Above the first line you see **Run checks**, and above each query Vern can run you see **Run query**. Until you press one, the Problems list says so and nothing has started:

![Before: the lens above the query, and Problems saying six queries have not run and why](img/working-in-a-guide-before-run.png)

Press **Run checks** (or the play button at the top of the editor). Vern starts the project's engine, which may take a moment the first time, checks the examples and runs the queries over the files in your folder. Each query's lens then shows its counts, and Problems lists what was found:

![After: the lens shows "1 confirmed, 0 maybe, 0 undecided"; Problems has one note per query and one for the example whose glosses differ](img/working-in-a-guide-after-run.png)

What you should see, and the cases that look odd:

- **Motif corpus queries are listed as not run.** A query such as `motif query corpus forms ...` is a Motif feature Vern does not run. It gets no **Run query** and appears once in Problems as an information note ("6 queries use Motif queries Vern does not run"), not as a warning on every block. The note lists every skipped block: in the Problems list expand the note (the arrow beside it) to see one line per block, and click one to go to it. A query Vern runs but that has a mistake in its `run:` line, or one the engine refuses, is still a warning.
- **No project open, or no project for the Guide's language.** Run checks tells you which, and starts nothing. Use `Vern: Pick FieldWorks Project`, or the sample grammar.
- **Nothing to run.** A Guide with no example and no runnable query shows no lens.
- **The engine will not start.** You get Vern's usual error message; the Guide stays "not run yet".
![The preview with its Run checks button above the Guide](img/guide-preview-run-checks-light.png)

![Problems: the note "6 queries use Motif queries Vern does not run" opened to one line per skipped block](img/guide-problems-skipped-queries-light.png)

- **Run checks in the preview.** The preview shows a **Run checks** button above the Guide. It does what the lens does: it starts the engine and the results appear in the preview and in Problems. While it works it reads "Running checks..."; if there is nothing to run, no project is open, or no project has the Guide's language, a line beside the button says which (the same words as the editor's message).
- **Edits.** Problems from the earlier text are cleared as you type. Press Run checks again to run on the new text.

A Guide never starts the engine by itself: that choice is yours.

## Persona review

- **Linguist (the one this is for).** Ana has a Guide of about 1,600 lines open next to Motif. Outline, Go to Symbol and folding answer "where is section 12" in seconds; before this she scrolled. Run checks gives her the example checks and query counts without hovering a word first. The walkthrough works for her: every step is a click or one keystroke. The preview has its own **Run checks** button at the top (see below), so she does not have to switch back to the editor.
- **Writer.** Does not use Guides; a Guide only reaches them if a linguist sends one. Nothing here changes their spell check.
- **Translator.** Same as the Writer: no Guide in their workflow.
- **Academic.** Reads Guide queries as measurements. The lens shows counts per query (confirmed, maybe, undecided); the full list and denominator are in the preview. The Problems note names how many corpus queries were not run and lists which: every skipped block is a line under the note.
