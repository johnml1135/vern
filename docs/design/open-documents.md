# OpenDocuments: one owner for an open document's reads (#454, #468, epic #453)

`packages/vscode/src/open-documents.ts`. vscode-free, in process. The Grammar Guide is its first consumer
(`features/guide.ts`); spell (#455), hover and analysis (#456) and the language lens (#457) follow in their own
issues. Design B of `vern-notes/review-2026-12/open-documents-interface.md`: readers and sweeps.

## The interface

```ts
const docs = new OpenDocuments<V>({ log, concurrency? });
// events in: one adapter file (open-documents-adapter.ts), the only place that imports vscode for them
docs.open(view); docs.change(view, changes); docs.close(view); docs.look(key, look);
// a typed reader: its own result type R, state S, quiet period and maximum wait
const reads = docs.reader<R, S>({ name, eligible, quietMs, settleMs, maxWaitMs, newState, read });
reads.read(doc, { range?, lane? })   // Promise<{ value: R, version } | undefined>
reads.latest(doc) / reads.state(doc) / reads.onQuiet(fn) / reads.forget(doc?)
// the record
docs.get(key) / docs.of(view) / docs.all()
doc.version / doc.look / doc.signal / doc.isCurrent(v) / doc.publish(v, fn)
doc.scope(token?)                    // AbortSignal: the record's, plus a caller's own
doc.run(name, work, { delayMs, lane }) // latest-only work that an edit does not abort, a newer run or close does
docs.onChange / onLook / onClose / onInvalidate; docs.defer(name, fn); docs.invalidate(); docs.dispose();
```

`read(doc, { range, lane })` is the brief's `read(uri, ranges, version, signal)`: the version is the document's now,
the signal is the record's (`scope(token)` adds a caller's). A read of a range is not the document's read. Reads wait in
one queue ordered by lane (interactive first), then by what the editor shows (the caret, the visible lines, the rest),
then the active document, then arrival, with `concurrency` running at once.

`look` is the editor's state per document as plain data: visible ranges, selections per editor, active or not,
shown with no text editor (the live Guide editor), which counts as wholly visible and has no caret.

## The adapter

`open-documents-adapter.ts` (`connectOpenDocuments`) is fed by the text-document events, the visible-range and selection
events and `ShownDocuments`. A document shown only in the live Guide editor has no text editor and is wholly visible. The
Guide's own inline adapter is gone. Preview scroll sync (`onVisibleRanges`) stays in `guide.ts`: it is the preview's,
not a reader's.

## What it hides

- **One record per open document**, made at `open` and dropped at `close`; a reopen is a new record with fresh state.
  A late event from the old document is ignored.
- **The version, and the drop.** A result whose version has moved is never published: `doc.publish(version, fn)` is
  the one gate. VS Code moves the findings already shown; nothing here maps a finding through an edit.
- **One scheduler.** After an edit each reader's `onQuiet` runs once the document has been still for the reader's
  quiet period (default 300 ms rising to 800 ms with size). `defer(name, fn)` is the same timer for work that is not
  one document's.
- **One abort scope per version.** `doc.signal` aborts on the next edit and on close; running reads abort with it,
  except a read started on the reader's maximum wait, which survives edits and says which version it was made for.
  Every Guide engine call (`runGuideChecks`, now required to take `signal`) and every query run
  (`GuideQueryRuns.run`, which stops only when every caller has left) takes a scope. The preview's run is scoped to
  its panel and the document (`previewScope` in `guide.ts`), so closing the panel stops what only it wanted.
- **A throw is contained.** A consumer, a reader, a timer or a publish that throws is logged and the others still run.
- **Per-document state.** `S` goes with the record. The Guide keeps only what is on screen: the outline and lenses
  carried through edits, the edits since the outline's version, the last query results, the cap's omitted count.

## The shared extraction reader

`extraction-reader.ts` (`extractionReader`): the text of a document through `extractSource` from `@vern/engine`, once
per version for every caller. Nothing registers it yet: the Guide has no use for it, and spell, hover and the lens
move onto it in their own issues.

## sweep()

`sweep.ts`: `sweep(docs, spec)` for a consumer that checks a document block by block (spell's unit). It reads the
document through a reader, chooses slices from the current `look` (the caret's block, then the visible lines with a
margin, then the rest; the active document first, a hidden one at idle), keeps a per-block memo of findings (a render
memo, ADR 0002: findings, never accepted or unknown word lists), forgets blocks no longer there, yields to the event
loop after a time budget, and publishes through the gate at a throttled pace. Coverage is `done` of `total`. The word
at the caret is held back from drawing (`hold`, until the caret leaves it or 1,000 ms) and only from drawing: the
findings still contain it. A block whose key is unchanged is not rechecked and its findings are placed at its current
offset. No production consumer yet; it is tested with fakes (an edit during a slice, close and reopen, two editors, a
document shown only in the live editor, 50,000 lines, a throwing check, a wrong or changed block key).

## What consumers no longer do

Keep a per-document map, forget it on close, count runs, compare `doc.version`, check `doc.isClosed`, branch on
`isLarge`, run their own debounce, or own a worker client. ADR 0002 holds: nothing here caches an engine answer.

## Departures from design B

- `Reader.forget(doc?)` (bumps an epoch, aborts what runs) serves `invalidate` and `sweep.rerun`.
- Extraction is registered nowhere, as above.
- `onLook` is an event on the module so a sweep can redraw its hold-back without polling.
