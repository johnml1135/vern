# OpenDocuments: one owner for an open document's record, TextSource, and BlockOutline (#454, #468, epic #453, ADR 0005)

`packages/vscode/src/open-documents.ts`. vscode-free, in process. Step 2 of the text-work redesign ([ADR 0005](../adr/0005-block-based-document-checking.md)) slimmed `OpenDocuments` down to document ownership, line-range `TextSource`, abort scoping, and lazy per-version `BlockOutline` caching, and wired it to hover (`features/analysis.ts`). Step 3 switched the language lens and vernacular painter (`features/language-lens.ts`, `language-lens.ts`, deleting `slices.ts`) to visible-range blocks (`±40` lines) with a per-document block-relative `Block.key` cache and async cursor-block hover. Step 4 switched spell check (`features/spellcheck.ts`, `spell-controller.ts`, `typing-holdback.ts`) onto `OpenDocuments` + `readBlock` + `routedWordsInExtraction` with a bounded per-block render memo, single-run word deduplication, word lists sent to PanGloss (`wordLists`), typing hold-back, and degradation ladder, and deleted `spell-ranges.ts`, `spell-lines.ts`, and `features/analysis.ts`'s `reads` / `quietWords` path.

## The interface

```ts
const docs = new OpenDocuments<V>({ log, source });
// events in: one adapter file (open-documents-adapter.ts), the only place that imports vscode for them
docs.open(view); docs.change(view, changes); docs.close(view); docs.look(key, { shown, active, visible?, carets? });
// the record
docs.get(key) / docs.of(view) / docs.all()
doc.version / doc.lineCount / doc.look / doc.signal / doc.isCurrent(v) / doc.publish(v, fn)
doc.scope(extra?)                    // { signal, dispose } — aborts on record signal or caller signal/token; dispose() removes token listener
doc.source()                         // cached line-range TextSource for this version (no whole-doc getText())
doc.outline(format, signal?)         // lazy, deduplicated, per-(version, format) BlockOutline via drive(scanBlocks(...))
docs.onChange / onClose / onInvalidate; docs.invalidate(); docs.dispose();
```

`outline(format, signal?)` scans lazily on first demand using `drive(scanBlocks(source, format, { signal }), { signal })`, deduplicates concurrent scans for the same `(version, format)`, and caches the completed `BlockOutline` until `change`, `close`, or `invalidate()`. An individual caller's `signal` aborting returns `undefined` to that caller without aborting the shared scan for other callers; only `change`, `close`, `invalidate()`, and `dispose()` abort the shared scan.

`look` is what the editors show of a document: shown in a tab (a text editor or diff), typed in (`active`), and optional `visible` line ranges and `carets`.

## The adapter

`open-documents-adapter.ts` provides `textSourceOf(doc)` (line-range `TextSource` caching `length` per snapshot and reading via `doc.getText(Range)`, never bare `doc.getText()`), shared front-matter head helpers (`headForFormat`, `headTextFor`, `documentBlockFormat`), and `connectOpenDocuments(docs, shown, accept)` fed by text-document events, the active editor, visible-range changes, and `ShownDocuments`. In `extension.ts`, `OpenDocuments` and `connectOpenDocuments` live inside `ProjectScoped`, so nothing runs or listens until a project is chosen (#482), and no document text is read until a feature calls `source()` or `outline()`.

## What it hides

- **One record per open document**, made at `open` and dropped at `close`; a reopen is a new record with fresh state.
  A late event from the old document is ignored.
- **The version, and the drop.** A result whose version has moved is never published: `doc.isCurrent(version)` and `doc.publish(version, fn)` gate late answers.
- **One abort scope per version.** `doc.signal` aborts on the next edit and on close; `doc.scope(token)` combines `doc.signal` with a VS Code `CancellationToken` and disposes its `onCancellationRequested` listener in `finally`.
- **A throw is contained.** A handler or publish callback that throws is logged and the others still run.
- **Lazy outline caching.** Repeated hovers or lookups on the same version reuse the cached `BlockOutline`, and `invalidate()` clears cached outlines on project reload or settings/config changes (`ProjectRegistry.invalidate` / `onInvalidate`).

## What consumers no longer do

Call bare `doc.getText()` on hover (`wordAt`), re-scan the whole file on every hover, leak `onCancellationRequested` listeners, or drop `AbortSignal` before `AnalysisController.lookup`. ADR 0002 holds: nothing here caches an engine verdict.

## Block reading (`packages/extract/src/blocks/`)

Step 1 built the block layer, Step 2 wired hover (`wordAt` / `provideHover` / `wordAtCursor` / `followNow`) onto it via `outline.indexAt(offset)` -> `readBlock(..., { checkAnyway: false })` -> `routedWordInExtraction`, Step 3 wired `features/language-lens.ts` and `VernacularPainter` onto visible-range blocks (`±40` lines, block-relative `Block.key` cache, async block hover, unconditional visible painting), and Step 4 wired `features/spellcheck.ts` and `SpellController` onto block reading with a bounded `Block.key` render memo (`inputsStamp`-invalidated, finished-only, aggregate `AcceptedShare`), single-run word deduplication, word lists sent to PanGloss (`wordLists`, ADR 0005 §3), typing hold-back (`typing-holdback.ts`), and degradation ladder (20 MB / 300k lines visible-only mode and `Block.oversize` diagnostics), deleting `spell-ranges.ts`, `spell-lines.ts`, and `analysis.ts`'s `reads`/`quietWords`. Step 5 switches USFM reading to `machine.js` blocks.
