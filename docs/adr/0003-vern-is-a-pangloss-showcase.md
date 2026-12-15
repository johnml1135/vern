# 3. vern is a PanGloss showcase: a feature must show PanGloss

Date: 2026-12-15
Status: Accepted (owner decision)

## Context

vern grew fast, and not every feature was about PanGloss. Reading Word and LibreOffice drafts (#231, #405-#408) took a zip reader, size caps, damaged-XML refusals, style and language inheritance, a read-only draft view with its own watcher, and a time budget step. None of that shows anything PanGloss does. Other spell checkers do not read `.docx` or `.odt` in VS Code either: that belongs in a Word or LibreOffice add-in.

## Decision

vern is a demo, a show and tell for PanGloss, so people can see and feel what it does. A feature belongs in vern only if it highlights something PanGloss does that another app could use: a linguistic, translation, education or writing app. Many such features are welcome. A feature that is mostly about a file format, an editor or a workflow, and shows no PanGloss op, stays out, however useful it is on its own. The plumbing a showcase needs to run (reading the editor's text, positions, settings, the pinned binary) stays, and stays small.

Ask of every feature, in its issue and in review: which PanGloss op or result does this show, and which other kind of app could use it?

## Consequences

- Reading `.docx` and `.odt` drafts is removed, with its draft view, its watcher, its settings, the zip dependency and its time budget step. No shim and no migration: the feature goes.
- Spell check stays: it shows `check` and `suggest`. Analysis, morpheme search, the Words list and the Grammar Guide stay for the same reason.
- An issue that does not name the PanGloss op it shows is relabelled or closed. A feature that needs an op PanGloss lacks waits for it ([ADR 0002](0002-vern-is-ui-and-plumbing.md)).
- Rejected: keeping office reading as "free" now that it is written. It costs review, tests and attention on every change near search and spell, and it tells visitors vern is a document tool rather than a window on PanGloss.
