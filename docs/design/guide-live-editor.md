# The live `.fw.md` editor (epic #237)

Decision: L25-L28 in [decisions.md](decisions.md). Evidence: the spike reports `review-2026-12/fwmd-live/mechanism-a.md` and `mechanism-b.md` in vern-notes (the code is PR #259, branch `fwmd-proto-b`). This note is the shape the children of #237 build to; the spike's numbers are in the report, not repeated here.

## What it is

A `CustomTextEditorProvider` for `*.fw.md` that shows the file the way Obsidian does: markup is hidden off the caret line, vernacular spans use their writing system's font, language and direction, and interlinear, `motif-*` and table blocks are the same React `GuideView` the Guide preview draws. On the caret line (or with the caret anywhere in a block) the source shows, dimmed. A user who does not want it keeps the text editor: the provider's priority is `option`, and "Reopen With" and `vern.fwmd.openLive` / `vern.fwmd.openText` switch.

## Architecture

```
extension host                                  webview (one per document)
-----------------------------------------       ---------------------------------
TextDocument  <-- single source of truth        CodeMirror 6 replica (@vern/fwmd-live)
   ^  |  onDidChangeTextDocument                  @codemirror/collab client
   |  v                                           decorations from the Lezer tree + caret
DocAuthority --WorkspaceEdit--> document          widgets -> GuideView (@vern/ui/guide-view)
SyncSession  <== protocol.ts messages ==>         history, search, lint, hover, quick fixes
fwmd-editor.ts (provider, CSP, commands)
```

- **`@vern/fwmd-live`** is host-agnostic: no `vscode`, no `node:*`, no `acquireVsCodeApi`. It holds the Lezer markdown extension (`lezer.ts`: bracketed spans, attribute blocks, fenced-div fences, YAML front matter at each record start, pipe tables), `spans.ts` (attribute block to look: `.v`, `ws=`, bold/italic/underline/superscript, the vernacular marks), `decorations.ts`, `widgets.tsx`, `editor.ts`, and the host side of sync (`authority.ts`, `session.ts`, `sim-host.ts` for tests and the browser harness). It depends on `@vern/fwmd` (parser, `scanAttributes`, `decodeRefs`) and, for widgets, on the `@vern/ui/guide-view` subpath only, because `@vern/ui`'s index pulls in every panel. Add the `packages/ui` lint rule (no host imports) to this package.
- **`packages/vscode`** owns the provider (`features/fwmd-editor.ts`), the webview entry and its Vite config, the HTML and CSP, and the wiring of the host checks below.
- **Rendering rule.** One decoration set is built from the syntax tree and the selection. Off the caret it hides `[`, `]{...}`, `](url){...}`, emphasis marks and `# `, draws `&#x20;`-style references as the character, turns front matter and `::: {field=...}` into cards and blocks into widgets. Markup never jumps because only caret-line lines change. With no focus everything is rendered.

## Sync (the TextDocument is truth)

The webview edits a replica. `@codemirror/collab` sends its unconfirmed changes to the host's `DocAuthority`, which turns each batch into one `WorkspaceEdit`. Every document change event (the text editor beside, undo, a formatter, git, a quick fix) returns as an update the webview rebases its unconfirmed typing over. Positions travel as line and character, so CRLF works. If the two disagree the host sends a fresh `init` (a resync) and the webview resets.

Rules the authority keeps: count the document events still queued, recognize the echo of its own edit, and compare texts only when quiescent (the first version reset the webview and lost typing under a slow `applyEdit`; the test that pins this fails on that code). The race (#275): an outside edit that moves the lines an in-flight edit was aimed at. The extension host stamps a `WorkspaceEdit` with the `TextDocument.version` it knows and the workbench turns it away if the text moved, so `applyEdit` answers false. The session tells that from a refusal by comparing `TextDocument.version` before and after; the authority takes the page's updates only in `commit`, after the document accepted them (`prepare`), so nothing is lost: the queued document events go first (the page rebases its typing over them), then the push is made again, up to five times. If the page does have to be reset, what it had typed and not yet sent is merged onto the new text: a three-way merge of the confirmed text, the host's new text (compared line by line, so typing between two distant outside changes keeps its place) and the unconfirmed typing. `init` says whether the page's last push was taken or refused (`drop`); typing the host took is already in the new text, and typing it refused would only be refused again, so neither is merged. The flush before a save gives up after 1 s, under VS Code's wait for a save participant. More than one editor per document: one session and authority per editor; another editor's change reaches a session as any outside change. The log keeps the last 2,000 updates; a client further behind gets a fresh start. Undo is the workbench's own (the page keeps no history), and typing is pushed after a 0.4 s pause, on blur and before a save (`flush`), so a burst of typing is one undo step (#272).

Save, dirty state, git diff and the text editor beside it come from the `WorkspaceEdit` path and are not re-implemented. Undo is the workbench's: Ctrl+Z in the page reaches the document (the integration test presses it), so one stack serves the page, the text editor beside and Edit > Undo.

## Protocol seam for Paratext 10 and the web

The webview and host speak the six messages in `protocol.ts` and a `DocumentPort`. A web page or a Paratext 10 host needs its own provider that implements them (the browser harness's simulated host is one). The checks stay request and response and host-owned: hover (`vscode.executeHoverProvider` rendered through `markdown.api.render`), diagnostics (`vscode.languages.getDiagnostics`), quick fixes (`vscode.executeCodeActionProvider`). Nothing in the package may import the host; a second host must not need a change to the package.

## What must be re-surfaced in the webview

Everything that hangs off a *text editor* silently stops applying inside a webview. Each is a child issue of #237, not something the spike did:

| Feature | Today (spike) | Needed |
|---|---|---|
| Spell squiggles, fwmd findings, Guide checks | Drawn from `getDiagnostics(uri)` as CM lint | Spell controller, language lens and Guide-check Problems must treat a document shown in the live editor as shown (`visibleTextEditors` is empty for it); #261 |
| Problems panel click | Reveals in the text editor | Reveal in the live editor; #261 |
| Language lens and `VernacularPainter` | Text-editor decorations | The webview already styles `.v` and `ws=` spans; lens status, breakdown and underlines need their own path; #261 |
| Hover (analysis table) | Works; CM `posAtCoords` throws `TypeError` on some lines with hidden-markup replace decorations | Diagnose and fix; #260 |
| Keybindings | Unverified | Ctrl+S, Ctrl+Z, Ctrl+F forwarded to the workbench; #260 |
| Fonts | Unverified | System fonts under the CSP's `font-src`, writing-system font fallback; #260 |
| Find in Files reveal | Opens with no selection | Select the match in the live editor; #260 |
| `motif-query` results | Definition card only (`GuideQueryRuns` is private to `features/guide.ts`) | Export it and draw the live results as the preview does; #260 |
| Structured edits | None; text only | Link picker, morpheme and gloss picking on interlinear lines via the #212 model, list bullets, pictures, `custom-style` divs; #263 |
| Large documents | O(document) decoration pass per edit, `ensureSyntaxTree` with a 150 ms budget | Viewport-limited rebuilds and a parse budget past about 5 MB; #264 |
| IME, RTL caret movement, screen readers | CDP IME composed Tamil; arrows hand-pressed; axe: only the scroller finding | A real-platform pass (Windows Tamil and Arabic, Keyman) before the default changes; #265 |

## Not in scope

The notebook API (read in the A report, not built) and the decorations mechanism (A) as a toggle. The canonical writer stays the only thing that rewrites a file: the live editor changes text only through the user's edits, so the fwmd round trip to FieldWorks is unchanged (O2).

## Cost and order

The spike estimated 4 to 6 engineer-weeks in five slices. Order of the children: #260 (real VS Code) and #261 (shown in the live editor) first, then #262 (sync), then #263, #264, and #265 (default) last, after a soak. Bundle work (drop the nested code-fence grammars, about 138 KB; lazy-load the editor bundle) rides with #260 and #264.
