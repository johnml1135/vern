import { describe, expect, it } from "vitest";
import {
  type CatalogProject,
  FakeEngine,
  patchWorkspaceWords,
  scanCoverage,
  type WorkspaceWords,
  workspaceWordforms,
} from "../src/index.ts";

const SWH = "/cache/swh.fwdata";
const IND = "/cache/ind.fwdata";
const catalog: CatalogProject[] = [
  { project: SWH, vernacular: ["swh"] },
  { project: IND, vernacular: ["id"] },
];
const text =
  '<r><p xml:lang="swh">kitabu kitabu</p><p xml:lang="id">buku</p><p xml:lang="fr">livre</p></r>';
const file = { path: "m.xml", text };

async function run(over: { maxWordforms?: number; signal?: AbortSignal } = {}) {
  const asked: string[] = [];
  const r = await workspaceWordforms([file], {
    routing: {
      catalog,
      defaultProject: SWH,
      sources: () => ({ default: "swh" }),
      async segmenterOf(project) {
        asked.push(project);
        const e = new FakeEngine({ analyses: {}, known: [] });
        await e.loadProject(project);
        return { ok: true, value: e };
      },
    },
    ...over,
  });
  return { r, asked };
}

describe("workspaceWordforms", () => {
  it("groups wordforms by the project their span routes to, and reads unrouted spans with the default project", async () => {
    const { r } = await run();
    if (!r.ok) throw new Error("unexpected");
    const by = (p: string | undefined) =>
      [...(r.value.groups.find((g) => g.project === p)?.wordforms ?? [])].map(([w, o]) => [
        w,
        o.count,
      ]);
    expect(by(SWH)).toEqual([["kitabu", 2]]);
    expect(by(IND)).toEqual([["buku", 1]]);
    expect(by(undefined)).toEqual([["livre", 1]]);
    expect(r.value.unrouted.get("m.xml")).toBe(1);
  });

  it("pre-screens words with no letter in the project's script before the cap (#234)", async () => {
    const mixed = {
      path: "t.xml",
      text: '<r><p xml:lang="ta">\u0b85\u0b85 kitabu english 2024</p><p xml:lang="id">buku</p></r>',
    };
    const r = await workspaceWordforms([mixed], {
      routing: {
        catalog: [
          { project: SWH, vernacular: ["ta"] },
          { project: IND, vernacular: ["id"] },
        ],
        defaultProject: SWH,
        sources: () => ({ default: "ta" }),
        async segmenterOf(project) {
          const e = new FakeEngine({ analyses: {}, known: [] });
          await e.loadProject(project);
          return { ok: true, value: e };
        },
      },
      maxWordforms: 100,
    });
    if (!r.ok) throw new Error("unexpected");
    const words = r.value.groups.flatMap((g) => [...g.wordforms.keys()]);
    // A Tamil project keeps no Latin word; the Indonesian one keeps its own.
    expect(words).toContain("buku");
    expect(words).toContain("\u0b85\u0b85");
    expect(words).not.toContain("kitabu");
    expect(words).not.toContain("english");
    expect(words).not.toContain("2024");
  });

  it("shares one wordform cap and counts what it left out", async () => {
    const { r } = await run({ maxWordforms: 2 });
    if (!r.ok) throw new Error("unexpected");
    const kept = r.value.groups.flatMap((g) => [...g.wordforms.keys()]);
    expect(kept).toHaveLength(2);
    expect(r.value.truncated).toBe(1);
  });

  it("shares the cap fairly, so an early project cannot starve a later one", async () => {
    const many = {
      path: "m.xml",
      text: '<r><p xml:lang="swh">a1 a2 a3 a4 a5 a6</p><p xml:lang="id">buku</p></r>',
    };
    const asked = new FakeEngine({ analyses: {}, known: [] });
    await asked.loadProject("x");
    const r = await workspaceWordforms([many], {
      routing: {
        catalog,
        defaultProject: SWH,
        sources: () => ({ default: "swh" }),
        segmenterOf: async () => ({ ok: true, value: asked }),
      },
      maxWordforms: 3,
    });
    if (!r.ok) throw new Error("unexpected");
    expect([...(r.value.groups.find((g) => g.project === IND)?.wordforms.keys() ?? [])]).toEqual([
      "buku",
    ]);
    expect(r.value.groups.flatMap((g) => [...g.wordforms.keys()])).toHaveLength(3);
    expect(r.value.truncated).toBe(4);
  });

  it("keeps the most frequent words when the cap cuts, whatever the file order, and says N of M (#220)", async () => {
    // 30 rare words first in file order, then one file whose root's forms are the frequent ones.
    const rare = Array.from({ length: 30 }, (_, i) => `r${i}x`).join(" ");
    const files = [
      { path: "a.txt", text: rare },
      { path: "b.txt", text: "kitabu ".repeat(50) + "mpya ".repeat(20) },
    ];
    const seg = new FakeEngine({ analyses: {}, known: [] });
    await seg.loadProject("x");
    const r = await workspaceWordforms(files, {
      routing: {
        catalog: [{ project: SWH, vernacular: ["swh"] }],
        defaultProject: SWH,
        sources: () => ({ default: "swh" }),
        segmenterOf: async () => ({ ok: true, value: seg }),
      },
      maxWordforms: 5,
      omittedFiles: 2,
    });
    if (!r.ok) throw new Error("unexpected");
    const kept = [...(r.value.groups[0]?.wordforms.keys() ?? [])];
    expect(kept.slice(0, 2).sort()).toEqual(["kitabu", "mpya"]);
    expect(kept).toHaveLength(5);
    expect(r.value.truncated).toBe(27);
    expect(scanCoverage(r.value)).toEqual({
      words: { searched: 5, total: 32 },
      files: { searched: 2, total: 4 },
    });
  });

  it("is cancelled by its signal", async () => {
    const c = new AbortController();
    c.abort();
    const { r } = await run({ signal: c.signal });
    expect(r).toMatchObject({ ok: false, error: { code: "cancelled" } });
  });
});

describe("patchWorkspaceWords", () => {
  const occ = (path: string, n: number) => ({
    occurrences: Array.from({ length: n }, (_, i) => ({
      path,
      line: i,
      column: 0,
      start: 0,
      end: 1,
    })),
    count: n,
    perFile: new Map([[path, n]]),
  });
  const base: WorkspaceWords = {
    groups: [
      {
        project: "p",
        wordforms: new Map([
          [
            "kitabu",
            {
              ...occ("a.md", 2),
              count: 5,
              perFile: new Map([
                ["a.md", 2],
                ["b.md", 3],
              ]),
            },
          ],
          ["gone", occ("a.md", 1)],
        ]),
      },
    ],
    skipped: ["a.png", "b.png"],
    readErrors: [{ path: "a.md", message: "old" }],
    truncated: 0,
    unrouted: new Map([
      ["a.md", 4],
      ["b.md", 1],
    ]),
    filesRead: new Set(["a.md", "b.md"]),
    filesOmitted: 0,
  };

  it("drops what the changed files had and merges what they have now, keeping counts exact", () => {
    const fresh: WorkspaceWords = {
      groups: [
        {
          project: "p",
          wordforms: new Map([
            ["kitabu", occ("a.md", 1)],
            ["mpya", occ("a.md", 2)],
          ]),
        },
      ],
      skipped: ["a.png"],
      readErrors: [],
      truncated: 0,
      unrouted: new Map(),
      filesRead: new Set(),
      filesOmitted: 0,
    };
    const out = patchWorkspaceWords(base, fresh, new Set(["a.md", "a.png"]));
    if (!out) throw new Error("unexpected");
    const g = out.groups[0]?.wordforms;
    expect([...(g?.keys() ?? [])].sort()).toEqual(["kitabu", "mpya"]);
    expect(g?.get("kitabu")?.count).toBe(4);
    expect([...(g?.get("kitabu")?.perFile ?? [])]).toEqual([
      ["b.md", 3],
      ["a.md", 1],
    ]);
    expect(out.skipped.sort()).toEqual(["a.png", "b.png"]);
    expect(out.readErrors).toEqual([]);
    expect([...out.unrouted]).toEqual([["b.md", 1]]);
    expect(out.truncated).toBe(0);
    expect(base.groups[0]?.wordforms.get("kitabu")?.count).toBe(5);
  });

  it("applies the wordform cap again and counts what it cut", () => {
    const fresh: WorkspaceWords = {
      groups: [
        {
          project: "p",
          wordforms: new Map([
            ["x", occ("a.md", 1)],
            ["y", occ("a.md", 1)],
          ]),
        },
      ],
      skipped: [],
      readErrors: [],
      truncated: 0,
      unrouted: new Map(),
      filesRead: new Set(),
      filesOmitted: 0,
    };
    const out = patchWorkspaceWords(base, fresh, new Set(["a.md"]), { maxWordforms: 2 });
    expect(out?.groups[0]?.wordforms.size).toBe(2);
    expect(out?.truncated).toBe(1);
  });

  it("gives no patch once the cap has cut words: a cut word would come back with only the changed file's count", () => {
    const capped: WorkspaceWords = { ...base, truncated: 1 };
    const fresh: WorkspaceWords = {
      groups: [{ project: "p", wordforms: new Map([["cut", occ("a.md", 1)]]) }],
      skipped: [],
      readErrors: [],
      truncated: 0,
      unrouted: new Map(),
      filesRead: new Set(),
      filesOmitted: 0,
    };
    expect(patchWorkspaceWords(capped, fresh, new Set(["a.md"]))).toBeUndefined();
  });

  it("moves a word to the other language when its file's language changes", () => {
    const two: WorkspaceWords = {
      groups: [
        { project: "p", wordforms: new Map([["kitabu", occ("a.md", 2)]]) },
        { project: "q", wordforms: new Map([["buku", occ("b.md", 1)]]) },
      ],
      skipped: [],
      readErrors: [],
      truncated: 0,
      unrouted: new Map(),
      filesRead: new Set(),
      filesOmitted: 0,
    };
    const fresh: WorkspaceWords = {
      groups: [{ project: "q", wordforms: new Map([["kitabu", occ("a.md", 2)]]) }],
      skipped: [],
      readErrors: [],
      truncated: 0,
      unrouted: new Map(),
      filesRead: new Set(),
      filesOmitted: 0,
    };
    const out = patchWorkspaceWords(two, fresh, new Set(["a.md"]));
    expect(out?.groups.map((g) => [g.project, [...g.wordforms.keys()]])).toEqual([
      ["q", ["buku", "kitabu"]],
    ]);
  });

  it("drops a deleted file's words and entries when the fresh read no longer has it", () => {
    const fresh: WorkspaceWords = {
      groups: [],
      skipped: [],
      readErrors: [],
      truncated: 0,
      unrouted: new Map(),
      filesRead: new Set(),
      filesOmitted: 0,
    };
    const out = patchWorkspaceWords(base, fresh, new Set(["a.md"]));
    const g = out?.groups[0]?.wordforms;
    expect([...(g?.keys() ?? [])]).toEqual(["kitabu"]);
    expect(g?.get("kitabu")?.count).toBe(3);
    expect([...(out?.unrouted ?? [])]).toEqual([["b.md", 1]]);
    expect(out?.readErrors).toEqual([]);
  });
});

describe("patching a scan after a save", () => {
  const xml = (swh: string) => ({ path: "", text: `<r><p xml:lang="swh">${swh}</p></r>` });
  const scanOf = async (files: { path: string; text: string }[]) => {
    const e = new FakeEngine({ analyses: {}, known: [] });
    await e.loadProject(SWH);
    const r = await workspaceWordforms(files, {
      routing: {
        catalog,
        defaultProject: SWH,
        sources: () => ({ default: "swh" }),
        segmenterOf: async () => ({ ok: true, value: e }),
      },
    });
    if (!r.ok) throw new Error("unexpected");
    return r.value;
  };

  it("reading only the saved file gives the scan a full re-read of every file would", async () => {
    const a = { ...xml("kitabu kalamu"), path: "a.xml" };
    const b = { ...xml("kitabu nyumba"), path: "b.xml" };
    const c = { ...xml("mtoto"), path: "c.xml" };
    const base = await scanOf([a, b, c]);
    const saved = { ...xml("kitabu kitabu mpya"), path: "a.xml" };
    const fresh = await scanOf([saved]); // the one file the save touched
    expect(fresh.groups[0]?.wordforms.size).toBe(2);
    const patched = patchWorkspaceWords(base, fresh, new Set(["a.xml"]));
    if (!patched) throw new Error("unexpected");
    const full = await scanOf([saved, b, c]);
    const flat = (w: typeof base) =>
      Object.fromEntries(
        w.groups.flatMap((g) =>
          [...g.wordforms].map(([word, o]) => [word, [o.count, [...o.perFile].sort()]]),
        ),
      );
    expect(flat(patched)).toEqual(flat(full));
  });
});
