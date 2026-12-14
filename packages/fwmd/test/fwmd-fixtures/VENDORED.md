# Vendored FWMD fixtures

`l1-*/input.md` and `expected-errors.json` come from johnml1135/Fieldworks-Linguistic-Markdown at commit
`59e02a4` (`fixtures/`), the authority for FWMD L1. Vern runs the reader and its `fwmd.*` findings against them in
`../fwmd-l1.test.ts`; the HTML is not copied because vern does not render through FWMD yet (#318). Never edit them by
hand: copy the directories again from a newer FWMD commit and change the sha here.

Known difference: FWMD's check mode reports `fwmd.version.unsupported` on line 1 (the front matter's start); vern
reports it on the `fwmd:` line, as Motif's fixtures do. The test compares that code only.

The `l2-*` fixtures (`input.md` and `expected-errors.json`; the gloss fence, example groups and numbering) come from
the same repository at commit `723312d`. The `l1-*` ones stay at `59e02a4`: FWMD has since added l1 cases (columns,
likely-script, keyboard) vern does not read yet. `../gloss.test.ts` and `../fwmd-l1.test.ts` run the l2 ones.

Known difference: a list item is one paragraph in vern, so a gloss fence inside one (`l2-check-gloss-in-list-item`) is
read for its `fwmd.gloss.*` findings and then reported as `fwmd.syntax.unsupported-markup`, which FWMD does not.
