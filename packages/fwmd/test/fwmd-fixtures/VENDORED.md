# Vendored FWMD fixtures

Source: johnml1135/Fieldworks-Linguistic-Markdown, commit `723312dd6bf662da680b22d76132884981116b93` (`fixtures/l0..l3-*`: `input.md`,
`expected.html`, `expected-errors.json`). The standard's `fixtures/status.yaml` is not copied: that repository owns it.

`../fwmd-conformance.test.ts` runs them: check parity for the `fwmd.*` codes against `@vern/fwmd`, and render parity
of the Guide preview's text (`@vern/ui` `renderGuideBlocks`, markdown-it-fwmd) against `expected.html`. Cases vern
does not meet are named, with reasons, in `../fwmd-conformance-gaps.json`.

Refresh: `scripts/vendor-fwmd-standard-fixtures.sh <fwmd-sha>`. Never edit the vendored files by hand.
