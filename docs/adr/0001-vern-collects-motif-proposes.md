# 1. vern collects; only Motif proposes changes to a project

Date: 2026-12-15
Status: Updated by [ADR 0007](0007-one-extension-no-motif.md)

## Context

Build a Word (#292), Find a Morpheme (#293), Added stems and the live Guide editor all produce things a linguist may want back in FieldWorks: a word they built, a stem the grammar lacked, a gloss tied to a sense. Each feature invites a "save to the lexicon" button that writes the FieldWorks project (`.fwdata`) or patches the **grammar pack** (`.pgpack`) so the next check sees it.

## Decision

vern only **collects**: words and data are kept in the workspace. vern never writes a FieldWorks project and never writes or patches a grammar pack. Collected data becomes a change to a project only in Motif, as one or more Drafts that a person Applies there.

## Consequences

- No vern feature has a "save to lexicon" or "add to grammar" action. Its actions are Copy, Search, Collect, and hand-off to Motif.
- A collected item is checked against the grammar as it is, so it stays "unrecognized" until Motif's Draft is Applied and the grammar pack is rebuilt. The UI says so, not "saved".
- Every collected file has a format Motif can read. The roots file for Added stems is the pattern.
- Rejected: writing `.fwdata` directly, because vern would then own FieldWorks' consistency rules and conflict with a running FieldWorks. Rejected: patching the `.pgpack` so a word "works" at once, because vern would show a grammar that no project contains.
