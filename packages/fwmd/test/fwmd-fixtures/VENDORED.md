# Vendored FWMD fixtures

`l1-*/input.md` and `expected-errors.json` come from johnml1135/Fieldworks-Linguistic-Markdown at commit
`dc06f7f` (`fixtures/`), the authority for FWMD L1. Vern runs the reader and its `fwmd.*` findings against them in
`../fwmd-l1.test.ts`; the HTML is not copied because vern does not render through FWMD yet (#318). Never edit them by
hand: copy the directories again from a newer FWMD commit and change the sha here.

Known difference: FWMD's check mode reports `fwmd.version.unsupported` on line 1 (the front matter's start); vern
reports it on the `fwmd:` line, as Motif's fixtures do. The test compares that code only.
