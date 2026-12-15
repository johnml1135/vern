#!/usr/bin/env bash
# Refresh packages/fwmd/test/fwmd-fixtures from the FWMD standard (johnml1135/Fieldworks-Linguistic-Markdown) at one
# commit (read only: git show). Copies fixtures/l0..l3-*: input.md, expected.html and expected-errors.json, and writes
# VENDORED.md with the commit. `status.yaml` is not copied: that repository owns the table, vern only proposes its rows.
# Usage: scripts/vendor-fwmd-standard-fixtures.sh <fwmd-sha> [fwmd-repo]
set -euo pipefail
sha="${1:?usage: vendor-fwmd-standard-fixtures.sh <fwmd-sha> [fwmd-repo]}"
repo="${2:-${FWMD_REPO:-$HOME/work/Fieldworks-Linguistic-Markdown.worktrees/draft-initial}}"
here="$(cd "$(dirname "$0")/.." && pwd)"
dest="$here/packages/fwmd/test/fwmd-fixtures"
full="$(git -C "$repo" rev-parse "$sha^{commit}")"
find "$dest" -mindepth 1 -maxdepth 1 -type d -name 'l[0-3]-*' -exec rm -rf {} +
for f in $(git -C "$repo" ls-tree -r --name-only "$full" fixtures/ | grep -E '^fixtures/l[0-3]-[^/]+/(input\.md|expected\.html|expected-errors\.json)$'); do
  mkdir -p "$dest/$(basename "$(dirname "$f")")"
  git -C "$repo" show "$full:$f" > "$dest/$(basename "$(dirname "$f")")/$(basename "$f")"
done
cat > "$dest/VENDORED.md" <<MD
# Vendored FWMD fixtures

Source: johnml1135/Fieldworks-Linguistic-Markdown, commit \`$full\` (\`fixtures/l0..l3-*\`: \`input.md\`,
\`expected.html\`, \`expected-errors.json\`). The standard's \`fixtures/status.yaml\` is not copied: that repository owns it.

\`../fwmd-conformance.test.ts\` runs them: check parity for the \`fwmd.*\` codes against \`@vern/fwmd\`, and render parity
of the Guide preview's text (\`@vern/ui\` \`renderGuideBlocks\`, markdown-it-fwmd) against \`expected.html\`. Cases vern
does not meet are named, with reasons, in \`../fwmd-conformance-gaps.json\`.

Refresh: \`scripts/vendor-fwmd-standard-fixtures.sh <fwmd-sha>\`. Never edit the vendored files by hand.
MD
