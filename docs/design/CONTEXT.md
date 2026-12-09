# vern research round 1: shared context (2026-12-07)

vern (github johnml1135/vern, clone /home/johnm/work/vern) is a **tech demo** that lets people get their hands on PanGloss
(the parser engine for FieldWorks grammars), especially after building a grammar in Motif. It runs on the FieldWorks
projects people have locally (`C:\ProgramData\SIL\FieldWorks\Projects\<name>\<name>.fwdata`; from WSL
`/mnt/c/ProgramData/SIL/FieldWorks/Projects`).

Owner decisions:
- A VS Code extension in TypeScript, with React views (webviews). The UI should later be reusable in Paratext 10 and on the web, but not yet.
- **v0 engine = the PanGloss CLI** (`pangloss serve`; `screen` is a serve op since v0.39.24), bundled or downloaded at a pinned release. WASM is future work; keep one TS engine interface so it can be swapped later.
- The demo never writes to the FieldWorks project.
- Features: spell checker; analysis view (words, then morphemes, then glosses; hover a morpheme for its entry: description, senses, ...); morpheme search (screen + analysis; Motif has Query v2 for this); Grammar Guide viewer AND editor for Motif's multi-writing-system Markdown (`fwmd: 1`).
- There will be quite a few views and a lot of grilling. Your job is research plus a proposed design, with the open questions ranked so the owner can be grilled on them.

Prior notes (read first, do not redo):
- /home/johnm/work/vern-notes/orientation-2026-12-07.md (PanGloss: CLI, serve protocol, screen, WASM)
- /home/johnm/work/vern-notes/motif-orientation-2026-12-07.md (Motif: Guide format, Query v2, analysis shapes, spell check)

Sources (READ ONLY; never edit, build in, or check out branches there):
- PanGloss: /home/johnm/work/PanGloss.worktrees/seed-main (or `git -C /home/johnm/work/PanGloss show origin/main:<path>`)
- Motif: /home/johnm/work/motif.worktrees/seed-main (or `git -C /home/johnm/work/motif show origin/main:<path>`); Motif's textediting/ folder holds the fwmd spec
- FieldWorks: /home/johnm/work/FieldWorks (read only)
- Grammars and sample projects: /home/johnm/work/grammars-rig (read only), /mnt/c/ProgramData/SIL/FieldWorks/Projects (read only)
- PanGloss binaries: `gh release download v0.39.24 -R sillsdev/PanGloss -p pangloss-linux-x64 -D <your scratch dir>`. Only download and run if your brief says so. Run under `systemd-run --user --scope -p MemoryMax=4G nice -n 10 ...`, never inside a FieldWorks project folder, and only on a COPY of a .fwdata.

Rules: read only, except your report file and a scratch dir under /tmp/claude-1000/vern-<area>/. Cite evidence as path:line or command. Mark anything unverified. No messages to other sessions. Report file ≤ 250 lines with these sections: Findings (with evidence), Proposed design (views, data flow, TS types where useful), Open questions for the owner (ranked, each phrased "A or B, I'd choose A because ..."), and Proposed issues (title + 2 lines each).
