# 7. One extension (`vern`); no Motif dependencies

Date: 2026-12-29
Status: Accepted (owner decision)

Supersedes [ADR 0004](0004-three-extensions.md) and updates [ADR 0001](0001-vern-collects-motif-proposes.md).

## Context

[ADR 0004](0004-three-extensions.md) split Vern and FieldWorks Linguistic Markdown into separate VS Code extensions with Motif requiring both, and [ADR 0001](0001-vern-collects-motif-proposes.md) framed Vern's workspace collection around handing files off to Motif Drafts. Maintaining a separate `johnml1135.fwmd` extension added cross-extension API and packaging overhead, and exposing a Motif-targeted public extension API (`apiVersion`, `getPanGloss`, `onDidChangePanGloss`) coupled Vern to a consumer it no longer targets.

## Decision

- **One VS Code extension (`vern`):** `johnml1135.fwmd` merges into Vern; `Fieldworks-Markdown` becomes pure spec, Lua filter, and npm packages (`markdown-it-fwmd`, `@fwmd/editor`). Vern stays thin by pushing linguistic logic down to PanGloss and Markdown/editor logic down to `fw.md`.
- **Zero Motif dependencies:** Vern drops the Motif-targeted public extension API (`getPanGloss` / `onDidChangePanGloss`) and all Motif framing. Vern still reads FieldWorks projects read-only and stores workspace-local inputs under `.pangloss/` (PanGloss formats, never writing `.fwdata` or `.pgpack`).
- **Grammar Guide & Issues views:** When Vern adds read-only Grammar Guide and Issues views, it will consume PanGloss's `.fwdata -> .fw.md` converter ([sillsdev/PanGloss#1877](https://github.com/sillsdev/PanGloss/issues/1877)), not the Motif CLI.

## Consequences

- `docs/extension-api.md` and the public `apiVersion`, `getPanGloss`, and `onDidChangePanGloss` members of `VernApi` are removed. `PanGlossLocator` remains internal for Vern's own binary resolution.
- Vern's glossary, README, and extension metadata describe workspace inputs in PanGloss terms (`.pangloss/`), without Motif Draft or Apply framing.
- Merging `johnml1135.fwmd` into Vern happens in a follow-up PR. Until [sillsdev/PanGloss#1877](https://github.com/sillsdev/PanGloss/issues/1877) lands, Vern adds no Grammar Guide or Issues views.
- Rejected: keeping the Motif-targeted public extension API after removing Motif framing, because it would remain unused public surface.
- Rejected: shelling out to the Motif CLI for Grammar Guide or Issues views, because it would reintroduce a Motif dependency.
