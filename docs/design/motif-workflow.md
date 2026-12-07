# Motif workflow and concepts for vern (research, 2026-12-07)

Sources are read-only: `/home/johnm/work/motif.worktrees/seed-main` (Motif checkout, not edited). Paths below are relative to that root unless absolute. Unverified items are marked.

## Findings

### 1. User journey (after building a grammar in Motif)

1. Save the project in FieldWorks, then press **Refresh** in Motif. Refresh captures a new Baseline and checks warnings; it does not parse (`src/SIL.Motif.Help/Content/en/guide/refresh-numbers.md`).
2. Choose **Parse all words** to update parse results (same file).
3. Read **Progress** and **Texts**/**Words** for counts and results (`what-is-motif.md`, pages list).
4. Read the **Grammar Guide** for the structured explanation of the grammar: parts, sections, and query blocks (`grammar-guide.md`).
5. Open **Proposals**. Read Rationale and proposed changes; "Will Fill In" and "Will Change" are the effects (`proposals.md`).
6. **Try It** measures a Proposal on a copy; **Make Difference** compares words per Text; **Run Dry Run** records what would change (`proposals.md`, `review-a-proposal.md`).
7. Check siblings with `trial --siblings` when a short word list could miss breakage (`trial-siblings.md`).
8. **Apply…** writes to FieldWorks only after confirmation; the Receipt is shown; other open Proposals' evidence becomes outdated (`apply-to-fieldworks.md`).
9. Query a corpus with `motif query` at any time; it only reads (`query-a-corpus.md`).

What vern would add: a read-only stop between steps 4 and 5, where a user sees the same grammar through PanGloss in VS Code. vern never Applies (owner decision; CONTEXT.md).

### 2. Glossary (terms vern should reuse)

Source: `CONTEXT.md` (Motif root, about 1271 lines; entries cited by term, not line, since I read only part of it). `textediting/GLOSSARY.md` for editor terms.

| Term | One line | Source |
|---|---|---|
| Proposal | Named set of semantic changes proposed for FieldWorks; the unit that is tried and applied | CONTEXT.md, Proposal entry |
| Draft | Editable, unapplied Proposal row (ADR 0023 D3) | `docs/adr/0023-...md:41` (D3) |
| Trial | Measurement of a Proposal on a copy of the grammar | `trial-siblings.md`, `proposals.md` |
| Dry Run | Check and record what Apply would change, without writing | `proposals.md` |
| Apply | The only write to FieldWorks; one-way; reads back a Receipt | `apply-to-fieldworks.md` |
| Assessment | Immutable result made by a PanGloss-backed Assessor; carries no verdict | CONTEXT.md; ADR 0023 D1 |
| Gate | Green / loss / unmeasured status for a check | CONTEXT.md, Gate entry |
| Affected Set | Replaces Regression Selection (#1033) | CONTEXT.md; `docs/adr` (unverified which ADR) |
| Baseline | Captured snapshot of the project as FieldWorks last saved it | `refresh-numbers.md`, `open-a-project.md` |
| Refresh | Capture a Baseline and check warnings; no parse | `refresh-numbers.md` |
| Parse all words | Runs the parser over the words; updates parse results | `refresh-numbers.md` |
| Overview | Project summary page | CONTEXT.md, Overview entry |
| Default Selection | Saved word selection for a project (ADR 0023 D6) | `docs/adr/0023-...md:78` |
| Selection | Chosen set of words to measure | CONTEXT.md |
| Corpus | Words from texts, given as `.tsv`, weights `.json`, or folder of `.txt` | `query-a-corpus.md` |
| Text | FieldWorks meaning only (a Text object) | CONTEXT.md, Text entry |
| Document | Motif window/document for an open item (unverified exact scope) | CONTEXT.md, Document entry |
| Harvester / Harvest | Pulls data from sources into a Corpus | CONTEXT.md |
| Decisions Text | Text holding human decisions (unverified detail) | CONTEXT.md |
| Exhibit | Presentation artifact (unverified detail) | CONTEXT.md |
| Wordform, Occurrence | FieldWorks word and its occurrence in a text | CONTEXT.md |
| Disposition | Human decision on a word or Proposal item | CONTEXT.md |
| Hole | Gap in analysis (unverified detail) | CONTEXT.md, Hole entry |
| Trace | Explanation of why a word parses or fails (unverified detail) | CONTEXT.md, Trace entry |
| Receipt | Result record of an Apply | `apply-to-fieldworks.md` |
| Grammar Guide, Guide section | Structured grammar explanation, in FieldWorks Markdown | `grammar-guide.md` |
| FieldWorks Markdown (fwmd) | Pandoc Markdown profile used in Guide and comments | `textediting/GLOSSARY.md` |
| Source mode / Rich mode | Editor modes for FieldWorks Markdown | `textediting/GLOSSARY.md` |
| Record file | FieldWorks record YAML (ADR 0032). **Defined twice in CONTEXT.md** (about lines 72 and 209) | CONTEXT.md; `textediting/GLOSSARY.md` |
| Consultant mode / Autonomous mode | MCP surface never Applies; CLI autonomous may Apply only on green Gate | CONTEXT.md |
| Motif store | `Project.motif.db` beside the project (ADR 0023 D1) | `docs/adr/0023-...md:19` |

### 3. The store beside each project (ADR 0023)

- **Location:** sibling `Project.motif.db` beside `Project.fwdata` (`docs/adr/0023-one-store-beside-each-project-inside-a-byte-budget.md:19-21`). `src/SIL.Motif.App/ViewModels/WorkspaceShellViewModel.cs:597` checks `Path.ChangeExtension(fwDataPath, ".motif.db")`.
- **Format:** database; D1 does not name the engine. Machine-store SQLite is cited at `src/SIL.Motif.App/Services/MachineStoreRecovery.cs:9`. Project-store SQLite format: unverified.
- **Contents (D1, lines 21-24):** Proposals, revisions, jobs, Assessments, Reports, Receipts, applied index, corpus indexes, Harvest provenance, authored example sets, workflow records. Also Default Selection and per-run summaries (D6, line 78). Trial results are implied by D12 (Trial ownership, line 208) but not listed in D1: **verified in part**. Query results: **not found** in D1 or in the content read; unverified.
- **Configuration:** `<project>.motif.toml` (D6).
- **Corpus files:** primary corpus files stay outside the database (D1, ADR 0024 reference). Worker-root Baselines and PanGloss workspaces are files under the worker root (D5, line 61; default `%LOCALAPPDATA%/SIL/Motif`, overridable by `MOTIF_WORKER_ROOT`: CONTEXT.md, Machine store entry; unverified against code).
- **Readable by vern?** No documented read API for the store. D1 states the database is the workflow store; D7 covers backup and restore (`motif store backup/restore`), which is an upgrade path, not a read path. **Do not read `Project.motif.db` directly**: a read path would bypass the CLI's version and lock rules (`src/SIL.Motif.Commands/ProjectStoreCommand.cs:289-307`, lock and version exceptions). Read through CLI JSON output instead (section 4).
- **Size:** D8 target 100 MB per project (line 128).

### 4. Motif CLI verbs vern might use

Source: `src/SIL.Motif.Cli/Program.cs` (dispatch; labels at the lines cited) and `src/SIL.Motif.Cli/CliVerbCatalog.cs` (usage). Help pages: `src/SIL.Motif.Help/Content/en/guide/*.md`, `commands/`.

"Read-only" is **inferred from verb name and usage text**. The catalog has no read-only flag (CommandDescriptor.cs defines `AgentClass`/`CommandSurface` only, lines 27-64; `HumanOnly` pins human-only verbs). Verify each before relying on it.

| Verb | Purpose | Read-only? | Source |
|---|---|---|---|
| `guide list --project <fwdata> [--json]` | List Grammar Guide sections | Read (inferred) | CliVerbCatalog.cs:53-54; Program.cs:2280 |
| `guide show --project <fwdata> <GDR-n> [--as-of ...] [--json \| --format fw-md]` | Show one section, optionally as of a Proposal | Read (inferred) | CliVerbCatalog.cs; Program.cs:2280 |
| `guide edit ... --from-file <file \| -> [--draft <name>]` | Edit a section into a Draft | **Write** (to Draft, not FieldWorks) | CliVerbCatalog.cs |
| `guide add`, `guide source add/link/list`, `guide move`, `guide refresh-tables` | Guide structure and sources | add/move/source add/link write; list and refresh-tables: unverified | CliVerbCatalog.cs |
| `query subject ... [--out <file> [--format tsv\|jsonl\|words]]` | Corpus query by subject | Read (help: "only reads", `query-a-corpus.md`) | CliVerbCatalog.cs:31; Program.cs:2588 |
| `query forms ... [--where ...] [--at file:<fwdata>]` | Form-level query with grammar state | Read (same) | CliVerbCatalog.cs:43 |
| `query --schema` | Describe query fields | Read (inferred) | `query-a-corpus.md` |
| `evidence export --project <fwdata> [--out <path.json>]` | Export evidence as JSON | Read of store, writes a file (inferred) | Program.cs:1517, 1536 |
| `record export --project <fwdata> --out <path> (--record <guid> \| --all) [--kind <kind>] [--json]` | Export records to a file | Read of project, writes a file (inferred) | CliVerbCatalog.cs:163-164; Program.cs:549 |
| `import --project <fwdata> --file <path> \| --dir <folder> [--draft <name> [--strict]]` | Import edited record files into a Draft | **Write** to Draft | CliVerbCatalog.cs:159-160; Program.cs:523 |
| `trial --project <fwdata> <proposalId> --words <tsv> [--siblings]` | Measure a Proposal on a copy | Writes Trial results to store (inferred) | `trial-siblings.md`; Program.cs:1239 |
| `dry-run` | Record what Apply would change | Writes a record (inferred) | Program.cs:1198 |
| `apply` | Write to FieldWorks | **Write** (human-only in practice) | `apply-to-fieldworks.md`; Program.cs:1433 |
| `show` | Show a project item | Read (inferred) | Program.cs:997 |
| `overview` | Project summary | Read (inferred) | Program.cs:1996 |
| `log`, `citations`, `compare`, `report`, `parsimony`, `stats`, `jobs`, `progress`, `texts`, `word` | Reads of project state | Read (inferred, not checked) | Program.cs:1504, 1510, 1961, 1650, 1667, 3704, 3713, 3490, 3514, 3521 |
| `assess` | Create an Assessment | Writes store (inferred) | Program.cs:3590 |
| `store backup`, `store restore <dir> --project <fwdata> [--force]`, `store relocate`, `store prune` | Store housekeeping | Write (inferred); `store restore` is HumanOnly (CommandCatalog.cs:226) | Program.cs:3556-3588; ADR 0023 D7 |
| `delete` | Delete (unverified target) | Write | Program.cs:2861 |
| `config`, `setup`, `worker`, `selection`, `grammar`, `project` | Configuration and setup | Mixed (unverified per verb) | Program.cs:1620, 3543, 3550, 3313, 3214, 3440 |

HumanOnly list (CommandCatalog.cs, lines 65-226) includes `ApplyPendingResult` (line 77), `ComposedOperationsResponse` (line 204), and `StoreRestoreResponse` (line 226). Pending Changes verbs (lines 65-75) are Developer surface, HumanOnly.

### 5. PanGloss pin and how Motif gets the binary

**Pin:** `pangloss-release.json:2-3` is **version 0.39.15, tag v0.39.15**. CONTEXT.md says v0.39.17; that conflicts with the pin. The pin is the one that builds.

Assets (`pangloss-release.json`):
- linux-x64: `https://github.com/sillsdev/PanGloss/releases/download/v0.39.15/pangloss-linux-x64`, sha256 `afee9eaab598e02d5a68dce5a0f98e264dfffd62617a712342de86291cff78d5`
- win-x64: `.../pangloss-win-x64.exe`, sha256 `7766a6d953a152f7f1c677946b33bf81528ec47b2522fe522db939052069f1c0`
- `interfaces` block: describeSchemaVersion 2, grammarHealthSchemaVersion 6, batchTsv 5, facts schemaVersion 10, serveSchemaVersion 4, statsCacheVersion 13 (91-line file; the rest of the block was not read in detail).

**Download and verify (build time only, PowerShell):** `tools/PanGlossRelease.psm1`
- `Get-PinnedPanGlossArtifact` (line 37) reads the pin, checks version and tag (59-61), requires 64-char lowercase sha256 (68), requires HTTPS URL (74).
- Downloads with `Invoke-WebRequest -Uri $assetUri -OutFile` (87); checks non-empty (103); compares `Get-FileHash -Algorithm SHA256` (105-107).
- On Unix, adds owner-execute bit (112-119).
- Used by `build.ps1` and `tools/Test-PanGlossRelease.ps1`.

**Runtime:** `src/SIL.Motif.Host/Parser/PanGlossExecutable.cs` (182 lines) does **no download and no hash check**. `TryLocate` (about 40-50) checks, in order: the `MOTIF_PANGLOSS_EXE` override; a sibling build at `../PanGloss` (`NewestSiblingBuild`, 134-142, filtered to the pinned version); the file beside the application (`AppContext.BaseDirectory`). `PinnedVersion` (150-162) reads only the `version` field. File format: a bare executable named `pangloss` or `pangloss.exe`. Whether any other runtime path checks SHA256: **unverified** (grep of `src/` for `SHA256`/`Get-FileHash` was not run).

## Proposed design

- **Read path:** vern calls the Motif CLI with `--json` and `--project <fwdata>`; never opens `Project.motif.db`. Candidate verbs: `guide list`, `guide show --format fw-md`, `query subject/forms --out ... --format jsonl`, `evidence export`.
- **Never write:** vern does not call `apply`, `import`, `guide edit`, `guide add`, `store restore`. A demo-side guard should list these by name.
- **Grammar Guide viewer/editor:** read with `guide show --format fw-md`; edits go to a file for the user to import through Motif, or stay in vern's own buffer until the owner decides (open question 1).
- **Engine:** PanGloss CLI at the pinned version, via one TS engine interface (CONTEXT.md). Use the 0.39.15 pin unless the owner moves it; verify sha256 in the extension before running (the Motif runtime does not).
- **Views mapped to Motif concepts:** Analysis (words, morphemes, glosses) and spell checker are PanGloss; morpheme search uses `query forms` (Query v2); Guide viewer uses `guide show`.

## Open questions (ranked)

1. Guide editing: vern edits a Guide section in its own buffer, or only writes a file to import through Motif? I'd choose file-to-import because the demo must not write to FieldWorks and Motif already owns the Draft route (`import` verb, CliVerbCatalog.cs:159).
2. Store reads: wait for a Motif read API for Trial and query results, or use CLI JSON now? I'd choose CLI JSON now because direct SQLite reads bypass the version and lock rules (ProjectStoreCommand.cs:289-307).
3. Pin: 0.39.15 (pinned) or 0.39.17 (CONTEXT.md)? I'd choose 0.39.15 because it is what Motif builds and the pin is the only evidence of what has been tested.
4. Verification: should the extension check sha256 at download, though Motif's runtime does not? I'd choose yes because the extension runs the binary on the user's machine without a build step.
5. Read-only status: confirm each verb marked "inferred" before the demo depends on it. I'd choose a test that runs each verb against a copy because the catalog has no read-only flag.

## Proposed issues

- **Pin vern to PanGloss 0.39.15 with sha256 check.** Download the release asset, check the pinned sha256 from `pangloss-release.json`, and refuse to run on mismatch.
- **Expose Trial and query results to read-only clients.** Motif needs a documented read verb or JSON output so vern does not read `Project.motif.db`.
- **Add a read-only flag to the CLI catalog.** Each verb states whether it writes, so consumers can enforce it (CommandDescriptor.cs).
- **Resolve duplicate "Record file" definition in CONTEXT.md.** The term is defined at about lines 72 and 209.
- **Correct the PanGloss version in CONTEXT.md.** It says v0.39.17; the pin is v0.39.15.
