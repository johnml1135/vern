# Persistent verdict cache: store, owner, preseeding (2026-12-07)

> **Status 2026-12-16 (#448).** Vern keeps no verdict or correction cache; PanGloss v0.43.2 answers a repeat itself (#1326). Where this page describes a Vern-side cache, it is the old design.

Scope: surface form -> verdict (accepted/rejected/undecided, pack, source), one namespace per (grammarId, lexiconHash), evicted whole, ~10 MB/namespace, 50 MB total, lists applied after lookup (O21; architecture doc "Caches belong at the service edge"). Labels: [obs] observed in source or a cited page, [est] my estimate, [unv] unverified.

## Facts from the PanGloss tree (seed-main, read-only)
- [obs] No persistent verdict store exists. `pg-cli/src/batch_result_cache.rs` is a batch-only replay cache: directory per SHA-256 key, JSONL rows, LRU eviction of key directories, `--result-cache-max-mib`, marker files so eviction never touches foreign folders. It keys on grammar file bytes + exe hash, which is exactly the key the architecture doc rejects for Vern.
- [obs] `pg-wasm/src/lib.rs` (~l.325) keeps an in-memory word cache, validated by `overlay_revision == runtime.snapshot().revision()`. `Revision` is `rev_N`, per process (`pg-lexicon/src/store.rs:216`), so it cannot validate anything persisted.
- [obs] The workspace already depends on `rusqlite 0.32` (bundled) in pg-cli, pg-facts, pg-stats, and `zstd`, `serde_json`, `sha2`. No `fst`, `redb`, `heed`, `sled`, `fjall` anywhere.
- [obs] Cascade plan D14/S.7 is an "exact front cache" of the top 10,000 words with analyses, built per grammar (plan.md l.404, l.545); Q12 (l.1523) asks about up to ~500k exact strings. That is a pack-time artifact, not a runtime memo.

## 1. Who owns the store: PanGloss, as a small core module, hosts supply a directory
Recommend one Rust implementation in PanGloss (a `pg-verdict-cache` crate behind the core dispatcher, O9), exposed as ops `verdict.get/put/stats` on all three transports. Reasons:
- One format, one eviction and byte-cap implementation, one key definition (grammarId, lexiconHash). Four host-side copies (TS, WASM-side JS, Paratext Node, C#) would disagree on the cap and key within a release.
- PanGloss computes grammarId; the host cannot. Keeping both together removes a cross-process key contract.
- Hosts differ only in where the bytes live. Native (`serve`, pg-ffi): PanGloss opens a file in a host-given directory. Web: PanGloss cannot reach OPFS from Rust directly with sync I/O on the main thread, so the host passes a read blob and receives a write blob (or the WASM runs in a worker with a sync access handle). That seam is the one place host code remains.
- Counter-argument: VS Code and Paratext are both Node; `node:sqlite` would give a TS-only path. That serves two hosts and not the web or FieldWorks. Reject.

## 2. Store options for ~1e4-1e5 small keys, read-heavy
Honest framing: a parse costs 5-6 ms/type on swh/sme and up to 90 ms. Any store below is 1-100 us per hit. A hit saves 99%+ of the time with every candidate; the choice is decided by build cost, size, concurrency, WASM, and safety. No store here is "fastest" in a way a user can feel.

| Option | Lookup | Size / 1e5 entries | Concurrency | Crash safety | WASM/OPFS | Added to pg-wasm | Licence |
|---|---|---|---|---|---|---|---|
| SQLite (rusqlite bundled, WAL, WITHOUT ROWID) | ~1 us p50 at 1M keys, WAL (vendor page, [TensorDB](https://tensor-db.github.io/TensorDB/performance/benchmarks)) | [est] 3-5 MB | many readers + one writer (WAL); safe across processes | ACID, journaled | yes: official sqlite-wasm, OPFS VFS `opfs-sahpool` has no multi-tab concurrency, `opfs`/`opfs-wl` do ([sqlite.org](https://sqlite.org/wasm/doc/trunk/persistence.md), [news](https://sqlite.org/wasm/doc/tip/news.md)); `opfs` needs COOP/COEP | [est] ~0.8-1 MB wasm; [unv] not measured | public domain |
| `node:sqlite` | same engine | same | same | same | n/a (Node only) | 0 | public domain / MIT |
| LMDB / heed | 3.2 us avg read, 700M keys ([Solana lookup post](https://bangnbx.github.io/posts/the-quest-for-microsecond-lookups-on-1-billion-solana-keys.html)) | [est] 4-8 MB (page granular) | many readers, one writer, multi-process safe | copy-on-write, safe | no (needs mmap) | n/a | OpenLDAP (permissive) |
| redb | 4.8 us at 700M (same post); ~0.6 us in vendor pages ([TensorDB](https://tensor-db.github.io/TensorDB/performance/benchmarks)) | [est] 3-6 MB | many readers, one writer, one process (file lock) | copy-on-write, safe | [unv] no OPFS backend known; needs a custom `StorageBackend` | [est] small | MIT/Apache |
| sled / fjall | no independent numbers found | [est] 3-8 MB | single process | sled is pre-1.0; fjall LSM | no | small | sled MIT/Apache; fjall MIT/Apache [unv] |
| `fst` set/map + append log | [est] sub-us per hit on an mmapped map | [est] 0.3-0.8 MB (words compress to ~3-8 B/key) | immutable file: unlimited readers, no locks | write temp, rename = atomic | yes: it is just bytes, load from OPFS blob | [est] tens of KB | MIT/Unlicense |
| Sorted flat file / JSON | binary search or parse-all: JSON parse of 1e5 rows is tens of ms, held in RAM | JSON [est] 3-5 MB | whole-file read | rename atomic | yes | 0 | n/a |

Notes:
- Benchmarks above are vendor or ad hoc, different hardware and sizes; I found no independent rusqlite vs heed vs redb comparison. Treat the latencies as same order of magnitude (about 1-5 us), not a ranking. [obs] The search returned no head-to-head page.
- `node:sqlite`: [obs] added in Node v22.5.0, Stability 1.2 release candidate in current docs ([Node docs](https://nodejs.org/dist/latest/docs/api/sqlite.html)). A Cursor forum report shows desktop Cursor on Electron 39.2.7 / Node 22.21.1 has it, while its remote server on Node 20.18.2 throws `No such built-in module: node:sqlite` ([forum](https://forum.cursor.com/t/cursor-remote-runtime-locked-to-node-20-breaks-modern-extensions-requiring-node-22-node-sqlite/151196)). [unv] I found no VS Code release note naming the extension-host Node version. Remote/SSH/WSL hosts may lag desktop. Do not depend on it; Vern's own `serve` child process avoids the question.
- The whole-namespace-eviction rule makes a database engine mostly unneeded: there are no updates, deletes, or range queries, only get, batch put, and drop the directory.

Recommendation: a two-tier format owned by PanGloss. Tier 1: an immutable `fst` map (surface form -> 1-byte verdict+pack index) per generation, mmapped on native and loaded as a blob on web. Tier 2: a small append-only log (checksummed records) for new verdicts since the last compaction, loaded into a bounded in-RAM map; compact into a new fst generation when the log passes ~1 MB, by write-temp-and-rename. Total cap in real bytes is then just file sizes, trivial to enforce, and identical on every host. Fallback if the owner prefers fewer moving parts: rusqlite in native, with the same logical schema, and a blob-only fst on web. SQLite is the safe boring choice; fst is smaller, lock-free, and runs the same in WASM. Either is invisible next to a 5 ms parse. Do not choose LMDB (no WASM) or sled.
Risk: a custom log format is code PanGloss must test (torn writes, concurrent appenders: use one writer process or an advisory lock). Confirm by a 1e5-entry prototype: bytes on disk, cold-open time, and p99 get in `serve` and in wasm.

## 3. Preseeding
Cost [est from 5-6 ms/type]: 1,000 words = 5-6 s CPU; 10k = ~1 min; 100k = ~10 min, all single-thread; bytes are 10-50 KB per 1k words in fst/log form (key ~10 B + verdict), far under the 10 MB cap.
- (a) A fixed 1,000 words: language-agnostic list does not exist; any list is per-grammar. The cache's whole value is warm start for words this user will type, and a generic 1k covers function words but not the project's stems. Saves ~5 s once. Not worth a feature.
- (b) Project inventory/Text frequencies in the background on first open: matches the user's words, costs minutes of CPU on an editor the user is using (must be idle-priority, capped, pausable), and on web there are no Texts (packs only), so it cannot cover web. Value is large only for batch-first use (open a text, see all flags at once). That case is already served by the per-request dedupe and the batch path.
- (c) Pack-time list in the .pgpack (D14): built once on a build machine, no user CPU, identical on every host including web, versioned with the grammar (grammarId changes -> list replaced), so it needs no invalidation code. Cost is pack size: 10k words x ~8 B in an fst is [est] 40-80 KB. This is a read-only tier 0 under the runtime cache.
Is the runtime cache then redundant? Not fully: the pack list covers frequent words only (Zipf: top 10k often covers most tokens of running text, [est] 80-90%, unmeasured per language); the tail (names, typos, rare forms) is what the runtime cache catches, and typos recur in an edit session. For most users the pack list removes most first-open cost and makes the runtime cache a small second-order aid. Both are cheap, so keep both; the runtime cache can be smaller than 10 MB.
Recommendation: (c) as the default. Build it from a frequency list in pack build and ship it as accepted/rejected only for words the cascade/parse resolved with certainty. Skip (a). Offer (b) only as an explicit "warm this project" command, later.

## 4. Grill questions
1. Q: Store location. A: PanGloss owns it in Rust, hosts give a directory/blob; or B: each host stores its own. I'd choose A because one cap, key, and format across four hosts is the only way the byte-cap rule stays true.
2. Q: Format. A: fst + append log; or B: SQLite everywhere. I'd choose A because a write-once-per-generation file is smaller, lock-free, WASM-trivial; B if you want zero custom file code and accept ~1 MB more in wasm.
3. Q: Ship a pack-time top-10k list (D14) in the .pgpack. A: yes, as tier 0; or B: runtime cache only. I'd choose A because it costs 40-80 KB, no user CPU, and no invalidation code.
4. Q: Background precompute of project words on first open. A: no, only an explicit command; or B: automatic idle task. I'd choose A because it competes with the editor, cannot work on the web, and the batch path already dedupes.
5. Q: Negative verdicts (rejected, undecided). A: cache accepted and rejected, never undecided (undecided means "not covered"); or B: cache all. I'd choose A because undecided can change when the cascade improves without a grammar change, and stale "maybe" values hide fixes.
