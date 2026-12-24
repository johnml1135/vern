import type { Result, WorkspaceOutcome } from "@vern/engine";
import { describe, expect, it } from "vitest";
import { reloadGrammar } from "./grammar-reload.ts";
import { LexiconNotices } from "./lexicon-notices.ts";
import { SearchController } from "./search-controller.ts";
import { WordListRefusals } from "./word-list-refusals.ts";
import { WorkspaceInputs } from "./workspace-inputs.ts";

// Every memo the PR body lists (#327), filled, then a reload, then empty. A new cache goes in this table.
const outcome = {
  hits: [],
  counts: { confirmed: 1, maybe: 0, no: 0, undecided: 0 },
} as unknown as WorkspaceOutcome;

function world() {
  const old = "/cache/old/tam.fwdata";
  const extra = "/cache/old/swh.fwdata";
  const notices = new LexiconNotices();
  notices.set(old, "fingerprint mismatch");
  notices.set(extra, "fingerprint mismatch");
  const listRefusals = new WordListRefusals(() => {});
  listRefusals.refused("/w/.pangloss/word-lists.ta.toml", old, "text", "no");
  const rootsMemos = new Map<string, string>([
    [old, "ta"],
    [extra, "sw"],
  ]);
  const workspaceInputs = new WorkspaceInputs();
  workspaceInputs.noteListSent("/w/.pangloss/word-lists.ta.toml", "v1", old);
  workspaceInputs.noteSent("text-policy", "ta|ta", "policy-v1", { project: old, isPath: false });
  const spellCaches = new Map<string, { verdicts: number }>([[old, { verdicts: 3 }]]);
  const search = new SearchController(
    async (): Promise<Result<WorkspaceOutcome>> => ({ ok: true, value: outcome }),
    () => {},
    "tam",
  );
  const released: string[] = [];
  let analysisKept = true;
  let outlinesKept = true;
  const targets = () => ({
    engine: { release: async (p: string) => void released.push(p) },
    lexiconNotices: notices,
    listRefusals,
    rootsCache: { forget: (p: string) => void rootsMemos.delete(p) },
    workspaceInputs,
    spell: { clearCaches: () => spellCaches.clear() },
    search,
    analysis: {
      invalidate: () => {
        analysisKept = false;
      },
    },
    openDocs: {
      invalidate: () => {
        outlinesKept = false;
      },
    },
    announce: () => {},
  });
  return {
    old,
    extra,
    runExtra: () => reloadGrammar(targets(), extra),
    notices,
    spellCaches,
    search,
    released,
    listRefusals,
    rootsMemos,
    workspaceInputs,
    analysisKept: () => analysisKept,
    outlinesKept: () => outlinesKept,
    run: () => reloadGrammar(targets(), old),
  };
}

describe("a reload leaves no answer of the old grammar (#327)", () => {
  const rows: [string, (w: ReturnType<typeof world>) => unknown][] = [
    ["the old serve (and its CachingEngine memo) is released", (w) => w.released],
    ["lexicon notices of the old copy", (w) => w.notices.get(w.old)],
    ["word-list refusals of the old copy's serve", (w) => w.listRefusals.list()],
    ["added-stems roots cache of the old copy", (w) => w.rootsMemos.get(w.old)],
    [
      "sent word-list texts used for folder diffs",
      (w) => w.workspaceInputs.trackedKeys("word-lists").length,
    ],
    [
      "sent text-policy snapshots of the old copy",
      (w) => w.workspaceInputs.sentValue("text-policy", "ta|ta", false),
    ],
    ["spell engine memory (refused cost-table keys)", (w) => w.spellCaches.size],
    ["Search results", (w) => w.search.state.outcome],
    ["the analysis panel", (w) => w.analysisKept()],
    ["open document outlines", (w) => w.outlinesKept()],
  ];
  // The same table when an EXTRA project (vern.grammarProjects) is the one reloaded (#336).
  const extraRows: [string, (w: ReturnType<typeof world>) => unknown][] = [
    ["the extra's old serve is released", (w) => w.released],
    ["lexicon notices of the extra's old copy", (w) => w.notices.get(w.extra)],
    ["added-stems roots cache of the extra's old copy", (w) => w.rootsMemos.get(w.extra)],
    [
      "sent word-list texts after an extra reloads",
      (w) => w.workspaceInputs.trackedKeys("word-lists").length,
    ],
    [
      "spell engine memory (refused cost-table keys) after an extra reloads",
      (w) => w.spellCaches.size,
    ],
    ["Search results after an extra reloads", (w) => w.search.state.outcome],
    ["the analysis panel after an extra reloads", (w) => w.analysisKept()],
    ["open document outlines after an extra reloads", (w) => w.outlinesKept()],
  ];
  const extraEmpty: unknown[] = [
    ["/cache/old/swh.fwdata"],
    undefined,
    undefined,
    0,
    0,
    undefined,
    false,
    false,
  ];
  const empty: Record<string, unknown> = {
    "the old serve (and its CachingEngine memo) is released": ["/cache/old/tam.fwdata"],
    "lexicon notices of the old copy": undefined,
    "word-list refusals of the old copy's serve": [],
    "added-stems roots cache of the old copy": undefined,
    "sent word-list texts used for folder diffs": 0,
    "sent text-policy snapshots of the old copy": undefined,
    "spell engine memory (refused cost-table keys)": 0,
    "Search results": undefined,
    "the analysis panel": false,
    "open document outlines": false,
  };

  it("fills every cache first, so the table proves something", async () => {
    const w = world();
    await w.search.start("x");
    expect(w.notices.get(w.old)).toBe("fingerprint mismatch");
    expect(w.rootsMemos.get(w.old)).toBe("ta");
    expect(w.workspaceInputs.trackedKeys("word-lists")).toHaveLength(1);
    expect(w.workspaceInputs.sentValue("text-policy", "ta|ta", false)).toBe("policy-v1");
    expect(w.spellCaches.size).toBe(1);
    expect(w.search.state.outcome).toBeDefined();
  });

  for (const [name, read] of rows) {
    it(`empties ${name}`, async () => {
      const w = world();
      await w.search.start("x");
      await w.run();
      expect(read(w)).toEqual(empty[name]);
    });
  }

  extraRows.forEach(([name, read], i) => {
    it(`empties ${name}`, async () => {
      const w = world();
      await w.search.start("x");
      await w.runExtra();
      expect(read(w)).toEqual(extraEmpty[i]);
    });
  });
});
