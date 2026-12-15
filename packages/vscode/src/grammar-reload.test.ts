import type { Result, WorkspaceOutcome } from "@vern/engine";
import { describe, expect, it } from "vitest";
import { forgetQueryResults, type GuideState, newGuideState } from "./features/guide-state.ts";
import { reloadGrammar } from "./grammar-reload.ts";
import { LexiconNotices } from "./lexicon-notices.ts";
import { OpenDocuments } from "./open-documents.ts";
import { SearchController } from "./search-controller.ts";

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
  const spellCaches = new Map<string, { verdicts: number }>([[old, { verdicts: 3 }]]);
  const search = new SearchController(
    async (): Promise<Result<WorkspaceOutcome>> => ({ ok: true, value: outcome }),
    () => {},
    "tam",
  );
  const docs = new OpenDocuments<{
    uri: { toString(): string };
    languageId: string;
    version: number;
    lineCount: number;
    getText(): string;
  }>({ log: () => {} });
  const guideReads = docs.reader({
    name: "guide",
    newState: newGuideState,
    read: async () => "",
  });
  docs.open({
    uri: { toString: () => "file:///guide.fwmd" },
    languageId: "fwmd",
    version: 7,
    lineCount: 1,
    getText: () => "",
  });
  const rec = docs.get("file:///guide.fwmd");
  if (rec) guideReads.state(rec).queries = { version: 7, results: [] };
  const guide = {
    get size() {
      return docs.all().filter((d) => guideReads.state(d).queries).length;
    },
  };
  const listeners: (() => void)[] = [forgetQueryResultsOf(docs, guideReads)];
  const released: string[] = [];
  let analysisKept = true;
  const targets = () => ({
    engine: { release: async (p: string) => void released.push(p) },
    lexiconNotices: notices,
    spell: { clearCaches: () => spellCaches.clear() },
    search,
    analysis: {
      invalidate: () => {
        analysisKept = false;
      },
    },
    announce: () => {
      for (const l of listeners) l();
    },
  });
  return {
    old,
    extra,
    runExtra: () => reloadGrammar(targets(), extra),
    notices,
    spellCaches,
    search,
    guide,
    released,
    analysisKept: () => analysisKept,
    run: () => reloadGrammar(targets(), old),
  };
}

function forgetQueryResultsOf<D>(docs: { all(): D[] }, guide: { state(doc: D): GuideState }) {
  return () => forgetQueryResults(docs, guide);
}

describe("a reload leaves no answer of the old grammar (#327)", () => {
  const rows: [string, (w: ReturnType<typeof world>) => unknown][] = [
    ["the old serve (and its CachingEngine memo) is released", (w) => w.released],
    ["lexicon notices of the old copy", (w) => w.notices.get(w.old)],
    ["spell verdict caches", (w) => w.spellCaches.size],
    ["Search results", (w) => w.search.state.outcome],
    ["the analysis panel", (w) => w.analysisKept()],
    ["the Guide's last query results (lens counts)", (w) => w.guide.size],
  ];
  // The same table when an EXTRA project (vern.grammarProjects) is the one reloaded (#336).
  const extraRows: [string, (w: ReturnType<typeof world>) => unknown][] = [
    ["the extra's old serve is released", (w) => w.released],
    ["lexicon notices of the extra's old copy", (w) => w.notices.get(w.extra)],
    ["spell verdict caches after an extra reloads", (w) => w.spellCaches.size],
    ["Search results after an extra reloads", (w) => w.search.state.outcome],
    ["the analysis panel after an extra reloads", (w) => w.analysisKept()],
    ["the Guide's query results after an extra reloads", (w) => w.guide.size],
  ];
  const extraEmpty: unknown[] = [["/cache/old/swh.fwdata"], undefined, 0, undefined, false, 0];
  const empty: Record<string, unknown> = {
    "the old serve (and its CachingEngine memo) is released": ["/cache/old/tam.fwdata"],
    "lexicon notices of the old copy": undefined,
    "spell verdict caches": 0,
    "Search results": undefined,
    "the analysis panel": false,
    "the Guide's last query results (lens counts)": 0,
  };

  it("fills every cache first, so the table proves something", async () => {
    const w = world();
    await w.search.start("x");
    expect(w.notices.get(w.old)).toBe("fingerprint mismatch");
    expect(w.spellCaches.size).toBe(1);
    expect(w.search.state.outcome).toBeDefined();
    expect(w.guide.size).toBe(1);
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
