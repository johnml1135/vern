# Vendored Motif fixtures

Source: Motif (sillsdev), commit `138e940996cd3fdafc55edb30030ea8984567494`.

| Here | Motif path |
|---|---|
| `test/conformance/*.json`, `README.md` | `textediting/tests/conformance/` (the numbered Markdown fixtures, `projects.json`, `README.md`; not `records/`) |
| `test/fieldworks-markdown.spec.md` | `textediting/docs/formats/fieldworks-markdown.md` |
| `test/LICENSE.motif-textediting` | `textediting/LICENSE` |

License: `textediting/` carries its own MIT license (Copyright (c) 2026 SIL Global), copied beside the fixtures.
The fixtures are data under that license; vern's own code in this package is MIT too (see the repository LICENSE).

Refresh: `scripts/vendor-fwmd-fixtures.sh <motif-sha>`. Never edit the vendored files by hand.
