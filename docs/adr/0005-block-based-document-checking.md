# 5. Block-based document checking

Date: 2026-12-17
Status: Accepted (owner decision, rounds 3–4)

## Context

Checking large vernacular documents (10–20 MB, 200,000+ lines) in VS Code cannot block typing or restart the whole file on every keystroke, yet tracking edits with an edit-log patched onto line coverage produced stale diagnostics and mismatched spans. At the same time, [ADR 0002](0002-vern-is-ui-and-plumbing.md) forbids vern from owning verdict caches or linguistic rules: only a render memo of open-document findings belongs on the editor side.

## Decision

Open-document reading and checking is built around one time-sliced scheduler in the extension host and content-hashed **blocks** with a bounded **render memo**.

1. **Extension-host execution and shared scheduler.** Heavy text work stays in VS Code's extension host (no background worker thread). One shared scheduler runs all reading, hashing, and dispatching in 4–5 ms time slices so a typed key waits for at most one slice, ordered by: caret block first, visible lines, the rest of that document, and then other open documents. Targets on 10 MB / 200,000-line files are <= 50 ms typing hold and <= 1 s for visible lines once the **grammar** is loaded, with background progress for the rest. Matching VS Code's large-file limits, full checking runs up to 20 MB / 300,000 lines; above that, vern drops to visible-line checking with a notice and a "check the whole file anyway" action; above 50 MB VS Code provides no document to extensions, so vern reports that it cannot check the file.

2. **Content-hashed blocks and per-format cutting.** After a typing pause (scaled to the duration of the last scan), one scan finds every **block** boundary from scratch without an edit log. Each block is identified by a hash of its text and its dependencies (format, front-matter languages, open `:::` languages, used link definitions, and engine request settings such as checks, languages, and case policy). Unchanged blocks keep their **findings**; new or changed blocks are checked. Drawn marks and the known-word share are computed strictly from the newest scan and stored findings, so late answers cannot land at stale positions. Reading a file from disk (for Words and Search) reads its blocks in order.
   - **Plain text:** cut at blank lines (overlong blocks split at spaces).
   - **Markdown / FWMD (amended for `vern#563`):** `.md`, `.fw.md` and `.fwmd` are read by FieldWorks Markdown's parser, `markdown-it-fwmd/runs`, built on `markdown-it` and vendored at the commit in `fwmd.pin.json`. `markdown-it`'s block step finds top-level block boundaries, fed in ~16 KB text chunks from VS Code line ranges without joining the document into one string, and a block starts only where the parser's `canCutBefore` says a piece may be read alone. The parser says what a block takes from the text before it (open language divs, footnote and link definitions), and reads each block in steps. A long run with no such place (a list, a table, indented or `{.note}` paragraphs) is cut where the parser's `findCuts` says, into blocks of a few KB, each read with the divs and the list or table it starts inside of. `findCuts` parses all the text it is given in one step, so after an edit the scan searches again only around what differs from the last scan's copy of the run, by the four steps of its README, and a run over 512 KB or 20,000 lines is not searched. That copy is compared, not patched: there is still no edit log. What cannot be cut (one paragraph, a quote, a footnote, a list holding a `{...}` line) is one block: over 128 KB it shows a notice with "check anyway", as does a line over 100 KB (`vern#616`).
   - **USFM:** cut at markers SIL Machine's `machine.js` stylesheet classifies as paragraph, chapter, or book markers — never `\tr` or `\v` (passed with their book and verse context).

3. **Per-block render memo and ADR 0002.** Vern keeps a per-block **render memo** in memory under five limits agreed with the PanGloss lead, fitting [ADR 0002](0002-vern-is-ui-and-plumbing.md) because it serves only the active editor view and keeps PanGloss as the sole authority on **verdicts**:
   - kept only for blocks currently in an open document (dropped when the block or document closes, never written to disk);
   - used only for that document's editor marks and known-word share (hover, Words, suggestions, and other documents ask the **engine** directly);
   - dropped whenever the **inputs stamp** changes (`sillsdev/PanGloss#1397`), with old marks allowed to stay on screen while the re-check runs without counting as current;
   - stores only finished answers (`incomplete` and `skipped` verdicts are asked again);
   - stores no suggestions, morphological analyses, or accepted-word lists.

   **Word lists** (`.pangloss/word-lists.<language>.toml`, `pangloss-word-lists/v2`) are PanGloss's to apply, as **Added stems** are (amended for `sillsdev/PanGloss#1328`, `vern#448`). Vern sends them with `wordLists` when a session loads (and on a reconnect or reload, as it does the lexicon) and on every edit (Add word, Ignore word, a file change or delete), which alters PanGloss's **inputs stamp**. That triggers a fast cached background re-check (visible blocks first, old marks kept until new answers arrive), exactly as a new **Added stem** does, while PanGloss keeps its own word-verdict cache warm (a list is read after it). An **accepted word** answers `accepted` and counts as known in the known-word share; an **ignored word** answers `ignored`, draws no mark and is counted neither as known nor as unknown. Vern no longer filters **findings** by list at draw time. Draw time still re-applies severity settings with no `check` calls.

4. **Typing hold-back.** A **finding**'s squiggle is hidden only while a word is being actively edited (from an edit touching that word until the caret leaves it via space, punctuation, Enter, arrowing out, or clicking elsewhere). Clicking or arrowing onto an existing misspelling keeps the squiggle, lightbulb, and `Ctrl+.` quick fixes. The underlying **finding** stays in the **render memo** (only the draw step omits the diagnostic, which also keeps unfinished words out of Problems while typing), and the status-bar share stays on the last complete figure until the re-check finishes.

5. **Build order.** Implementation proceeds in five steps, each deleting the old code it replaces:
   1. Block reading (with proof of ~16 KB chunking across shapes, unjoined line-range reads, scan cancellation on text change, the 100 KB line limit, and real USFM translations).
   2. Hover.
   3. Visible-line vernacular colours.
   4. Spell check (waits on `sillsdev/PanGloss#1397` for the **inputs stamp**).
   5. USFM block reading via `machine.js` (waits on a `machine.js` release).

## Consequences

- Whole-document reads, per-feature debounces, and ad-hoc coverage maps are replaced by one block-based pipeline; `open-documents.ts` shrinks to document ownership and scheduling.
- Asking PanGloss per unique word within a check run and caching only **findings** per block removes repeated batch calls while preserving [ADR 0002](0002-vern-is-ui-and-plumbing.md)'s boundary.
- **Rejected:** patching a block list with an edit log (design A), because edit tracking caused stale-result bugs while full boundary scans are cheap.
- **Rejected:** a hand-written Markdown block scanner, which carried the highest syntax-drift risk compared with `markdown-it`.
- **Rejected (`vern#563`):** a Markdown reader of vern's own, on `micromark`. It read valid language markup differently from the editor the file is written in, so words were checked in the wrong language or not at all.
- **Rejected:** keeping vern's own USFM reader, in favor of SIL Machine's `machine.js`.
- **Rejected:** hiding squiggles on any caret touch, because it breaks `Ctrl+.` quick fixes unless quick-fix lookup is decoupled from diagnostics.
- **Rejected:** a background worker thread, unnecessary with 4–5 ms time slices in the extension host.
- **Rejected:** shipping the new spell check behind a setting or feature flag; each build step replaces and deletes the old code directly.
