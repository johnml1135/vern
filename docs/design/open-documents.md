# OpenDocuments: one owner for an open document's reads (#454, part of #468, epic #453)

> The Grammar Guide, this module's only consumer, left vern ([ADR 0004](../adr/0004-three-extensions.md)). The module and its tests stay, unused, until the owner decides its design; the Guide text below is history.

`packages/vscode/src/open-documents.ts`. vscode-free, in process. The Grammar Guide is its first consumer
(`features/guide.ts`); spell (#455), hover and analysis (#456) and the language lens (#457) follow in their own
PRs. Design B of `vern-notes/review-2026-12/open-documents-interface.md`: readers and sweeps. This PR holds what the
Guide uses today; the sweep and the extraction reader come with spell, shaped by what spell needs.

## The interface

```ts
const docs = new OpenDocuments<V>({ log, concurrency? });
// events in: one adapter file (open-documents-adapter.ts), the only place that imports vscode for them
docs.open(view); docs.change(view, changes); docs.close(view); docs.look(key, { shown, active });
// a typed reader: its own result type R, state S, quiet period and maximum wait
const reads = docs.reader<R, S>({ name, eligible, quietMs, settleMs, maxWaitMs, newState, read });
reads.read(doc, { lane? })           // Promise<{ value: R, version } | undefined>
reads.latest(doc) / reads.state(doc) / reads.onQuiet(fn) / reads.forget(doc?)
// the record
docs.get(key) / docs.of(view) / docs.all()
doc.version / doc.look / doc.signal / doc.isCurrent(v) / doc.publish(v, fn)
doc.scope(token?)                    // AbortSignal: the record's, plus a caller's own
doc.run(name, work, { delayMs, lane }) // latest-only work that an edit does not abort, a newer run or close does
docs.onChange / onClose / onInvalidate; docs.defer(name, fn); docs.invalidate(); docs.dispose();
```

`read(doc, { lane })` reads the document's current version; the signal is the record's (`scope(token)` adds a
caller's). Reads wait in one queue ordered by lane (interactive first), then the active document, then arrival, with
`concurrency` running at once. A reader's `onRead(doc, read)` hears every finished read still wanted, before its callers
are answered: a read started on the maximum wait finishes for an older version, its callers were answered `undefined`
at the next edit, and the Guide takes its outline there and carries it through the edits made since (`adoptOutline`).

`look` is what the editors show of a document: shown in a tab (a text editor or the live Guide editor), and typed in.

## The adapter

`open-documents-adapter.ts` (`connectOpenDocuments`) is fed by the text-document events, the active editor and
`ShownDocuments`. The Guide's own inline adapter is gone. Preview scroll sync (`onVisibleRanges`) stays in `guide.ts`:
it is the preview's, not a reader's. After `dispose` the editor's late events do nothing.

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

## What consumers no longer do

Keep a per-document map, forget it on close, count runs, compare `doc.version`, check `doc.isClosed`, branch on
`isLarge`, run their own debounce, or own a worker client. ADR 0002 holds: nothing here caches an engine answer.

## Not here yet

Moved to wip/sweep-455 and coming back with spell (#455): range reads and the editor's visible ranges and carets in
`look`, `onLook`, `sweep()` (slices by the caret, the visible lines and the rest; coverage; hold-back of the word at
the caret) and the shared extraction reader (`extractSource` once per version).

## Departures from design B

- `Reader.forget(doc?)` (bumps an epoch, aborts what runs) serves `invalidate`.
- `onRead` is a reader hook: the Guide needs the outline of a late read, and no caller is left to take it.
