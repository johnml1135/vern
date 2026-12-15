# OpenDocuments: one owner for an open document's reads (#454, epic #453)

`packages/vscode/src/open-documents.ts`. vscode-free, in process. The Grammar Guide is its first consumer
(`features/guide.ts`); spell, analysis and the language lens follow in later PRs of the epic.

## The interface

```ts
const docs = new OpenDocuments<V, R, S>({ reader, newState, log });
// events in (one thin adapter: open, change, close)
docs.open(view); docs.change(view); docs.close(key);
// what a feature calls
docs.read(key, version)            // Promise<{ value: R, version } | undefined>
docs.get(key) / docs.all()         // the record: view, version, state, signal, latest(), isCurrent(v), publish(v, fn)
docs.onQuiet(fn); docs.onClose(fn) // the scheduler's output; the one cleanup
docs.defer(name, fn); docs.invalidate(); docs.dispose();
```

The central call is `read(key, version)`. The brief's `read(uri, ranges, version, signal)` has no `ranges` here
because the Guide reads a whole document; the record's own `signal` is the cancel scope, so no caller passes one.
Block ranges arrive with the spell consumer, whose unit is a paragraph or line batch.

## What it hides

- **One record per open document**, made at `open` and dropped at `close`; a reopen is a new record with fresh
  state. An old `TextDocument`'s late handlers cannot reach it (`recordOf` compares the document).
- **The version, and the drop.** A result whose version has moved is never published: `record.publish(version, fn)`
  is the one gate. VS Code moves the findings already shown, so there is no mapping layer and no clearing on edit.
- **One scheduler.** After an edit, consumers (`onQuiet`) run once the document has been still for 300 ms, rising
  to 800 ms with size (TypeScript's `min(max(ceil(lines/20), 300), 800)`). `defer(name, fn)` is the same timer for work
  that is not one document's (a workspace change).
- **One abort scope per version.** `record.signal` aborts on the next edit and on close. A running read is aborted
  with it, except a read started on the reader's maximum wait (typing that never pauses still gets a read every 10 s
  on a very large Guide): that one survives edits and says which version it was made for. The same signal goes
  to the Guide's engine calls: the example checks pass it to every `analyze`, and the query search takes it as a
  caller of a shared run (`GuideQueryRuns.run`), which stops only when every caller has left, so the preview going
  away does not cancel the Problems panel's search.
- **A throw is contained.** A consumer or a publish that throws is logged; the other consumers still run. A late
  event from the old document of a reopened file is ignored.
- **Small or large.** The reader decides (`features/guide-reader.ts`): a small Guide is parsed on the host, a large
  one in the worker thread after a quiet time. Features see one `GuideAnalysis` (parse, outline, block lines, gloss
  numbers) for one version. `LargeGuideWorker` only runs a job and ends the worker when its signal aborts.
- **Per-document state.** `S` goes with the record. The Guide keeps only what is on screen: the outline and lenses
  carried through edits, the last query results, the cap's omitted count, the first-read wait (`guide-state.ts`).

## What consumers no longer do

Keep a per-document map, forget it on close, count runs, compare `doc.version`, check `doc.isClosed`, branch on
`isLarge`, run their own debounce, or own a worker client. The Guide's close handler is `docs.close(key)` and one
`onClose` that clears what was published. ADR 0002 holds: nothing here caches an engine answer; the one read per
version is plumbing and the state is a render memo.

## Not here yet

Slicing a read into caret, visible and idle batches with a time budget and a coverage count (spell's unit).
