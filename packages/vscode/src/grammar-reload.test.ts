import type { Result, WorkspaceOutcome } from "@vern/engine";
import { describe, expect, it } from "vitest";
import { releaseGrammar, reloadGrammar } from "./grammar-reload.ts";
import { LexiconNotices } from "./lexicon-notices.ts";
import { SearchController } from "./search-controller.ts";
import { WordListRefusals } from "./word-list-refusals.ts";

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
  const spellCaches = new Map<string, { verdicts: number }>([[old, { verdicts: 3 }]]);
  const search = new SearchController(
    async (): Promise<Result<WorkspaceOutcome>> => ({ ok: true, value: outcome }),
    () => {},
    "tam",
  );
  const released: string[] = [];
  let analysisKept = true;
  let outlinesKept = true;
  let buildWordKept = true;
  const targets = () => ({
    engine: { release: async (p: string) => void released.push(p) },
    lexiconNotices: notices,
    listRefusals,
    spell: { clearCaches: () => spellCaches.clear() },
    search,
    buildWord: {
      reset: () => {
        buildWordKept = false;
      },
    },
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
    buildWordKept: () => buildWordKept,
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
    ["spell engine memory (refused cost-table keys)", (w) => w.spellCaches.size],
    ["Search results", (w) => w.search.state.outcome],
    ["Build a Word state", (w) => w.buildWordKept()],
    ["the analysis panel", (w) => w.analysisKept()],
    ["open document outlines", (w) => w.outlinesKept()],
  ];
  // The same table when an EXTRA project (vern.grammarProjects) is the one reloaded (#336).
  const extraRows: [string, (w: ReturnType<typeof world>) => unknown][] = [
    ["the extra's old serve is released", (w) => w.released],
    ["lexicon notices of the extra's old copy", (w) => w.notices.get(w.extra)],
    [
      "spell engine memory (refused cost-table keys) after an extra reloads",
      (w) => w.spellCaches.size,
    ],
    ["Search results after an extra reloads", (w) => w.search.state.outcome],
    ["Build a Word state after an extra reloads", (w) => w.buildWordKept()],
    ["the analysis panel after an extra reloads", (w) => w.analysisKept()],
    ["open document outlines after an extra reloads", (w) => w.outlinesKept()],
  ];
  const extraEmpty: unknown[] = [
    ["/cache/old/swh.fwdata"],
    undefined,
    0,
    undefined,
    false,
    false,
    false,
  ];
  const empty: Record<string, unknown> = {
    "the old serve (and its CachingEngine memo) is released": ["/cache/old/tam.fwdata"],
    "lexicon notices of the old copy": undefined,
    "word-list refusals of the old copy's serve": [],
    "spell engine memory (refused cost-table keys)": 0,
    "Search results": undefined,
    "Build a Word state": false,
    "the analysis panel": false,
    "open document outlines": false,
  };

  it("fills every cache first, so the table proves something", async () => {
    const w = world();
    await w.search.start("x");
    expect(w.notices.get(w.old)).toBe("fingerprint mismatch");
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

describe("a removed grammar project leaves no refusal on the status bar (#615)", () => {
  it("releases its serve and forgets its roots refusal, and no other project's", async () => {
    const notices = new LexiconNotices();
    notices.set("/cache/kept/tam.fwdata", "fingerprint mismatch");
    notices.set("/cache/gone/swh.fwdata", "fingerprint mismatch");
    const released: string[] = [];
    await releaseGrammar(
      { engine: { release: async (p) => void released.push(p) }, lexiconNotices: notices },
      "/cache/gone/swh.fwdata",
    );
    expect(released).toEqual(["/cache/gone/swh.fwdata"]);
    expect(notices.list().map((n) => n.project)).toEqual(["/cache/kept/tam.fwdata"]);
  });
});
