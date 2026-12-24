# 6. Vern does not parse .fwdata; the engine supplies project metadata

Date: 2026-12-24
Status: Accepted (owner decision)

## Context

`packages/fieldworks` currently streams `.fwdata` XML in Node (`ProjectIndex`, 925 LOC) and `packages/vscode/src/backup.ts` (480 LOC) unpacks `.fwbackup` archives on disk. This duplicates PanGloss's `.fwdata`/`.fwbackup` loader, risks silent drift on headword, LDML, and MSA rules, and blocks `.pgpack` and web hosts that have no `.fwdata` file.

## Decision

Vern treats the **engine** (PanGloss) as the sole reader of `.fwdata` and `.fwbackup` files. Vern switches existing callers to PanGloss ops (`lexiconSearch`, `inventory`, `ready.writingSystems`), files PanGloss issues for the remaining metadata gaps (entry-card lookup, writing-system exemplars and punctuation, optional `msaClass` on `generate`), and deletes `packages/fieldworks`'s XML reader and `.fwbackup` unpacking once those ship (keeping only snapshot-copy isolation where needed for live `.fwdata` locks).

## Considered Options

- Keeping a dual TypeScript `.fwdata` parser and `.fwbackup` unpacker (rejected: double parsing, silent rule drift against PanGloss, and blocks `.pgpack`/web hosts).

## Consequences

- Enables identical execution on `.pgpack` and web/Paratext hosts.
- Removes ~1,300 LOC of XML and backup code once the PanGloss ops ship.
