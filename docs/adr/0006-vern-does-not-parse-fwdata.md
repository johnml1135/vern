# 6. Vern does not parse .fwdata; the engine supplies project metadata

Date: 2026-12-24
Status: Accepted (owner decision)

## Context

`packages/fieldworks` currently streams `.fwdata` XML in Node (`ProjectIndex`, 925 LOC) and `packages/vscode/src/backup.ts` (480 LOC) unpacks `.fwbackup` archives on disk. This duplicates PanGloss's `.fwdata`/`.fwbackup` loader, risks silent drift on headword, LDML, and MSA rules, and blocks `.pgpack` and web hosts that have no `.fwdata` file.

## Decision

Vern treats the **engine** (PanGloss) as the sole reader of `.fwdata` and `.fwbackup` files. Vern switches existing callers to PanGloss ops (`lexiconSearch`, `inventory`, `ready.writingSystems`), tracks the remaining metadata gaps in PanGloss (entry-card lookup [sillsdev/PanGloss#1751](https://github.com/sillsdev/PanGloss/issues/1751), writing-system exemplars and punctuation [sillsdev/PanGloss#1745](https://github.com/sillsdev/PanGloss/issues/1745), optional `msaClass` on `generate` [sillsdev/PanGloss#1748](https://github.com/sillsdev/PanGloss/issues/1748)), and deletes `packages/fieldworks`'s XML reader and `.fwbackup` unpacking once those ship (keeping only snapshot-copy isolation where needed for live `.fwdata` locks).

## Considered Options

- Keeping a dual TypeScript `.fwdata` parser and `.fwbackup` unpacker (rejected: double parsing, silent rule drift against PanGloss, and blocks `.pgpack`/web hosts).

## Implementation Status (PanGloss v0.52.0)

Replaced by PanGloss v0.52.0 ops on live engine sessions:
- **Optional `msaClass` on `generate` (`#1748`):** `BuildWordController` and `features/build-word.ts` no longer read `ProjectIndex.msa(msaGuid)` (deleted `resolveMsaClass`); `msaClass` is passed only when already provided on the morpheme ref and otherwise omitted so PanGloss resolves it from `msaGuid`.
- **Entry/MSA lookup via `lexiconEntry` (`#1751`):**
  - `packages/engine/src/lexicon-entry.ts` adds `entryFromLexiconItem`, `canLexiconEntry`, and `entryFromEngine`.
  - `features/analysis.ts` resolves headwords in a single batched `engine.lexiconEntry({ entryIds })` call (`headwordsFromEngine`) for both `analysis.current` and hover, and serves `entry.get` via `entryFromEngine`.
  - `search-controller.ts` (`searchEntryChoices`) hydrates `<entryId>`, `entry:<entryId>`, `entry:<entryId>:<msaId>`, and `msa:<msaId>` via `engine.lexiconEntry` without scanning `ProjectIndex.entryIds()`; `features/search.ts` reuses only an already-ready engine for `"id"` / `"sample"` hydration (no cold `serve` start) and serves `entry.get` via `entryFromEngine`.
- **Writing-system metadata from `ready.writingSystems` (`#1745`):** `packages/engine/src/writing-systems.ts` adds `wsInfoFromReady(ready)` (mapping `tag`/`id`, `kind`, `direction`/`rtl`, `defaultFont`/`fontFamily`, `default`/`isDefault`, `exemplar`, `auxiliary`, `punctuation`, and `ldml`), exposed on `EngineSession.writingSystemsOf(project)` and wired into `analysis`, `search`, `build-word`, `languageLens`, `fwmd` host callbacks, `selection-projects.ts`, and `grammar-catalog.ts` (`catalogOf`).

Thin cold-startup / fallback surface still reading `ProjectIndex` or `.fwbackup`:
- Cold fallback before a `serve` is ready (no cold `serve` starts on passive UI hover, chip hydration, or initial startup discovery): `entryChoices` / `ProjectIndex.entry` fallback in `analysis.ts`, `search.ts`, and `search-controller.ts`, plus `ProjectIndex.ws()` before `ready.writingSystems` arrives (including `grammar-catalog.ts` pre-start routing, `added-stems.ts`, `language-host.ts`, and `api.searchExamples`).
- Legacy `vern.addRoot` / `vern.checkRoots` commands (`features/roots.ts` using `classPickerFromIndex` in `packages/engine/src/roots/picker.ts`), retained for tests without a PanGloss binary; live stem-class picking uses `inventory.stemClasses` (`classPickerFromCatalog`).
- Snapshot-copy isolation (`openProject` in `packages/fieldworks`) and `.fwbackup` unpacking (`packages/vscode/src/backup.ts`).

## Consequences

- Enables identical execution on `.pgpack` and web/Paratext hosts.
- Removes ~1,300 LOC of XML and backup code once the remaining cold-startup/discovery callers and legacy root commands are retired.
