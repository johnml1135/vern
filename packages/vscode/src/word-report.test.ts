import {
  parseQueryText,
  type Result,
  searchFiles,
  searchFilesRouted,
  type WordClass,
  type WordVerdict,
  type WorkspaceOutcome,
  type WorkspaceWords,
} from "@vern/engine";
import { describe, expect, it } from "vitest";
import { queryEngine } from "../../engine/test/query-engine.ts";
import {
  generateWordReport,
  honouredTarget,
  inScope,
  type MorphemeSection,
  morphemeProgressText,
  morphemeSectionOf,
  provenanceOf,
  REPORT_PLACES,
  type ReportScope,
  type ScanStamp,
  scopedScan,
  scopeLabel,
  scopeWords,
} from "./word-report.ts";
import { SharedScan, WordsController, type WordsDeps } from "./words-controller.ts";

const occ = (path: string, lines: number[]) => ({
  occurrences: lines.map((line) => ({ path, line, column: 0, start: 0, end: 1 })),
  count: lines.length,
  perFile: new Map([[path, lines.length]]),
});
const scan: WorkspaceWords = {
  groups: [
    {
      project: "swh",
      wordforms: new Map([
        ["kitabu", occ("a.md", [0, 1, 2])],
        ["kitbau", occ("b.md", [4])],
      ]),
    },
  ],
  skipped: ["pic.png"],
  readErrors: [],
  truncated: 0,
  unrouted: new Map(),
  filesRead: new Set(),
  filesOmitted: 0,
};

/** A verdict for a group, as the Words view holds it. */
const vd = (c: WordClass): WordVerdict => ({
  class: c,
  bucket: c === "undecided" ? "non-word" : c,
});

function controllerFor(over: Partial<WordsDeps> = {}) {
  return (changed: () => void) =>
    new WordsController({
      async scan() {
        return { ok: true, value: scan };
      },
      async classify(_p, words) {
        const t: Record<string, WordClass> = { kitabu: "accepted", kitbau: "unknown" };
        return { ok: true, value: new Map(words.map((w) => [w, vd(t[w] ?? "unknown")])) };
      },
      labelOf: () => "Swahili",
      changed,
      log: () => {},
      ...over,
    });
}

describe("honouredTarget (vern#544)", () => {
  it("honours a save target only in the extension's Test mode", () => {
    expect(honouredTarget(true, "/tmp/x.tsv")).toBe("/tmp/x.tsv");
    expect(honouredTarget(false, "/tmp/x.tsv")).toBeUndefined();
    expect(honouredTarget(true, undefined)).toBeUndefined();
  });
});

describe("inScope", () => {
  const folder: ReportScope = { kind: "folder", fsPath: "/ws/texts" };
  it("takes everything for the workspace, the one file for a file, and a folder's descendants only", () => {
    expect(inScope({ kind: "workspace" }, "/anywhere/x.md")).toBe(true);
    expect(inScope({ kind: "file", fsPath: "/ws/a.md" }, "/ws/a.md")).toBe(true);
    expect(inScope({ kind: "file", fsPath: "/ws/a.md" }, "/ws/a.md.bak")).toBe(false);
    expect(inScope(folder, "/ws/texts/a.md")).toBe(true);
    expect(inScope(folder, "/ws/texts/deep/a.md")).toBe(true);
    // A sibling that shares the folder's name as a prefix is not inside it.
    expect(inScope(folder, "/ws/texts-old/a.md")).toBe(false);
    expect(inScope(folder, "/ws/other.md")).toBe(false);
    expect(inScope(folder, "/ws/texts")).toBe(false);
  });
  it("names the scope in the title", () => {
    expect(scopeLabel({ kind: "workspace" })).toBe("workspace");
    expect(scopeLabel(folder, (p) => p.replace("/ws/", ""))).toBe("folder texts");
  });
});

describe("generateWordReport", () => {
  const base = { scope: "workspace", signal: new AbortController().signal };

  it("writes the report over the Words pipeline: classes, places, skipped files", async () => {
    const r = await generateWordReport({ ...base, controllerFor: controllerFor() });
    const text = r.ok ? r.value.markdown : "";
    expect(text).toContain("Primary language: Swahili (100% of accepted word characters)");
    expect(text).toContain("| a.md | 3 | 3 | 0 | 0 | 0 | 0 |");
    expect(text).toContain("- `kitbau` (1): b.md:5");
    expect(text).toContain("Skipped, no extractor or unreadable: pic.png");
  });

  it("emits per-language Reasons tables alongside the total when two languages are present (#555)", async () => {
    const twoLangScan: WorkspaceWords = {
      ...scan,
      groups: [
        {
          project: "swh",
          wordforms: new Map([
            ["kitabu", occ("a.md", [0, 1, 2])],
            ["kitbau", occ("b.md", [4])],
          ]),
        },
        {
          project: "tam",
          wordforms: new Map([["book", occ("c.md", [0, 1])]]),
        },
      ],
    };
    const r = await generateWordReport({
      ...base,
      controllerFor: controllerFor({
        async scan() {
          return { ok: true, value: twoLangScan };
        },
        async classify(project, words) {
          const out = new Map<string, WordVerdict>();
          for (const w of words) {
            if (project === "swh")
              out.set(
                w,
                w === "kitabu"
                  ? { class: "accepted", bucket: "accepted" }
                  : { class: "unknown", bucket: "unknown" },
              );
            else out.set(w, { class: "other-language", bucket: "other-script" });
          }
          return { ok: true, value: out };
        },
        labelOf: (p) => (p === "swh" ? "Swahili" : "Tamil"),
      }),
    });
    const text = r.ok ? r.value.markdown : "";
    const section = (text.split("## Reasons")[1]?.split("\n## ")[0] ?? "").trim();
    expect(section).toBe(
      [
        "PanGloss's reason for each word's place. The counts are words and tokens.",
        "",
        "| Reason | Words | Tokens |",
        "| --- | ---: | ---: |",
        "| Accepted | 1 | 3 |",
        "| Another script | 1 | 2 |",
        "| Unknown | 1 | 1 |",
        "",
        "### Swahili",
        "",
        "| Reason | Words | Tokens |",
        "| --- | ---: | ---: |",
        "| Accepted | 1 | 3 |",
        "| Unknown | 1 | 1 |",
        "",
        "### Tamil",
        "",
        "| Reason | Words | Tokens |",
        "| --- | ---: | ---: |",
        "| Another script | 1 | 2 |",
      ].join("\n"),
    );
  });

  it("returns the scan's error as a value when check is unavailable", async () => {
    const r = await generateWordReport({
      ...base,
      controllerFor: controllerFor({
        async classify() {
          return {
            ok: false,
            error: { code: "unsupported_op", message: "this PanGloss has no check" },
          };
        },
      }),
    });
    expect(r).toEqual({
      ok: false,
      error: { code: "unsupported_op", message: "this PanGloss has no check" },
    });
  });

  it("reports progress as words are checked", async () => {
    const seen: string[] = [];
    await generateWordReport({
      ...base,
      controllerFor: controllerFor(),
      onProgress: (v) => seen.push(`${v.status} ${v.checked}/${v.toCheck}`),
    });
    expect(seen).toContain("checking 2/2");
  });

  it("is cancellable: a cancel while checking gives a report marked incomplete with what was checked", async () => {
    const ctl = new AbortController();
    const r = await generateWordReport({
      scope: "workspace",
      signal: ctl.signal,
      controllerFor: controllerFor({
        async classify(_p, _words, signal): Promise<Result<Map<string, WordVerdict>>> {
          ctl.abort();
          await new Promise((res) => setTimeout(res, 0));
          return signal.aborted
            ? { ok: false, error: { code: "cancelled", message: "stopped" } }
            : { ok: true, value: new Map() };
        },
      }),
    });
    expect(r.ok && r.value.markdown).toContain(
      "> Incomplete: cancelled after 0 of 2 words were checked",
    );
  });

  it("is cancellable while reading files: the result is a cancelled error, not a report", async () => {
    const ctl = new AbortController();
    const r = await generateWordReport({
      scope: "workspace",
      signal: ctl.signal,
      controllerFor: controllerFor({
        async scan(signal) {
          ctl.abort();
          await new Promise((res) => setTimeout(res, 0));
          return signal.aborted
            ? { ok: false, error: { code: "cancelled", message: "word scan cancelled" } }
            : { ok: true, value: scan };
        },
      }),
    });
    expect(r).toEqual({
      ok: false,
      error: { code: "cancelled", message: "word report cancelled" },
    });
  });

  it("adds the morpheme section only when a morpheme is given, and never runs the search otherwise", async () => {
    let ran = 0;
    const without = await generateWordReport({ ...base, controllerFor: controllerFor() });
    expect(without.ok && without.value.markdown).not.toContain("morpheme");
    const withM = await generateWordReport({
      ...base,
      controllerFor: controllerFor(),
      morpheme: {
        query: "PL",
        async run() {
          ran++;
          return {
            ok: true,
            value: {
              confirmed: [{ word: "vitabu", count: 2 }],
              undecided: 0,
              coverage: { words: { searched: 1, total: 1 }, files: { searched: 1, total: 1 } },
            },
          };
        },
      },
    });
    expect(ran).toBe(1);
    expect(withM.ok && withM.value.markdown).toContain("- `vitabu` (2)");
  });

  it("passes the morpheme search's progress to the report's caller, and says the searched count in words (#282)", async () => {
    const seen: string[] = [];
    const r = await generateWordReport({
      ...base,
      controllerFor: controllerFor(),
      onMorphemeProgress: (p) => seen.push(morphemeProgressText(p)),
      morpheme: {
        query: "PL",
        async run(_signal, onProgress) {
          const p = { files: 3, wordforms: 12_000, searched: 0, confirmed: 0, prescreened: 0 };
          onProgress?.({ ...p, searched: 4_000 });
          return {
            ok: true,
            value: {
              confirmed: [],
              undecided: 0,
              coverage: { words: { searched: 1, total: 1 }, files: { searched: 1, total: 1 } },
            },
          };
        },
      },
    });
    expect(r.ok).toBe(true);
    expect(seen).toEqual(["Searching for the morpheme, 4,000 of 12,000 words searched"]);
  });

  it("turns a morpheme search that cannot run into a skipped section and keeps the rest", async () => {
    const r = await generateWordReport({
      ...base,
      controllerFor: controllerFor(),
      morpheme: {
        query: "PL",
        async run() {
          return {
            ok: false,
            error: { code: "unsupported_op", message: "this PanGloss has no queryWords" },
          };
        },
      },
    });
    const text = r.ok ? r.value.markdown : "";
    expect(text).toContain("Skipped: this PanGloss has no queryWords");
    expect(text).toContain("## Unknown words");
  });
});

describe("scope filtering over the shared scan", () => {
  // kitabu is in a.md (3) and in texts/b.md (2, capped places: only one kept); kalamu only in other/c.md.
  const wide: WorkspaceWords = {
    ...scan,
    groups: [
      {
        project: "swh",
        wordforms: new Map([
          [
            "kitabu",
            {
              occurrences: [
                { path: "a.md", line: 0, column: 0, start: 0, end: 1 },
                { path: "texts/b.md", line: 1, column: 0, start: 0, end: 1 },
              ],
              count: 5,
              perFile: new Map([
                ["a.md", 3],
                ["texts/b.md", 2],
              ]),
            },
          ],
          ["kalamu", occ("other/c.md", [0])],
        ]),
      },
    ],
  };
  const inTexts = (p: string) => p.startsWith("texts/");

  it("keeps a word's exact count and per-file counts for the files in scope, and drops words with none", () => {
    const g = scopeWords(wide, inTexts).groups[0]?.wordforms;
    expect([...(g?.keys() ?? [])]).toEqual(["kitabu"]);
    const k = g?.get("kitabu");
    expect(k?.count).toBe(2);
    expect([...(k?.perFile ?? [])]).toEqual([["texts/b.md", 2]]);
    expect(k?.occurrences.map((o) => o.path)).toEqual(["texts/b.md"]);
  });

  it("leaves a word wholly in scope as it is and does not touch the scan it was given", () => {
    const all = scopeWords(wide, () => true);
    expect(all.groups[0]?.wordforms.get("kalamu")).toBe(wide.groups[0]?.wordforms.get("kalamu"));
    expect(wide.groups[0]?.wordforms.get("kitabu")?.count).toBe(5);
  });

  it("reads once for the Words view and the report together, and a workspace scope is the scan itself", async () => {
    const shared = new SharedScan();
    let reads = 0;
    const read = async (): Promise<Result<WorkspaceWords>> => {
      reads++;
      return { ok: true, value: wide };
    };
    const signal = new AbortController().signal;
    await shared.get(read, signal, false); // the Words view scanned
    const folder = await scopedScan(shared, read, inTexts)(signal, true); // `fresh` is not forwarded
    const everything = await scopedScan(shared, read, undefined)(signal, false);
    expect(reads).toBe(1);
    expect(folder.ok && folder.value.groups[0]?.wordforms.size).toBe(1);
    expect(everything.ok && everything.value).toBe(wide);
  });

  it("lists only the skipped files, read errors and unrouted counts of the scope", () => {
    const withNotes: WorkspaceWords = {
      ...wide,
      skipped: ["texts/pic.png", "other/pic.png"],
      readErrors: [
        { path: "texts/bad.md", message: "boom" },
        { path: "other/bad.md", message: "boom" },
      ],
      unrouted: new Map([
        ["texts/x.md", 2],
        ["other/y.md", 3],
      ]),
    };
    const folder = scopeWords(withNotes, inTexts);
    expect(folder.skipped).toEqual(["texts/pic.png"]);
    expect(folder.readErrors).toEqual([{ path: "texts/bad.md", message: "boom" }]);
    expect([...folder.unrouted]).toEqual([["texts/x.md", 2]]);
  });

  it("says, in a folder report, that the workspace wordform limit cut words and shows when the files were read", async () => {
    const shared = new SharedScan(() => new Date("2026-12-09T08:00:00Z"));
    const capped: WorkspaceWords = { ...wide, truncated: 7 };
    const stamp: ScanStamp = {};
    const r = await generateWordReport({
      scope: "folder texts",
      signal: new AbortController().signal,
      generated: "2026-12-09T09:00:00.000Z",
      stamp,
      stale: (st) => st.generation !== shared.generation,
      controllerFor: controllerFor({
        scan: scopedScan(shared, async () => ({ ok: true, value: capped }), inTexts, stamp),
      }),
    });
    const text = r.ok ? r.value.markdown : "";
    expect(text).toContain(
      "Generated 2026-12-09T09:00:00.000Z. Files read 2026-12-09T08:00:00.000Z.",
    );
    expect(text).toContain(
      "7 distinct words left out (the workspace wordform limit); words of this scope may be among them.",
    );
  });

  it("keeps the scan time and says the files changed when an edit lands while the report runs", async () => {
    const shared = new SharedScan(() => new Date("2026-12-09T08:00:00Z"));
    const stamp: ScanStamp = {};
    const r = await generateWordReport({
      scope: "workspace",
      signal: new AbortController().signal,
      stamp,
      stale: (st) => st.generation !== shared.generation,
      controllerFor: controllerFor({
        async scan(signal) {
          const got = await scopedScan(
            shared,
            async () => ({ ok: true, value: wide }),
            undefined,
            stamp,
          )(signal, false);
          shared.reset(); // a save lands after the scan was taken
          return got;
        },
      }),
    });
    const text = r.ok ? r.value.markdown : "";
    expect(text).toContain("Files read 2026-12-09T08:00:00.000Z.");
    expect(text).toContain("> Files changed while the report ran");
  });

  it("builds a folder report with counts from that folder only, and keeps only a few places per word", async () => {
    const shared = new SharedScan();
    const many: WorkspaceWords = {
      ...scan,
      groups: [
        {
          project: "swh",
          wordforms: new Map([
            [
              "kitabu",
              {
                occurrences: Array.from({ length: 100 }, (_, i) => ({
                  path: "texts/a.md",
                  line: i,
                  column: 0,
                  start: 0,
                  end: 1,
                })),
                count: 1000,
                perFile: new Map([
                  ["texts/a.md", 1000 - 5],
                  ["x/b.md", 5],
                ]),
              },
            ],
          ]),
        },
      ],
    };
    const r = await generateWordReport({
      scope: "folder texts",
      signal: new AbortController().signal,
      controllerFor: controllerFor({
        scan: scopedScan(
          shared,
          async () => ({ ok: true, value: many }),
          (p) => p.startsWith("texts/"),
        ),
      }),
    });
    const text = r.ok ? r.value.markdown : "";
    expect(text).toContain("| texts/a.md | 995 | 995 |");
    expect(text).not.toContain("x/b.md");
    expect(REPORT_PLACES).toBeLessThan(100);
  });
});

describe("morpheme section and cancel", () => {
  it("reads a search outcome as confirmed words with tokens and a count of undecided words", () => {
    const hit = (
      wordform: string,
      answer: "confirmed" | "undecided" | "no",
      occurrenceCount: number,
    ) => ({
      wordform,
      answer,
      analyses: [],
      occurrences: [],
      occurrenceCount,
    });
    const outcome = {
      hits: [hit("vitabu", "confirmed", 2), hit("kitu", "undecided", 1), hit("nyumba", "no", 4)],
      coverage: { words: { searched: 3, total: 3 }, files: { searched: 1, total: 1 } },
    } as unknown as WorkspaceOutcome;
    expect(morphemeSectionOf(outcome)).toEqual({
      confirmed: [{ word: "vitabu", count: 2 }],
      undecided: 1,
      coverage: outcome.coverage,
    });
  });

  /** A morpheme section that runs the real streaming search, as the host's does. */
  const searched = (
    search: (signal: AbortSignal) => Promise<Result<WorkspaceOutcome>>,
  ): MorphemeSection => ({
    query: "PL",
    async run(signal) {
      const s = await search(signal);
      return s.ok ? { ok: true, value: morphemeSectionOf(s.value) } : s;
    },
  });
  const text = (path: string, body: string) => ({ path, text: body, languageId: "plaintext" });
  const tamil = [
    text("f0.txt", "செல் வா"),
    text("f1.txt", "செல்வான் மரம்"),
    text("f2.txt", "சென்றான் செல்கள்"),
  ];
  const query = () => {
    const q = parseQueryText("PL");
    if (!q.ok) throw new Error(q.error.message);
    return q.value;
  };

  it("keeps the finished word report, marked incomplete, when the cancel lands in the morpheme search", async () => {
    const ctl = new AbortController();
    const { engine } = queryEngine();
    const r = await generateWordReport({
      scope: "workspace",
      signal: ctl.signal,
      controllerFor: controllerFor(),
      morpheme: searched(() =>
        searchFiles({ engine }, query(), tamil, {
          signal: ctl.signal,
          batch: 2,
          onProgress: () => ctl.abort(),
        }),
      ),
    });
    const md = r.ok ? r.value.markdown : "";
    expect(md).toContain("> Incomplete: the morpheme search was cancelled");
    expect(md).toContain(
      "**Partial: searched 2 of 2 words found in the 1 file read; stopped before the rest were read.**",
    );
    expect(md).not.toContain("Every total below covers all of them.");
    expect(md).toContain("| a.md | 3 |");
  });

  it("names a project whose grammar refused the query, and says the report is incomplete", async () => {
    const answering = queryEngine().engine;
    const refusing: typeof answering = {
      ...answering,
      state: answering.state,
      queryWords: async () => ({
        ok: false,
        error: { code: "query_refused", message: "no such entry" },
      }),
    };
    const r = await generateWordReport({
      scope: "workspace",
      signal: new AbortController().signal,
      controllerFor: controllerFor(),
      morpheme: searched(() =>
        searchFilesRouted(
          {
            catalog: [
              { project: "tam", vernacular: ["ta"] },
              { project: "oth", vernacular: ["hi"] },
            ],
            sources: (f) => ({ default: f.path === "h.txt" ? "hi" : "ta" }),
            depsFor: async (p) => ({
              ok: true,
              value: { engine: p === "tam" ? answering : refusing },
            }),
          },
          query(),
          [text("f0.txt", "செல் வா"), text("h.txt", "घर")],
        ),
      ),
    });
    const md = r.ok ? r.value.markdown : "";
    expect(md).toContain("> Incomplete: the morpheme search did not search oth");
    expect(md).toContain("Not searched: oth (no such entry)");
    expect(md).not.toContain("Every total below covers all of them.");
  });
});

describe("provenanceOf (S5, S6)", () => {
  const ready = (grammarId: string | undefined) =>
    ({
      kind: "ready",
      project: "/c/tam.fwdata",
      loadMs: 1,
      ...(grammarId ? { grammar: { grammarId, configHash: "c0ffee", cacheable: true } } : {}),
      engine: { version: "0.39.31", build: "abc" },
    }) as const;
  const limits = { wordforms: 20000, files: 50000, fileSizeMB: 10 };

  it("lists only the projects whose engine is ready, each with its grammar id, config and PanGloss version", () => {
    const p = provenanceOf({
      limits,
      projects: [
        {
          name: "tam",
          state: ready("tam-7f3a"),
          lists: [{ folder: "corpus", lang: "ta", listed: 12, stems: 3 }],
        },
        {
          name: "swh",
          state: { kind: "idle" },
          lists: [{ folder: "corpus", lang: "sw", listed: 9, stems: 1 }],
        },
        { name: "evicted", state: undefined, lists: [] },
      ],
    });
    expect(p.grammars).toEqual([
      { name: "tam", grammarId: "tam-7f3a", configHash: "c0ffee", engine: "0.39.31 build abc" },
    ]);
    expect(p.settings).toEqual([
      "Limits in force: vern.words.maxWordforms 20000, vern.search.maxFiles 50000, vern.search.maxFileSizeMB 10.",
      "tam (ta) in corpus: 12 ignored or accepted words (.pangloss word lists), 3 Added stems.",
    ]);
  });

  it("says when a ready engine reports no grammar id, and when the Added stems cannot be read", () => {
    const p = provenanceOf({
      limits,
      projects: [
        {
          name: "tam",
          state: ready(undefined),
          lists: [{ folder: "c", lang: "ta", listed: 1, stems: undefined }],
        },
      ],
    });
    expect(p.grammars[0]?.grammarId).toBe("not reported by this PanGloss");
    expect(p.settings[1]).toContain("1 ignored or accepted word (");
    expect(p.settings[1]).toContain("Added stems unreadable");
  });
});
