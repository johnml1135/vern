# Changelog

Releases are also listed, with generated notes, on the [GitHub releases page](https://github.com/johnml1135/vern/releases). Breaking changes (a renamed or removed setting or command) are called out under each version.

## 0.3.0 (Preview)

First Visual Studio Marketplace release. Changes since 0.2.0:

### Marketplace

- The extension is published as `johnml1135.vern`, marked Preview, with a Marketplace README, this changelog and the MIT licence in its manifest.
- One build per platform: win32-x64, win32-arm64, linux-x64, linux-arm64, linux-armhf, alpine-x64, alpine-arm64, darwin-x64 and darwin-arm64 (every platform VS Code ships for, except web). Alpine builds carry the musl PanGloss binary; linux-armhf was smoke-tested only under qemu.
- PanGloss's licence and third-party notices ship inside every build.

### New

- **Vern sidebar.** An activity-bar container with Search, Words and the Grammar Guide. The Words view lists workspace wordforms per language as Unknown, Accepted, Other language or Ignored, with a regular-expression filter.
- **Root Finder.** Proposes roots for rejected words in batches, with ranked candidates, expandable parses and per-row Accept, Edit and Reject. Accepting saves a roots file and re-checks the words it explains.
- **Word report.** `Vern: Word Report` writes per-language totals, the primary language, a per-file table and unknown words as Markdown, for a workspace, folder or file.
- **Language status bar.** Each document's primary language and the share of accepted words per language.
- **Download sample grammar.** `Vern: Download sample grammar` fetches a pinned, sha256-checked release from motif-sample-grammars (once a sample is pinned in the build) into a folder outside FieldWorks and shows its licence and sources.
- **Extension API.** `getPanGloss()` lets other extensions read the bundled PanGloss path and version.
- **Spell check.** Reads `.pangloss` word and ignore lists, imports FieldWorks added words, sends PanGloss each span's ordered languages and checks only the visible and edited lines. "Add stem" and "Other..." in the quick-fix menu add a root from the grammar's own stem classes.

### Changed

- The search view is a keyboard-navigable results tree grouped by file, with a morpheme picker and filter chips.
- The Analysis panel is an interlinear card with parse tabs.
- Webviews share one VS Code-native control kit with codicons.
- New fern-frond activity-bar icon.
- Bundled PanGloss is v0.39.31 (was v0.39.24 at 0.2.0). Roots files are schema version 2 with camelCase keys; a version 1 file is refused with a message to recreate it.
- The Search editor panel is gone; Search lives in the Vern sidebar.

### Fixed

- Spell diagnostics clear when a file is deleted or renamed away.
- A setting change drops the running PanGloss resolution so the next call reads the new value, and a setting that changes nothing no longer stops running serves.
- Several Root Finder, Words and Search focus, keyboard and accessibility fixes.
