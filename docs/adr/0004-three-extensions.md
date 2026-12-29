# 4. The Guide leaves vern; three extensions

Date: 2026-12-16
Status: Superseded by [ADR 0007](0007-one-extension-no-motif.md)

## Context

The Grammar Guide stack (the viewer, the live editor, the checks, queries, pickers, working copies and export) was about 16,000 of vern's 53,000 source lines and its most-changed area. Almost none of it shows a PanGloss op.

## Decision

Three VS Code extensions. Vern shows PanGloss: spell check, analysis, search, Words and the Root finder. FieldWorks Linguistic Markdown is its own extension, in the Fieldworks-Linguistic-Markdown repository: the Guide preview, live editor and format. Motif requires both. The Guide code leaves vern now.

## Consequences

- vern still reads `.fw.md` (and `fwmd: 1` Markdown) for spell check, hover, search and Words, in the languages its markup declares, like any other format. With no `fwmd` language contribution a `.fw.md` opens as Markdown.
- The features that mixed the two (interlinear checks, query results, morpheme pickers) have no home until the FieldWorks Linguistic Markdown extension is designed.
- A vern release after this has no Guide, and there is no replacement yet.
- Rejected: freezing the Guide inside vern, because it still costs review and tests on every change. Rejected: building on it, because it is against [ADR 0003](0003-vern-is-a-pangloss-showcase.md).
