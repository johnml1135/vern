#!/usr/bin/env bash
# Refresh packages/fwmd/test/conformance from Motif at a given commit (read only: git show).
# Usage: scripts/vendor-fwmd-fixtures.sh <motif-sha> [motif-repo]
set -euo pipefail
sha="${1:?usage: vendor-fwmd-fixtures.sh <motif-sha> [motif-repo]}"
repo="${2:-${MOTIF_REPO:-$HOME/work/motif}}"
here="$(cd "$(dirname "$0")/.." && pwd)"
dest="$here/packages/fwmd/test/conformance"
src="textediting/tests/conformance"
full="$(git -C "$repo" rev-parse "$sha^{commit}")"
rm -f "$dest"/*.json "$dest"/README.md
# Markdown fixtures only: the records/ folder belongs to the record-file format, which vern does not read.
for f in $(git -C "$repo" ls-tree --name-only "$full" "$src/" | grep -E '/([0-9]{2}-[^/]+\.json|projects\.json|README\.md)$'); do
  git -C "$repo" show "$full:$f" > "$dest/$(basename "$f")"
done
git -C "$repo" show "$full:textediting/docs/formats/fieldworks-markdown.md" > "$dest/../fieldworks-markdown.spec.md"
git -C "$repo" show "$full:textediting/LICENSE" > "$dest/../LICENSE.motif-textediting"
cat > "$here/packages/fwmd/VENDORED.md" <<MD
# Vendored Motif fixtures

Source: Motif (sillsdev), commit \`$full\`.

| Here | Motif path |
|---|---|
| \`test/conformance/*.json\`, \`README.md\` | \`$src/\` (the numbered Markdown fixtures, \`projects.json\`, \`README.md\`; not \`records/\`) |
| \`test/fieldworks-markdown.spec.md\` | \`textediting/docs/formats/fieldworks-markdown.md\` |
| \`test/LICENSE.motif-textediting\` | \`textediting/LICENSE\` |

License: \`textediting/\` carries its own MIT license (Copyright (c) 2026 SIL Global), copied beside the fixtures.
The fixtures are data under that license; vern's own code in this package is MIT too (see the repository LICENSE).

Refresh: \`scripts/vendor-fwmd-fixtures.sh <motif-sha>\`. Never edit the vendored files by hand.
MD
echo "vendored $full"
