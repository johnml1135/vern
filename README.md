# vern

vern is a tech demo. It lets people try [PanGloss](https://github.com/sillsdev/PanGloss) on a local FieldWorks grammar, especially one they built with [Motif](https://github.com/sillsdev/motif). It is also the testbed for deploying PanGloss into editors and the web.

Status: planning. Nothing is built yet. Work is tracked in [issues](https://github.com/johnml1135/vern/issues), milestone `v0 tech demo`.

## Planned features

| Feature | Status |
|---|---|
| Spell checker for vernacular text, from PanGloss parse results (later `screen`) | planned |
| Analysis view: words, morphemes, glosses; hover a morpheme for its entry (description, senses) | planned |
| Morpheme search using PanGloss `screen --query` and the analysis engine (aligned with Motif Query v2) | planned |
| Grammar Guide viewer and editor for Motif's multi-writing-system markdown (`fwmd: 1`) | planned |

The Guide viewer and editor are meant to become the basis for Paratext 10 apps later.

## Targets

- VS Code: first target.
- Web: a static demo page running the same React UI.
- Paratext 10: later, not yet started.

## Architecture

TypeScript and React. The views never talk to PanGloss directly; they use one engine interface.

```
 React views (packages/ui)      VS Code code (packages/vscode)
              \                        /
               PanGlossEngine  (packages/engine)
              /                        \
   native backend                   wasm backend
   `pangloss serve` child process   pg-wasm in a Web Worker
   (JSONL over stdio)               (web, Paratext later)
```

Decisions:

- D1: one TypeScript interface, `PanGlossEngine`: `loadProject`, `analyze(word|text)`, `screen(words)`, `search(query)`, `entry(id)`.
- D2: two backends. Native bundles a pinned `pangloss` release (sha256 checked) and runs `pangloss serve`. It is the quickest route to a demo and the only one that offers screen and query today. The wasm backend runs `pg-wasm` in a Web Worker. It is the target for web and Paratext, and it can load `.fwdata` once PanGloss adds `import_bytes` and `fromFwdata`.
- D3: the VS Code extension is Node-hosted, because a web extension cannot read `ProgramData`. Views are React webviews. The same React packages run in a plain browser page with the wasm backend and a file picker.
- D4: npm workspaces monorepo: `packages/engine` (interface and backends), `packages/ui` (host-agnostic React components), `packages/vscode` (extension), `apps/web` (Vite demo page). Bundling uses esbuild and Vite. Host-specific code stays out of `ui`.
- D6: the demo never writes to the FieldWorks project. Guide editing edits exported `*.fw.md` files. Writing back to FieldWorks is out of scope for v0; Motif owns that path.

## Development setup

Prerequisites: Node 22 LTS, VS Code with the WSL extension.

1. Keep the code in WSL (for example `/home/<you>/work/vern`) and open it from Windows VS Code through the WSL extension.
2. Press F5 to start an Extension Development Host.
3. For fast UI iteration, use the browser dev server for `apps/web`.
4. Before a demo, package a `.vsix` and install it in plain Windows VS Code.

FieldWorks projects live at `C:\ProgramData\SIL\FieldWorks\Projects\<name>\<name>.fwdata`. From WSL that is `/mnt/c/ProgramData/SIL/FieldWorks/Projects`. A `vern.projectsFolder` setting will override the location.

PanGloss reads the `.fwdata` file as last saved. A running FLEx may hold unsaved edits that vern will not see.

## Relation to PanGloss and Motif

- PanGloss (`sillsdev/PanGloss`) is the parsing engine. vern consumes tagged releases (`pangloss serve`, `pg-wasm`). Anything vern needs that PanGloss lacks is filed as an `upstream` issue.
- Motif (`sillsdev/motif`) is where grammars are built. vern reuses its data shapes (`ParserReading`, `ParserReadingMorph`, screen rows), the Query v2 AST (`motif.query.v2`) and the Grammar Guide format.
- Research snapshots from 2026-12-07 are in [docs/notes](docs/notes): [PanGloss](docs/notes/pangloss-orientation.md) and [Motif](docs/notes/motif-orientation.md).

## License

See [LICENSE](LICENSE).
